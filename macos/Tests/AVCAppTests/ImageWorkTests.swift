import AVCCore
import Foundation
import Synchronization
import Testing
@testable import AVCApp

@Suite("Sharing native image work")
struct ImageWorkTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
    }

    @Test func simultaneousRequestsShareOneDecode() async throws {
        let path = home.photoProxies + "/shared.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: path), type: .jpeg, width: 400, height: 300)
        let calls = Mutex(0)
        let release = DispatchSemaphore(value: 0)
        let pipeline = ImagePipeline(home: home, mounts: { MountTable(mounts: [.init(path: "/", isLocal: true)]) }, decode: { path, size in
            calls.withLock { $0 += 1 }
            _ = release.wait(timeout: .now() + 3)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let reference = ArtworkReference.photo(fingerprint: "shared", originalPath: "", hasThumbnail: false, hasProxy: true)
        let requests = (0..<8).map { _ in Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 400) } }
        try await Task.sleep(for: .milliseconds(300))
        for _ in requests { release.signal() }
        for request in requests { #expect(await request.value != nil) }
        let count = calls.withLock { $0 }
        print("simultaneous decode count: \(count)")
        #expect(count == 1)
    }

    @Test func aBlockedVolumeDoesNotDelayAHealthyVolume() async throws {
        let slow = scratch.file("slow")
        let healthy = scratch.file("healthy")
        for directory in [slow, healthy] { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        let paths = (0..<3).map { slow.appendingPathComponent("\($0).jpg") }
        let available = healthy.appendingPathComponent("ready.jpg")
        for path in paths + [available] { try Originals.writeImage(to: path, type: .jpeg, width: 200, height: 100) }
        let started = Mutex(0)
        let release = DispatchSemaphore(value: 0)
        let table = MountTable(mounts: [.init(path: slow.path, isLocal: false), .init(path: healthy.path, isLocal: false), .init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            if path.hasPrefix(slow.path) {
                started.withLock { $0 += 1 }
                _ = release.wait(timeout: .now() + 3)
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let blocked = paths.map { path in Task { await pipeline.crop(at: path.path, maximumPixelSize: 200) } }
        for _ in 0..<100 where started.withLock({ $0 }) < 3 { try await Task.sleep(for: .milliseconds(10)) }
        let before = ContinuousClock.now
        let image = await pipeline.crop(at: available.path, maximumPixelSize: 200)
        let elapsed = before.duration(to: .now)
        for _ in blocked { release.signal() }
        for request in blocked { _ = await request.value }
        #expect(image != nil)
        print("healthy volume wait: \(elapsed)")
        #expect(elapsed < .seconds(1))
    }
}

extension ImageWorkTests {
    @Test func cancellingOneCallerKeepsTheSharedImageForTheOther() async throws {
        let path = home.photoProxies + "/cancel.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: path), type: .jpeg, width: 400, height: 300)
        let calls = Mutex(0)
        let release = DispatchSemaphore(value: 0)
        let pipeline = ImagePipeline(home: home, mounts: { MountTable(mounts: [.init(path: "/", isLocal: true)]) }, decode: { path, size in
            calls.withLock { $0 += 1 }
            _ = release.wait(timeout: .now() + 3)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let reference = ArtworkReference.photo(fingerprint: "cancel", originalPath: "", hasThumbnail: false, hasProxy: true)
        let first = Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 400) }
        while calls.withLock({ $0 }) == 0 { try await Task.sleep(for: .milliseconds(5)) }
        let second = Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 400) }
        try await Task.sleep(for: .milliseconds(100))
        first.cancel()
        release.signal()
        #expect(await first.value == nil)
        #expect(await second.value != nil)
        #expect(calls.withLock { $0 } == 1)
    }
}
