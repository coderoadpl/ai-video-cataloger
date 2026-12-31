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

    private let volumes: [String]

    init(slowFile: String, volumes: [String] = ["/"]) { (self.slowFile, self.volumes) = (slowFile, volumes) }

    var checks: Int { state.withLock { $0.checks } }
    var checksOnTheMainThread: Int { state.withLock { $0.onMain } }

    var resolver: ArtworkResolver {
        ArtworkResolver(
            home: CatalogHome(homeDirectory: "/synthetic"),
            mounts: { [volumes] in MountTable(mounts: volumes.map { .init(path: $0, isLocal: true) }) },
            fileExists: exists
        )
    }

    func wakeUp(checks: Int = 1) { for _ in 0..<checks { release.signal() } }

    private func exists(_ path: String) -> Bool {
        let isMain = Thread.isMainThread
        state.withLock { $0 = ($0.checks + 1, $0.onMain + (isMain ? 1 : 0)) }
        if path.hasSuffix(slowFile), !isMain { _ = release.wait(timeout: .now() + 60) }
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
        try await HostedApp.waitUntil("the original check reaches the expected state", condition)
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

    @Test func aCancelledCheckStaysSilentWhileANewerOneStillReports() async throws {
        let (first, second) = (SlowDisk(slowFile: Self.slow, volumes: ["/synthetic/a"]), SlowDisk(slowFile: Self.slow, volumes: ["/synthetic/b"]))
        defer { [first, second].forEach { $0.wakeUp() } }
        let lookup = OriginalLookup(patience: .milliseconds(100))
        let cancelled = Task { await lookup.resolve(request("a/" + Self.slow), with: first.resolver) }
        try await waitUntil { first.checks == 1 }
        cancelled.cancel()
        try await Task.sleep(for: .milliseconds(300))
        #expect(!lookup.isSlow)

        let newer = Task { await lookup.resolve(request("b/" + Self.slow), with: second.resolver) }
        try await waitUntil { second.checks == 1 }
        first.wakeUp()
        await cancelled.value
        try await waitUntil { lookup.isSlow }
        second.wakeUp()
        await newer.value
        #expect(!lookup.isSlow && lookup.path(for: request("b/" + Self.slow)) != nil)
    }

    @Test func aStalledDiskNeverHoldsUpAnotherOne() async throws {
        let disk = SlowDisk(slowFile: Self.slow, volumes: ["/synthetic/stalled", "/synthetic/healthy"])
        let stalled = (0..<12).map { request("stalled/\($0)-\(Self.slow)") }
        let waiting = stalled.map { wanted in Task { await OriginalLookup().resolve(wanted, with: disk.resolver) } }
        defer { disk.wakeUp(checks: stalled.count) }
        try await waitUntil { disk.checks == OriginalLookup.checksPerVolume }

        let (lookup, healthy) = (OriginalLookup(), request("healthy/fast.jpg"))
        let check = Task { await lookup.resolve(healthy, with: disk.resolver) }
        try await waitUntil { lookup.path(for: healthy) != nil }
        await check.value
        #expect(disk.checks == OriginalLookup.checksPerVolume + 1)

        waiting.forEach { $0.cancel() }
        disk.wakeUp(checks: OriginalLookup.checksPerVolume)
        for task in waiting { await task.value }
        #expect(disk.checks == OriginalLookup.checksPerVolume + 1)
    }

    @Test func onlyVolumesWithRunningChecksKeepTheirQueue() async throws {
        let folder = "/synthetic/registry/"
        let volumes = (0..<40).map { "\(folder)\($0)" }
        let (busy, last) = (folder + "busy", folder + "last")
        let disk = SlowDisk(slowFile: Self.slow, volumes: volumes + [busy, last])
        let queues = { OriginalLookup.queues.withLock { $0.filter { $0.key.hasPrefix(folder) } } }
        let checkBusyVolume = { (name: String) in
            Task { await OriginalLookup().resolve(request("registry/busy/\(name)-\(Self.slow)"), with: disk.resolver) }
        }
        var running = [checkBusyVolume("first")]
        defer { disk.wakeUp(checks: 8) }
        try await waitUntil { disk.checks == 1 }
        let busyQueue = try #require(queues()[busy])

        for index in volumes.indices { await OriginalLookup().resolve(request("registry/\(index)/fast.jpg"), with: disk.resolver) }
        try await waitUntil { queues().allSatisfy { $0.key == busy || $0.value.operationCount == 0 } }
        await OriginalLookup().resolve(request("registry/last/fast.jpg"), with: disk.resolver)
        #expect(Set(queues().keys) == [busy, last] && queues()[busy] === busyQueue)

        let finished = disk.checks
        running += ["second", "third", "fourth"].map(checkBusyVolume)
        try await waitUntil { busyQueue.operationCount == running.count }
        try await waitUntil { disk.checks == finished + OriginalLookup.checksPerVolume - 1 }
        try await Task.sleep(for: .milliseconds(100))
        #expect(disk.checks == finished + OriginalLookup.checksPerVolume - 1)
        disk.wakeUp(checks: running.count)
        for task in running { await task.value }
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

    @Test func cancelledQueuedAndBlockedChecksReturnPromptlyWhileVolumeIsStalled() async throws {
        let tag = UUID().uuidString.prefix(8)
        let stalledVolume = "/synthetic/stalled-cancel-\(tag)"
        let healthyVolume = "/synthetic/healthy-cancel-\(tag)"
        let disk = SlowDisk(slowFile: Self.slow, volumes: [stalledVolume, healthyVolume])
        defer { disk.wakeUp(checks: OriginalLookup.checksPerVolume + 4) }

        func wanted(_ path: String) -> OriginalLookup.Request {
            .init(artwork: .photo(fingerprint: path, originalPath: path, hasThumbnail: false, hasProxy: false), mounts: 0)
        }

        let blockedDone = LookupSignal()
        let firstBlocked = Task {
            await OriginalLookup(patience: .seconds(60)).resolve(wanted("\(stalledVolume)/0-\(Self.slow)"), with: disk.resolver)
            blockedDone.fire()
        }
        let otherBlockers = (1..<OriginalLookup.checksPerVolume).map { index in
            Task { await OriginalLookup(patience: .seconds(60)).resolve(wanted("\(stalledVolume)/\(index)-\(Self.slow)"), with: disk.resolver) }
        }
        try await waitUntil { disk.checks == OriginalLookup.checksPerVolume }

        let queuedDone = LookupSignal()
        let queued = Task {
            await OriginalLookup(patience: .seconds(60)).resolve(wanted("\(stalledVolume)/queued-\(Self.slow)"), with: disk.resolver)
            queuedDone.fire()
        }
        try await waitUntil {
            OriginalLookup.queues.withLock { $0[stalledVolume]?.operationCount ?? 0 } == OriginalLookup.checksPerVolume + 1
        }

        queued.cancel()
        firstBlocked.cancel()

        let healthy = OriginalLookup(patience: .seconds(60))
        let healthyRequest = wanted("\(healthyVolume)/fast.jpg")
        await healthy.resolve(healthyRequest, with: disk.resolver)
        #expect(healthy.path(for: healthyRequest) == "\(healthyVolume)/fast.jpg")

        #expect(await queuedDone.wait(within: .seconds(2)))
        #expect(await blockedDone.wait(within: .seconds(2)))

        otherBlockers.forEach { $0.cancel() }
        disk.wakeUp(checks: OriginalLookup.checksPerVolume)
        await firstBlocked.value
        await queued.value
        for blocker in otherBlockers { await blocker.value }
        #expect(disk.checks == OriginalLookup.checksPerVolume + 1)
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
            model.volumesChanged()
            try await app.waitUntil("the \(name) checks again after a drive change") { disk.checks >= OriginalLookup.checksPerVolume }
            // Any drive that comes or goes on this computer also starts another check.
            disk.wakeUp(checks: 50)
            try await app.waitUntil("the \(name) is done checking") { !AccessibleElement.shows("Checking the file…", in: window) }
            #expect(disk.checks > 0 && disk.checksOnTheMainThread == 0, "\(name)")
        }
    }
}

