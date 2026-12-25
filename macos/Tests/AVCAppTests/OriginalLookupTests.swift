import AVCCore
import Foundation
import SwiftUI
import Synchronization
import Testing
@testable import AVCApp

private final class SlowDisk: Sendable {
    private let release = DispatchSemaphore(value: 0)
    private let state = Mutex((checks: 0, onMain: 0))
    private let slowFile: String

    init(slowFile: String) { self.slowFile = slowFile }

    var checks: Int { state.withLock { $0.checks } }
    var checksOnTheMainThread: Int { state.withLock { $0.onMain } }

    var resolver: ArtworkResolver {
        ArtworkResolver(
            home: CatalogHome(homeDirectory: "/synthetic"),
            mounts: { MountTable(mounts: [.init(path: "/", isLocal: true)]) },
            fileExists: exists
        )
    }

    func wakeUp() { release.signal() }

    private func exists(_ path: String) -> Bool {
        let isMain = Thread.isMainThread
        state.withLock { $0 = ($0.checks + 1, $0.onMain + (isMain ? 1 : 0)) }
        if path.hasSuffix(slowFile), !isMain { _ = release.wait(timeout: .now() + 10) }
        return true
    }
}

@MainActor
@Suite("Checking original files", .serialized)
struct OriginalLookupTests {
    private static let slow = "slow.jpg"

    private func request(_ name: String) -> OriginalLookup.Request {
        .init(artwork: .photo(fingerprint: name, originalPath: "/synthetic/" + name, hasThumbnail: false, hasProxy: false), mounts: 0)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !condition() {
            try #require(ContinuousClock.now < deadline)
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    @Test func nothingChangesOnScreenWhileACheckIsYoung() async throws {
        let (disk, lookup, wanted) = (SlowDisk(slowFile: Self.slow), OriginalLookup(patience: .seconds(60)), request(Self.slow))
        let check = Task { await lookup.resolve(wanted, with: disk.resolver) }
        try await waitUntil { disk.checks == 1 }
        #expect(!lookup.isSlow && lookup.looksAvailable && lookup.path(for: wanted) == nil)
        disk.wakeUp()
        await check.value
        #expect(lookup.path(for: wanted) == "/synthetic/slow.jpg")
    }

    @Test func aSlowDiskLeavesTheMainThreadFreeAndSaysItIsChecking() async throws {
        let (disk, lookup, wanted) = (SlowDisk(slowFile: Self.slow), OriginalLookup(), request(Self.slow))
        let check = Task { await lookup.resolve(wanted, with: disk.resolver) }
        try await waitUntil { lookup.isSlow }
        #expect(!lookup.looksAvailable)
        disk.wakeUp()
        await check.value
        #expect(lookup.path(for: wanted) == "/synthetic/slow.jpg" && !lookup.isSlow && lookup.looksAvailable)
        #expect(disk.checksOnTheMainThread == 0)
    }

    @Test func aLateAnswerNeverReplacesTheCurrentFile() async throws {
        let (disk, lookup) = (SlowDisk(slowFile: Self.slow), OriginalLookup())
        let (first, second) = (request(Self.slow), request("fast.jpg"))
        let late = Task { await lookup.resolve(first, with: disk.resolver) }
        try await waitUntil { disk.checks == 1 }
        await lookup.resolve(second, with: disk.resolver)
        #expect(lookup.path(for: second) == "/synthetic/fast.jpg")
        disk.wakeUp()
        await late.value
        #expect(lookup.path(for: first) == nil)
        #expect(lookup.path(for: second) == "/synthetic/fast.jpg")
        #expect(lookup.lastFound == .available(path: "/synthetic/fast.jpg"))
    }

    @Test func aFastDiskNeverShowsTheCheckingState() async throws {
        let (disk, lookup) = (SlowDisk(slowFile: Self.slow), OriginalLookup())
        for name in ["a.jpg", "b.jpg"] {
            await lookup.resolve(request(name), with: disk.resolver)
            #expect(lookup.path(for: request(name)) != nil)
        }
        try await Task.sleep(for: .milliseconds(300))
        #expect(!lookup.isSlow && lookup.looksAvailable)
    }

    @Test func previewAndInspectorCheckFilesOffTheMainThread() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        try app.select(.photo)
        try await app.waitUntil("the inspector has its file") { model.detail?.id == model.selection }
        let artwork = try #require(model.detail).artwork
        let fileName = (artwork.originalPath as NSString).lastPathComponent

        for name in ["preview", "inspector"] {
            let disk = SlowDisk(slowFile: fileName)
            let window = name == "preview"
                ? HostedApp.host(PreviewView(model: model, artwork: artwork, title: fileName, resolver: disk.resolver), width: 900)
                : HostedApp.host(InspectorView(model: model, resolver: disk.resolver), width: 340)
            defer { window.close() }
            try await app.waitUntil("the \(name) says it is checking") { AccessibleElement.shows("Checking the file…", in: window) }
            try await app.snapshot("\(name)-checking", of: window)
            disk.wakeUp()
            try await app.waitUntil("the \(name) is done checking") { !AccessibleElement.shows("Checking the file…", in: window) }
            #expect(disk.checks > 0 && disk.checksOnTheMainThread == 0, "\(name)")
        }
    }
}
