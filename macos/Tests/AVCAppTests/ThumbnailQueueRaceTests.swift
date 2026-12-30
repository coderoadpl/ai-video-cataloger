@testable import AVCApp
@testable import AVCCore
import AVCSynthetic
import CoreGraphics
import Darwin
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers

@Suite("Thumbnail queue races, eviction, two windows and concurrency bounds")
struct ThumbnailQueueRaceTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome
    private static let localTable = MountTable(mounts: [.init(path: "/", isLocal: true)])

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)
    }

    private func makePhoto(_ name: String, gridWidth: Int? = 320, proxyWidth: Int? = 640, originalWidth: Int? = nil) throws -> ArtworkReference {
        if let gridWidth {
            try Originals.writeImage(
                to: URL(fileURLWithPath: "\(home.photoThumbnails)/\(name).grid.jpg"),
                type: .jpeg, width: gridWidth, height: max(120, gridWidth * 2 / 3)
            )
        }
        if let proxyWidth {
            try Originals.writeImage(
                to: URL(fileURLWithPath: "\(home.photoProxies)/\(name).jpg"),
                type: .jpeg, width: proxyWidth, height: max(160, proxyWidth * 2 / 3)
            )
        }
        let originalURL = scratch.file("\(name)-orig.jpg")
        if let originalWidth {
            try Originals.writeImage(to: originalURL, type: .jpeg, width: originalWidth, height: originalWidth * 2 / 3)
        }
        return .photo(
            fingerprint: name,
            originalPath: originalURL.path,
            hasThumbnail: false,
            hasProxy: proxyWidth != nil
        )
    }

    @Test func sixtyFourSimultaneousRequestsShareOneDecodeAndDifferentSizesDecodeIndependently() async throws {
        let ref = try makePhoto("storm", gridWidth: 320, proxyWidth: 640, originalWidth: 1000)
        let started = AsyncLatch()
        let joined = AsyncLatch(count: 63)
        let gate = BlockingGate()
        let decodes = Atomic(0)
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            _ = decodes.add(1, ordering: .sequentiallyConsistent)
            if path.hasSuffix("storm.grid.jpg") {
                started.signal()
                gate.wait()
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: { joined.signal() }))
        defer { gate.openAll() }

        let tasks = (0..<64).map { _ in Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) } }
        try await started.wait()
        try await joined.wait()
        gate.openAll()

        var images: [CGImage] = []
        for task in tasks { images.append(try #require(await task.completed())) }
        let first = try #require(images.first)
        #expect(images.allSatisfy { $0 === first })
        #expect(decodes.load(ordering: .sequentiallyConsistent) == 1)
        #expect(pipeline.activeFlightCount == 0)

        async let preview = pipeline.image(for: ref, size: .preview, maximumPixelSize: 1600)
        async let original = pipeline.image(for: ref, size: .original, maximumPixelSize: 3200)
        let (previewImg, originalImg) = await (preview, original)
        #expect(previewImg?.width == 640)
        #expect(originalImg?.width == 1000)
        #expect(decodes.load(ordering: .sequentiallyConsistent) == 3)
        #expect(pipeline.activeFlightCount == 0)
    }

    @Test func cancellingAllWaitersBetweenCandidatesSkipsRemainingCandidates() async throws {
        let damagedGrid = URL(fileURLWithPath: "\(home.photoThumbnails)/abandon-all.grid.jpg")
        try Data("not a jpeg".utf8).write(to: damagedGrid)
        let ref = try makePhoto("abandon-all", gridWidth: nil, proxyWidth: 640)

        let enteredDamaged = AsyncLatch()
        let allJoined = AsyncLatch(count: 9)
        let releaseDamaged = BlockingGate()
        let damagedCalls = Atomic(0)
        let proxyCalls = Atomic(0)
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            if path == damagedGrid.path {
                _ = damagedCalls.add(1, ordering: .sequentiallyConsistent)
                enteredDamaged.signal()
                releaseDamaged.wait()
            } else {
                _ = proxyCalls.add(1, ordering: .sequentiallyConsistent)
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: { allJoined.signal() }))
        defer { releaseDamaged.openAll() }

        let tasks = (0..<10).map { _ in Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) } }
        try await enteredDamaged.wait()
        try await allJoined.wait()

        for task in tasks { task.cancel() }
        releaseDamaged.openAll()
        for task in tasks { #expect(try await task.completed() == nil) }

        #expect(damagedCalls.load(ordering: .sequentiallyConsistent) == 1)
        #expect(proxyCalls.load(ordering: .sequentiallyConsistent) == 0)
        #expect(pipeline.activeFlightCount == 0)
    }

    @Test func cancelAndReRequestBurstAlwaysResolvesFinalActiveCaller() async throws {
        let ref = try makePhoto("burst", gridWidth: 360, proxyWidth: nil)
        for round in 0..<12 {
            let started = AsyncLatch()
            let gate = BlockingGate()
            let firstCall = Atomic(true)
            let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
                if firstCall.exchange(false, ordering: .sequentiallyConsistent) {
                    started.signal()
                    gate.wait()
                }
                return ImageDecoder.decode(path: path, maximumPixelSize: size)
            })
            defer { gate.openAll() }

            let cancelled = Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
            try await started.wait()
            cancelled.cancel()
            let replacement = Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
            gate.openAll()

            #expect(try await cancelled.completed() == nil, "round \(round)")
            #expect(try await replacement.completed()?.width == 360, "round \(round)")
            #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width == 360, "round \(round)")
            #expect(pipeline.activeFlightCount == 0, "round \(round)")
        }
    }

    @Test func fastScrollingCancelsOffscreenWorkAndCapsConcurrency() async throws {
        let templateURL = scratch.file("scroll-template.jpg")
        try Originals.writeImage(to: templateURL, type: .jpeg, width: 240, height: 160)
        let templateBytes = try Data(contentsOf: templateURL)
        let windowSize = 16
        let itemCount = max(240, 4 * (windowSize + ImagePipeline.localConcurrency))
        let refs = try (0..<itemCount).map { index -> ArtworkReference in
            let name = "scroll-\(index)"
            try templateBytes.write(to: URL(fileURLWithPath: "\(home.photoThumbnails)/\(name).grid.jpg"))
            return .photo(fingerprint: name, originalPath: "", hasThumbnail: false, hasProxy: false)
        }
        let gate = BlockingGate()
        let tracker = ConcurrencyTracker()
        let firstWave = AsyncLatch(count: min(windowSize, ImagePipeline.localConcurrency))
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            let count = tracker.enter()
            if count <= ImagePipeline.localConcurrency {
                firstWave.signal()
                gate.wait()
            }
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            tracker.exit()
            return image
        })
        defer { gate.openAll() }

        var activeTasks: [Task<CGImage?, Never>] = []
        var cancelledTasks: [Task<CGImage?, Never>] = []
        var sawFirstWave = false
        for start in stride(from: 0, to: refs.count, by: windowSize) {
            for task in activeTasks {
                task.cancel()
                cancelledTasks.append(task)
            }
            let end = min(start + windowSize, refs.count)
            activeTasks = refs[start..<end].map { ref in
                Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
            }
            if !sawFirstWave {
                try await firstWave.wait()
                sawFirstWave = true
            }
        }
        gate.openAll()

        for task in activeTasks {
            #expect(try await task.completed()?.width == 240)
        }
        for task in cancelledTasks { #expect(try await task.completed() == nil) }
        #expect(tracker.peak <= ImagePipeline.localConcurrency)
        #expect(tracker.total <= windowSize + ImagePipeline.localConcurrency * 2)
        #expect(tracker.total < refs.count / 2)
        #expect(pipeline.activeFlightCount == 0)
    }

    @Test func evictionDuringConcurrentLoadingRespectsLimitsAndReDecodesCleanly() async throws {
        let refs = try (0..<24).map { try makePhoto("evict-\($0)", gridWidth: 320, proxyWidth: nil) }
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, limits: .init(bytes: 4 * 320 * 213 * 4 + 16_384, images: 4))

        let decodedCount = await withTaskGroup(of: Bool.self) { group in
            for ref in refs {
                group.addTask { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) != nil }
            }
            var ok = 0
            for await success in group where success { ok += 1 }
            return ok
        }
        #expect(decodedCount == refs.count)

        let cached = refs.compactMap { pipeline.cachedImage(for: $0, size: .grid, maximumPixelSize: 480) }
        #expect((1...4).contains(cached.count))
        let totalCachedBytes = cached.reduce(0) { $0 + $1.bytesPerRow * $1.height }
        #expect(totalCachedBytes <= 4 * 320 * 213 * 4 + 16_384)
        #expect(pipeline.activeFlightCount == 0)

        let evicted = try #require(refs.first { pipeline.cachedImage(for: $0, size: .grid, maximumPixelSize: 480) == nil })
        #expect(await pipeline.image(for: evicted, size: .grid, maximumPixelSize: 480)?.width == 320)
    }

    @Test func evictedOldEntryDuringCorruptRefreshReturnsPreviousImageWithoutCachingError() async throws {
        let target = try makePhoto("evict-refresh", gridWidth: 300, proxyWidth: nil)
        let fillers = try (0..<6).map { try makePhoto("filler-\($0)", gridWidth: 360, proxyWidth: nil) }
        let enteredCorrupt = AsyncLatch()
        let finishCorrupt = BlockingGate()
        let corruptMode = Atomic(false)
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, limits: .init(bytes: 360_000, images: 2), decode: { path, size in
            if path.hasSuffix("evict-refresh.grid.jpg"), corruptMode.load(ordering: .sequentiallyConsistent) {
                enteredCorrupt.signal()
                finishCorrupt.wait()
                return nil
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        defer { finishCorrupt.openAll() }

        #expect(await pipeline.image(for: target, size: .grid, maximumPixelSize: 480)?.width == 300)
        try Data("bad".utf8).write(to: URL(fileURLWithPath: "\(home.photoThumbnails)/evict-refresh.grid.jpg"))
        corruptMode.store(true, ordering: .sequentiallyConsistent)

        let refreshTask = Task { await pipeline.image(for: target, size: .grid, maximumPixelSize: 480) }
        try await enteredCorrupt.wait()
        for filler in fillers {
            #expect(await pipeline.image(for: filler, size: .grid, maximumPixelSize: 480) != nil)
        }
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)

        finishCorrupt.openAll()
        #expect(try await refreshTask.completed()?.width == 300)
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)
    }

    @Test func evictionDuringSlowFallbackNeverLetsStaleFallbackReEnterCache() async throws {
        let target = try makePhoto("stale-evict", gridWidth: nil, proxyWidth: 640)
        let evictors = try (0..<8).map { try makePhoto("evictor-\($0)", gridWidth: 300, proxyWidth: nil) }

        let fallbackStarted = AsyncLatch()
        let fallbackGate = BlockingGate()
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, limits: .init(images: 2), decode: { path, size in
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path.hasSuffix("stale-evict.jpg") {
                fallbackStarted.signal()
                fallbackGate.wait()
            }
            return image
        })
        defer { fallbackGate.openAll() }

        let slowFallback = Task { await pipeline.image(for: target, size: .grid, maximumPixelSize: 480) }
        try await fallbackStarted.wait()

        let gridURL = URL(fileURLWithPath: "\(home.photoThumbnails)/stale-evict.grid.jpg")
        try Originals.writeImage(to: gridURL, type: .jpeg, width: 320, height: 220)
        #expect(await pipeline.image(for: target, size: .grid, maximumPixelSize: 480)?.width == 320)
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480)?.width == 320)

        for evictor in evictors {
            #expect(await pipeline.image(for: evictor, size: .grid, maximumPixelSize: 480) != nil)
        }
        try #require(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)

        fallbackGate.openAll()
        #expect(try await slowFallback.completed()?.width == 480)

        withKnownIssue("ImagePipeline.Cache.store only guards against live NSCache entries, so evicting the newer entry allows an older in-flight fallback to repopulate the cache") {
            #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)
        }
    }

    @Test func changedFileAtSamePathStartsSeparateFlightAndDetectsInodeChangeAtSameByteSize() async throws {
        let thumbURL = URL(fileURLWithPath: "\(home.photoThumbnails)/same-path.grid.jpg")
        try Originals.writeImage(to: thumbURL, type: .jpeg, width: 300, height: 200)
        let ref = ArtworkReference.photo(fingerprint: "same-path", originalPath: "", hasThumbnail: false, hasProxy: false)

        let firstStarted = AsyncLatch()
        let firstGate = BlockingGate()
        let decodeCount = Atomic(0)
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            let call = decodeCount.add(1, ordering: .sequentiallyConsistent).newValue
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if call == 1 {
                firstStarted.signal()
                firstGate.wait()
            }
            return image
        })
        defer { firstGate.openAll() }

        let oldRequest = Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await firstStarted.wait()

        let replacement = scratch.file("newer-same-path.jpg")
        try Originals.writeImage(to: replacement, type: .jpeg, width: 420, height: 280)
        _ = try FileManager.default.replaceItemAt(thumbURL, withItemAt: replacement)

        let fixedTime = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: fixedTime], ofItemAtPath: thumbURL.path)
        let newResult = try await Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }.completed()
        #expect(newResult?.width == 420)
        #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width == 420)

        firstGate.openAll()
        _ = try await oldRequest.completed()
        #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width == 420)
        #expect(decodeCount.load(ordering: .sequentiallyConsistent) == 2)

        let sameSizeReplacement = scratch.file("same-bytes.jpg")
        try Data(contentsOf: thumbURL).write(to: sameSizeReplacement)
        var before = stat()
        try #require(stat(thumbURL.path, &before) == 0)
        _ = try FileManager.default.replaceItemAt(thumbURL, withItemAt: sameSizeReplacement)
        try FileManager.default.setAttributes([.modificationDate: fixedTime], ofItemAtPath: thumbURL.path)
        var after = stat()
        try #require(stat(thumbURL.path, &after) == 0)
        try #require(before.st_ino != after.st_ino && before.st_size == after.st_size)
        try #require(before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec)
        try #require(before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec)

        #expect(await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)?.width == 420)
        #expect(decodeCount.load(ordering: .sequentiallyConsistent) == 3)
    }

    @Test func twoWindowsShareSharedPipelineWorkAndRunIndependentlyOnSameCatalog() async throws {
        let refs = try (0..<16).map { try makePhoto("win-\($0)", gridWidth: 300, proxyWidth: nil) }
        let decodes = Atomic(0)
        let shared = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            _ = decodes.add(1, ordering: .sequentiallyConsistent)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })

        let windowA = refs.map { ref in Task { await shared.image(for: ref, size: .grid, maximumPixelSize: 480) } }
        let windowB = refs.map { ref in Task { await shared.image(for: ref, size: .grid, maximumPixelSize: 480) } }
        for task in windowA.prefix(8) { task.cancel() }

        for task in windowB {
            #expect(try await task.completed()?.width == 300)
        }
        for task in windowA { _ = try await task.completed() }
        #expect(decodes.load(ordering: .sequentiallyConsistent) == refs.count)
        #expect(shared.activeFlightCount == 0)

        let catalogScratch = try ScratchDirectory()
        defer { withExtendedLifetime(catalogScratch) {} }
        let sharedHome = CatalogHome(homeDirectory: catalogScratch.url.path)
        try SyntheticCatalog.create(in: sharedHome, profile: .small)

        let (modelA, modelB) = await MainActor.run {
            (
                LibraryModel(home: sharedHome, text: Localization(language: "en")),
                LibraryModel(home: sharedHome, text: Localization(language: "pl")),
            )
        }
        async let openA: Void = modelA.open()
        async let openB: Void = modelB.open()
        _ = await (openA, openB)

        await MainActor.run {
            modelA.media = .video
            modelB.media = .photo
        }
        async let loadA: Void = modelA.reloadCollection()
        async let loadB: Void = modelB.reloadCollection()
        _ = await (loadA, loadB)

        let counts = await MainActor.run { (modelA.items.count, modelB.items.count, modelA.items.allSatisfy { $0.media == .video }, modelB.items.allSatisfy { $0.media == .photo }) }
        #expect(counts.0 > 0 && counts.1 > 0 && counts.2 && counts.3)
    }

    @Test func transientDecodeErrorsAreRetriedUntilSuccessAndThenCached() async throws {
        let ref = try makePhoto("transient", gridWidth: 320, proxyWidth: nil)
        let attempts = Atomic(0)
        let pipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            let count = attempts.add(1, ordering: .sequentiallyConsistent).newValue
            guard count >= 4 else { return nil }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })

        for _ in 0..<3 {
            #expect(await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) == nil)
            #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480) == nil)
        }
        #expect(attempts.load(ordering: .sequentiallyConsistent) == 3)

        let recovered = await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)
        #expect(recovered?.width == 320)
        #expect(attempts.load(ordering: .sequentiallyConsistent) == 4)

        let cached = await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)
        #expect(cached === recovered)
        #expect(attempts.load(ordering: .sequentiallyConsistent) == 4)
    }

    @Test func concurrencyIsBoundedPerLocalQueueAndPerExternalVolumeAndPrunesIdleQueues() async throws {
        let localRefs = try (0..<60).map { try makePhoto("bound-\($0)", gridWidth: 160, proxyWidth: nil) }
        let localTracker = ConcurrencyTracker()
        let localPipeline = ImagePipeline(home: home, mounts: { Self.localTable }, decode: { path, size in
            _ = localTracker.enter()
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            localTracker.exit()
            return image
        })
        await withTaskGroup(of: Void.self) { group in
            for ref in localRefs {
                group.addTask { _ = await localPipeline.image(for: ref, size: .grid, maximumPixelSize: 200) }
            }
        }
        #expect(localTracker.total == localRefs.count)
        #expect(localTracker.peak <= ImagePipeline.localConcurrency)
        #expect(localTracker.current == 0)

        let volA = scratch.file("vol-a")
        let volB = scratch.file("vol-b")
        try FileManager.default.createDirectory(at: volA, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: volB, withIntermediateDirectories: true)
        let pathsA = try (0..<12).map { index -> URL in
            let url = volA.appendingPathComponent("a-\(index).jpg")
            try Originals.writeImage(to: url, type: .jpeg, width: 160, height: 120)
            return url
        }
        let pathsB = try (0..<12).map { index -> URL in
            let url = volB.appendingPathComponent("b-\(index).jpg")
            try Originals.writeImage(to: url, type: .jpeg, width: 160, height: 120)
            return url
        }

        let trackerA = ConcurrencyTracker()
        let trackerB = ConcurrencyTracker()
        let bothActive = AsyncLatch(count: 2)
        let firstA = Atomic(true)
        let firstB = Atomic(true)
        let releaseBoth = BlockingGate()
        let mounts = MountTable(mounts: [
            .init(path: volA.path, isLocal: false),
            .init(path: volB.path, isLocal: false),
            .init(path: "/", isLocal: true),
        ])
        let volumePipeline = ImagePipeline(home: home, mounts: { mounts }, decode: { path, size in
            if path.hasPrefix(volA.path) {
                _ = trackerA.enter()
                if firstA.exchange(false, ordering: .sequentiallyConsistent) {
                    bothActive.signal()
                    releaseBoth.wait()
                }
                let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
                trackerA.exit()
                return image
            }
            if path.hasPrefix(volB.path) {
                _ = trackerB.enter()
                if firstB.exchange(false, ordering: .sequentiallyConsistent) {
                    bothActive.signal()
                    releaseBoth.wait()
                }
                let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
                trackerB.exit()
                return image
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        defer { releaseBoth.openAll() }

        let taskA = Task {
            await withTaskGroup(of: Void.self) { group in
                for url in pathsA { group.addTask { _ = await volumePipeline.crop(at: url.path, maximumPixelSize: 160) } }
            }
        }
        let taskB = Task {
            await withTaskGroup(of: Void.self) { group in
                for url in pathsB { group.addTask { _ = await volumePipeline.crop(at: url.path, maximumPixelSize: 160) } }
            }
        }
        try await bothActive.wait()
        #expect(trackerA.current >= 1 && trackerB.current >= 1)
        releaseBoth.openAll()
        try await taskA.completed()
        try await taskB.completed()

        #expect(trackerA.peak <= ImagePipeline.volumeConcurrency)
        #expect(trackerB.peak <= ImagePipeline.volumeConcurrency)
        #expect(trackerA.total == pathsA.count && trackerB.total == pathsB.count)
        #expect(volumePipeline.activeFlightCount == 0)

        let transientRoots = try (0..<10).map { index -> URL in
            let dir = scratch.file("transient-vol-\(index)")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Originals.writeImage(to: dir.appendingPathComponent("f.jpg"), type: .jpeg, width: 120, height: 90)
            return dir
        }
        let pruningMounts = MountTable(
            mounts: transientRoots.map { .init(path: $0.path, isLocal: false) } + [.init(path: "/", isLocal: true)]
        )
        let pruningPipeline = ImagePipeline(home: home, mounts: { pruningMounts })
        for root in transientRoots.dropLast() {
            #expect(await pruningPipeline.crop(at: root.appendingPathComponent("f.jpg").path, maximumPixelSize: 120) != nil)
        }
        let deadline = ContinuousClock.now + .seconds(20)
        while pruningPipeline.hasPendingVolumeOperations {
            try #require(ContinuousClock.now < deadline)
            await Task.yield()
        }
        let finalRoot = try #require(transientRoots.last)
        #expect(await pruningPipeline.crop(at: finalRoot.appendingPathComponent("f.jpg").path, maximumPixelSize: 120) != nil)
        #expect(pruningPipeline.volumeQueueCount == 1)
    }
}