private final class LookupSignal: Sendable {
    private struct State {
        var fired = false
        var waiters: [UUID: CheckedContinuation<Bool, Never>] = [:]
        var cancelled: Set<UUID> = []
    }

    private let state = Mutex(State())

    func fire() {
        let waiters = state.withLock { state -> [CheckedContinuation<Bool, Never>] in
            guard !state.fired else { return [] }
            state.fired = true
            let waiters = Array(state.waiters.values)
            state.waiters.removeAll()
            return waiters
        }
        for waiter in waiters { waiter.resume(returning: true) }
    }

    func wait(within limit: Duration = .seconds(10)) async -> Bool {
        let id = UUID()
        return await withTaskGroup(of: Bool.self) { group in
            group.addTask {
                await withTaskCancellationHandler {
                    await withCheckedContinuation { continuation in
                        let immediate: Bool? = self.state.withLock { state in
                            if state.cancelled.remove(id) != nil { return false }
                            if state.fired { return true }
                            state.waiters[id] = continuation
                            return nil
                        }
                        if let immediate { continuation.resume(returning: immediate) }
                    }
                } onCancel: {
                    let continuation = self.state.withLock { state -> CheckedContinuation<Bool, Never>? in
                        if let waiter = state.waiters.removeValue(forKey: id) { return waiter }
                        state.cancelled.insert(id)
                        return nil
                    }
                    continuation?.resume(returning: false)
                }
            }
            group.addTask {
                try? await Task.sleep(for: limit)
                return false
            }
            let result = await group.next() ?? false
            group.cancelAll()
            return result
        }
    }
}
