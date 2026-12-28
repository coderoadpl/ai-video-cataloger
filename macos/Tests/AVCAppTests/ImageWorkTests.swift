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

extension ImageWorkTests {
    @Test func newestRequestOwnsTheCacheEntry() async throws {
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)
        let grid = home.photoThumbnails + "/b.grid.jpg", proxy = home.photoProxies + "/b.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: grid), type: .jpeg, width: 300, height: 200)
        try Originals.writeImage(to: URL(fileURLWithPath: proxy), type: .jpeg, width: 400, height: 200)
        let ref = ArtworkReference.photo(fingerprint: "b", originalPath: "", hasThumbnail: false, hasProxy: true)
        let gridCalls = Mutex(0)
        let gate = DispatchSemaphore(value: 0)
        let p = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path == grid, gridCalls.withLock({ $0 += 1; return $0 }) == 1 { _ = gate.wait(timeout: .now() + 5) }
            return image
        })
        let l = Task { await p.image(for: ref, size: .grid, maximumPixelSize: 480) }
        while gridCalls.withLock({ $0 }) == 0 { try await Task.sleep(for: .milliseconds(2)) }
        try FileManager.default.moveItem(atPath: grid, toPath: grid + ".away")
        let n = await p.image(for: ref, size: .grid, maximumPixelSize: 480)
        #expect(n?.width == 400)
        try FileManager.default.moveItem(atPath: grid + ".away", toPath: grid)
        let f = Task { await p.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await Task.sleep(for: .milliseconds(200))
        gate.signal()
        let fw = await f.value?.width; _ = await l.value
        let c = p.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width
        #expect(fw == 300 && c == 300)
    }

}

extension ImageWorkTests {
    private static let table = MountTable(mounts: [.init(path: "/", isLocal: true)])

    @Test func aCallerArrivingAfterAbandonmentStartsFreshWork() async throws {
        let path = home.photoProxies + "/restart.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: path), type: .jpeg, width: 200, height: 100)
        let joined = DispatchSemaphore(value: 0)
        let abandoned = Mutex(false)
        let finish = DispatchSemaphore(value: 0)
        let starts = Mutex(0)
        let waiting = Mutex(false)
        let pipeline = ImagePipeline(home: home, mounts: { Self.table }, hooks: .init(beforeActiveCheck: {
            let first = starts.withLock { $0 += 1; return $0 == 1 }
            if first {
                waiting.withLock { $0 = true }
                _ = joined.wait(timeout: .now() + 5)
            }
        }, afterAbandon: {
            abandoned.withLock { $0 = true }
            _ = finish.wait(timeout: .now() + 5)
        }))
        let first = Task { await pipeline.crop(at: path, maximumPixelSize: 200) }
        while !waiting.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(5)) }
        first.cancel()
        joined.signal()
        while !abandoned.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(5)) }
        let second = await pipeline.crop(at: path, maximumPixelSize: 200)
        finish.signal()
        #expect(second != nil)
        #expect(await first.value == nil)
    }
}
