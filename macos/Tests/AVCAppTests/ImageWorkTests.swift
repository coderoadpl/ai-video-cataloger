import AVCCore
import Foundation
import Synchronization
import Testing
@testable import AVCApp

private final class Counter: Sendable {
    private let value = Atomic(0)
    var count: Int { value.load(ordering: .sequentiallyConsistent) }
    @Sendable func add() { value.add(1, ordering: .sequentiallyConsistent) }
}

@Suite("Sharing native image work")
struct ImageWorkTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(15)
        while !condition() {
            try #require(ContinuousClock.now < deadline)
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    @Test func simultaneousRequestsShareOneDecode() async throws {
        let path = home.photoProxies + "/shared.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: path), type: .jpeg, width: 400, height: 300)
        let (calls, joined) = (Counter(), Counter())
        let release = DispatchSemaphore(value: 0)
        let pipeline = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            calls.add()
            _ = release.wait(timeout: .now() + 60)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: joined.add))
        let reference = ArtworkReference.photo(fingerprint: "shared", originalPath: "", hasThumbnail: false, hasProxy: true)
        let requests = (0..<8).map { _ in Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 400) } }
        defer { for _ in requests { release.signal() } }
        try await waitUntil { joined.count == requests.count - 1 }
        release.signal()
        for request in requests { #expect(await request.value != nil) }
        #expect(calls.count == 1)
    }

    @Test func aBlockedVolumeDoesNotDelayAHealthyVolume() async throws {
        let slow = scratch.file("slow")
        let healthy = scratch.file("healthy")
        for directory in [slow, healthy] { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        let paths = (0..<3).map { slow.appendingPathComponent("\($0).jpg") }
        let available = healthy.appendingPathComponent("ready.jpg")
        for path in paths + [available] { try Originals.writeImage(to: path, type: .jpeg, width: 200, height: 100) }
        let (started, finished) = (Counter(), Counter())
        let release = DispatchSemaphore(value: 0)
        let table = MountTable(mounts: [.init(path: slow.path, isLocal: false), .init(path: healthy.path, isLocal: false), .init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            if path.hasPrefix(slow.path) {
                started.add()
                _ = release.wait(timeout: .now() + 60)
                finished.add()
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let blocked = paths.map { path in Task { await pipeline.crop(at: path.path, maximumPixelSize: 200) } }
        defer { for _ in blocked { release.signal() } }
        try await waitUntil { started.count == blocked.count }
        #expect(await pipeline.crop(at: available.path, maximumPixelSize: 200) != nil)
        #expect(finished.count == 0)
        for _ in blocked { release.signal() }
        for request in blocked { _ = await request.value }
    }
}

extension ImageWorkTests {
    @Test func cancellingOneCallerKeepsTheSharedImageForTheOther() async throws {
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)
        let damaged = home.photoThumbnails + "/cancel.grid.jpg"
        try Data("not an image".utf8).write(to: URL(fileURLWithPath: damaged))
        try Originals.writeImage(to: URL(fileURLWithPath: home.photoProxies + "/cancel.jpg"), type: .jpeg, width: 400, height: 300)
        let (damagedCalls, proxyCalls, joined) = (Counter(), Counter(), Counter())
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let pipeline = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            if path == damaged {
                damagedCalls.add()
                _ = release.wait(timeout: .now() + 60)
            } else {
                proxyCalls.add()
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: joined.add))
        let reference = ArtworkReference.photo(fingerprint: "cancel", originalPath: "", hasThumbnail: false, hasProxy: true)
        let first = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 400) }
        try await waitUntil { damagedCalls.count == 1 }
        let second = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 400) }
        try await waitUntil { joined.count == 1 }
        first.cancel()
        release.signal()
        #expect(await first.value == nil)
        #expect(await second.value != nil)
        #expect(damagedCalls.count == 1 && proxyCalls.count == 1)
    }

    @Test func aRequestThatWaitedInTheQueueStillOutranksAnOlderLookAtTheFiles() async throws {
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)
        let grid = home.photoThumbnails + "/queued.grid.jpg", proxy = home.photoProxies + "/queued.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: proxy), type: .jpeg, width: 400, height: 200)
        let (arrivals, decodes) = (Counter(), Counter())
        let (enter, release) = (DispatchSemaphore(value: 0), DispatchSemaphore(value: 0))
        defer { enter.signal(); release.signal() }
        let firstArrival = Atomic(true)
        let pipeline = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path == proxy {
                decodes.add()
                _ = release.wait(timeout: .now() + 60)
            }
            return image
        }, hooks: .init(beforeCandidates: {
            arrivals.add()
            if firstArrival.exchange(false, ordering: .sequentiallyConsistent) { _ = enter.wait(timeout: .now() + 60) }
        }))
        let reference = ArtworkReference.photo(fingerprint: "queued", originalPath: "", hasThumbnail: false, hasProxy: true)
        let waiting = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        try await waitUntil { arrivals.count == 1 }
        let fallback = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        try await waitUntil { decodes.count == 1 }
        try Originals.writeImage(to: URL(fileURLWithPath: grid), type: .jpeg, width: 300, height: 200)
        enter.signal()
        #expect(await waiting.value?.width == 300)
        release.signal()
        #expect(await fallback.value?.width == 400)
        #expect(pipeline.cachedImage(for: reference, size: .grid, maximumPixelSize: 480)?.width == 300)
    }

    @Test func anImageDecodedAfterItsOnlyCallerLeftIsStillCached() async throws {
        let path = home.photoProxies + "/left.jpg"
        try Originals.writeImage(to: URL(fileURLWithPath: path), type: .jpeg, width: 400, height: 300)
        let started = Counter()
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let pipeline = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            started.add()
            _ = release.wait(timeout: .now() + 60)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let reference = ArtworkReference.photo(fingerprint: "left", originalPath: "", hasThumbnail: false, hasProxy: true)
        let request = Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 400) }
        try await waitUntil { started.count == 1 }
        request.cancel()
        #expect(await request.value == nil)
        release.signal()
        try await waitUntil { pipeline.cachedImage(for: reference, size: .preview, maximumPixelSize: 400) != nil }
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
        let joined = Counter()
        let gate = DispatchSemaphore(value: 0)
        defer { gate.signal() }
        let p = ImagePipeline(home: home, mounts: { Self.table }, decode: { path, size in
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path == grid, gridCalls.withLock({ $0 += 1; return $0 }) == 1 { _ = gate.wait(timeout: .now() + 60) }
            return image
        }, hooks: .init(afterJoin: joined.add))
        let l = Task { await p.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await waitUntil { gridCalls.withLock({ $0 }) == 1 }
        try FileManager.default.moveItem(atPath: grid, toPath: grid + ".away")
        let n = await p.image(for: ref, size: .grid, maximumPixelSize: 480)
        #expect(n?.width == 400)
        try FileManager.default.moveItem(atPath: grid + ".away", toPath: grid)
        let f = Task { await p.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await waitUntil { joined.count == 1 }
        gate.signal()
        let fw = await f.value?.width; _ = await l.value
        let c = p.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width
        #expect(fw == 300 && c == 300)
        #expect(gridCalls.withLock { $0 } == 1)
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
                _ = joined.wait(timeout: .now() + 60)
            }
        }, afterAbandon: {
            abandoned.withLock { $0 = true }
            _ = finish.wait(timeout: .now() + 60)
        }))
        defer { joined.signal(); finish.signal() }
        let first = Task { await pipeline.crop(at: path, maximumPixelSize: 200) }
        try await waitUntil { waiting.withLock({ $0 }) }
        first.cancel()
        joined.signal()
        try await waitUntil { abandoned.withLock({ $0 }) }
        let second = await pipeline.crop(at: path, maximumPixelSize: 200)
        finish.signal()
        #expect(second != nil)
        #expect(await first.value == nil)
    }

    @Test func cancelledWaitersAndQueuedLoadsReturnPromptlyWhileVolumeIsStalled() async throws {
        let stalled = scratch.file("stalled-vol")
        let healthy = scratch.file("healthy-vol")
        for directory in [stalled, healthy] {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        let shared = stalled.appendingPathComponent("shared.jpg")
        let others = (0..<2).map { stalled.appendingPathComponent("other-\($0).jpg") }
        let queuedFile = stalled.appendingPathComponent("queued.jpg")
        let healthyFile = healthy.appendingPathComponent("ok.jpg")
        for file in [shared, queuedFile, healthyFile] + others {
            try Originals.writeImage(to: file, type: .jpeg, width: 200, height: 150)
        }

        let sharedStarted = Signal()
        let otherStarted = Signal(count: others.count)
        let firstJoin = Signal()
        let secondJoin = Signal()
        let joins = Counter()
        let queuedDecoded = Counter()
        let sharedGate = DispatchSemaphore(value: 0)
        let otherGate = DispatchSemaphore(value: 0)
        defer {
            sharedGate.signal()
            for _ in others { otherGate.signal() }
        }

        let table = MountTable(mounts: [
            .init(path: stalled.path, isLocal: false),
            .init(path: healthy.path, isLocal: false),
            .init(path: "/", isLocal: true),
        ])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            if path == shared.path {
                sharedStarted.fire()
                _ = sharedGate.wait(timeout: .now() + 60)
            } else if path.hasPrefix(stalled.path + "/other-") {
                otherStarted.fire()
                _ = otherGate.wait(timeout: .now() + 60)
            } else if path == queuedFile.path {
                queuedDecoded.add()
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: {
            joins.add()
            if joins.count == 1 { firstJoin.fire() }
            if joins.count == 2 { secondJoin.fire() }
        }))

        let leaderDone = Signal()
        let leader = Task {
            let image = await pipeline.crop(at: shared.path, maximumPixelSize: 200)
            leaderDone.fire()
            return image
        }
        try #require(await sharedStarted.wait())

        let cancelledFollowerDone = Signal()
        let cancelledFollower = Task {
            let image = await pipeline.crop(at: shared.path, maximumPixelSize: 200)
            cancelledFollowerDone.fire()
            return image
        }
        try #require(await firstJoin.wait())

        let activeFollower = Task { await pipeline.crop(at: shared.path, maximumPixelSize: 200) }
        try #require(await secondJoin.wait())

        let blockers = others.map { file in Task { await pipeline.crop(at: file.path, maximumPixelSize: 200) } }
        try #require(await otherStarted.wait())

        let queuedDone = Signal()
        let queued = Task {
            let image = await pipeline.crop(at: queuedFile.path, maximumPixelSize: 200)
            queuedDone.fire()
            return image
        }
        try await waitUntil { pipeline.pendingOperationCount(on: stalled.path) == others.count + 2 }

        cancelledFollower.cancel()
        queued.cancel()
        leader.cancel()

        #expect(await pipeline.crop(at: healthyFile.path, maximumPixelSize: 200) != nil)
        #expect(await cancelledFollowerDone.wait(within: .seconds(2)))
        #expect(await queuedDone.wait(within: .seconds(2)))
        #expect(await leaderDone.wait(within: .seconds(2)))

        sharedGate.signal()
        for _ in others { otherGate.signal() }
        #expect(await cancelledFollower.value == nil)
        #expect(await queued.value == nil)
        #expect(await leader.value == nil)
        #expect(await activeFollower.value?.width == 200)
        for blocker in blockers { _ = await blocker.value }
        #expect(queuedDecoded.count == 0)
    }
}

private final class Signal: Sendable {
    private struct State {
        var remaining: Int
        var waiters: [UUID: CheckedContinuation<Bool, Never>] = [:]
        var cancelled: Set<UUID> = []
    }

    private let state: Mutex<State>

    init(count: Int = 1) { state = Mutex(State(remaining: count)) }

    func fire() {
        let waiters = state.withLock { state -> [CheckedContinuation<Bool, Never>] in
            guard state.remaining > 0 else { return [] }
            state.remaining -= 1
            guard state.remaining == 0 else { return [] }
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
                            if state.remaining == 0 { return true }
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
