@testable import AVCApp
@testable import AVCCore
import AVCSynthetic
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers

@Suite("External drive lifecycles, playback unmount and stalled-volume isolation", .serialized)
struct ExternalDrivePipelineTests {
    private static let volumesRoot = "/" + "Volumes"

    @MainActor
    @Test func driveMissingAtStartUsesFallbackAndRecoversWhenMountedLater() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        try SyntheticCatalog.create(in: home, profile: .small)

        let driveMount = Self.volumesRoot + "/StressReturnDrive-\(UUID().uuidString.prefix(8))"
        let externalVideoFolder = driveMount + "/videos"
        try Originals.execute([
            (home.catalogDatabase, "UPDATE folders SET current_path = '\(externalVideoFolder)' WHERE folder_id = 'folder-0001'"),
            (home.catalogDatabase, "UPDATE files SET missing_at = NULL WHERE folder_id = 'folder-0001'"),
        ])

        let photoOriginal = scratch.file("mounted-photo-area/pic.jpg")
        try FileManager.default.createDirectory(at: photoOriginal.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Originals.writeImage(to: photoOriginal, type: .jpeg, width: 1200, height: 800)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
        try Originals.writeImage(
            to: URL(fileURLWithPath: "\(home.photoProxies)/return-pic.jpg"), type: .jpeg, width: 640, height: 480
        )

        let isMounted = Atomic(false)
        let photoVolumeRoot = photoOriginal.deletingLastPathComponent().path
        let mounts: @Sendable () -> MountTable = {
            if isMounted.load(ordering: .sequentiallyConsistent) {
                return MountTable(mounts: [
                    .init(path: "/", isLocal: true),
                    .init(path: driveMount, isLocal: true),
                    .init(path: photoVolumeRoot, isLocal: false),
                ])
            }
            return MountTable(mounts: [.init(path: "/", isLocal: true)])
        }

        let model = LibraryModel(home: home, text: Localization(language: "en"), mounts: mounts)
        await model.open()
        model.media = .video
        model.hidesUnavailable = true
        await model.reloadCollection()

        let missingDriveVideos = model.items.filter { $0.artwork.originalPath.hasPrefix(externalVideoFolder) }
        #expect(missingDriveVideos.isEmpty)
        let countOffline = try #require(model.page?.videoTotal)

        let photoRef = ArtworkReference.photo(
            fingerprint: "return-pic",
            originalPath: driveMount + "/pic.jpg",
            hasThumbnail: false,
            hasProxy: true
        )
        let lookup = OriginalLookup(patience: .seconds(10))
        await lookup.resolve(.init(artwork: photoRef, mounts: model.mountGeneration), with: model.images.artwork)
        #expect(lookup.lastFound == .volumeOffline)
        #expect(await model.images.image(for: photoRef, size: .original, maximumPixelSize: 3200)?.width == 640)
        #expect(model.images.cachedImage(for: photoRef, size: .original, maximumPixelSize: 3200) == nil)

        let realPhotoRef = ArtworkReference.photo(
            fingerprint: "return-pic",
            originalPath: photoOriginal.path,
            hasThumbnail: false,
            hasProxy: true
        )
        let isolatedMounts: @Sendable () -> MountTable = {
            isMounted.load(ordering: .sequentiallyConsistent)
                ? MountTable(mounts: [.init(path: photoVolumeRoot, isLocal: false)])
                : MountTable(mounts: [])
        }
        let isolatedPipeline = ImagePipeline(home: home, mounts: isolatedMounts)
        #expect(await isolatedPipeline.image(for: realPhotoRef, size: .original, maximumPixelSize: 3200)?.width == 640)

        let generationBefore = model.mountGeneration
        isMounted.store(true, ordering: .sequentiallyConsistent)
        model.volumesChanged()
        #expect(model.mountGeneration == generationBefore + 1)
        #expect(model.artworkRevision.mounts == model.mountGeneration)

        await model.reloadCollection()
        let returnedCount = try #require(model.page?.videoTotal)
        #expect(returnedCount > countOffline)
        #expect(await isolatedPipeline.image(for: realPhotoRef, size: .original, maximumPixelSize: 3200)?.width == 1200)
        #expect(isolatedPipeline.cachedImage(for: realPhotoRef, size: .original, maximumPixelSize: 3200)?.width == 1200)

        let onlineLookup = OriginalLookup(patience: .seconds(10))
        await onlineLookup.resolve(.init(artwork: realPhotoRef, mounts: model.mountGeneration), with: isolatedPipeline.artwork)
        #expect(onlineLookup.path(for: .init(artwork: realPhotoRef, mounts: model.mountGeneration)) == photoOriginal.path)
    }

    @Test func driveRemovedDuringLoadingKeepsCachedThumbnailAndReleasesPlaybackOnRealDiskImage() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        let videoDir = scratch.file("ext-vol/trips")
        let sidecarDir = videoDir.appendingPathComponent(".ai-video-cataloger/thumbnails")
        try FileManager.default.createDirectory(at: sidecarDir, withIntermediateDirectories: true)
        try Originals.writeImage(to: sidecarDir.appendingPathComponent("cached.grid.jpg"), type: .jpeg, width: 480, height: 320)

        let isMounted = Atomic(true)
        let extRoot = scratch.file("ext-vol").path
        let pipeline = ImagePipeline(home: home, mounts: {
            isMounted.load(ordering: .sequentiallyConsistent)
                ? MountTable(mounts: [.init(path: extRoot, isLocal: false), .init(path: "/", isLocal: true)])
                : MountTable(mounts: [])
        })
        let folder = FolderReference(folderID: "f-ext", path: videoDir.path, displayName: "trips")
        let cachedRef = ArtworkReference.video(folder: folder, fileName: "cached.mp4", finalName: nil)
        let uncachedRef = ArtworkReference.video(folder: folder, fileName: "uncached.mp4", finalName: nil)

        #expect(await pipeline.image(for: cachedRef, size: .grid, maximumPixelSize: 480)?.width == 480)
        isMounted.store(false, ordering: .sequentiallyConsistent)
        #expect(await pipeline.image(for: cachedRef, size: .grid, maximumPixelSize: 480)?.width == 480)
        #expect(await pipeline.image(for: uncachedRef, size: .grid, maximumPixelSize: 480) == nil)
        #expect(pipeline.cachedImage(for: uncachedRef, size: .grid, maximumPixelSize: 480) == nil)

        try Originals.writeImage(to: sidecarDir.appendingPathComponent("midflight.grid.jpg"), type: .jpeg, width: 480, height: 320)
        let midFlightRef = ArtworkReference.video(folder: folder, fileName: "midflight.mp4", finalName: nil)
        isMounted.store(true, ordering: .sequentiallyConsistent)
        let enteredBeforeCandidates = AsyncLatch()
        let resumeAfterUnmount = BlockingGate()
        let firstArrival = Atomic(true)
        let gatedPipeline = ImagePipeline(home: home, mounts: {
            isMounted.load(ordering: .sequentiallyConsistent)
                ? MountTable(mounts: [.init(path: extRoot, isLocal: false), .init(path: "/", isLocal: true)])
                : MountTable(mounts: [])
        }, hooks: .init(beforeCandidates: {
            if firstArrival.exchange(false, ordering: .sequentiallyConsistent) {
                enteredBeforeCandidates.signal()
                resumeAfterUnmount.wait()
            }
        }))
        defer { resumeAfterUnmount.openAll() }
        let midFlightTask = Task { await gatedPipeline.image(for: midFlightRef, size: .grid, maximumPixelSize: 480) }
        await enteredBeforeCandidates.wait()
        isMounted.store(false, ordering: .sequentiallyConsistent)
        resumeAfterUnmount.openAll()
        #expect(await midFlightTask.value == nil)
        #expect(gatedPipeline.cachedImage(for: midFlightRef, size: .grid, maximumPixelSize: 480) == nil)
        isMounted.store(true, ordering: .sequentiallyConsistent)
        #expect(await gatedPipeline.image(for: midFlightRef, size: .grid, maximumPixelSize: 480)?.width == 480)

        let work = FileManager.default.temporaryDirectory.appendingPathComponent("avc-dmg-play-\(UUID().uuidString)", isDirectory: true)
        let staging = work.appendingPathComponent("staging", isDirectory: true)
        let mountPoint = work.appendingPathComponent("mnt", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: mountPoint, withIntermediateDirectories: true)
        let resolvedMount = mountPoint.resolvingSymlinksInPath()
        defer { try? FileManager.default.removeItem(at: work) }

        try await Originals.writeVideo(to: staging.appendingPathComponent("clip.mp4"))
        let dmgURL = work.appendingPathComponent("playback.dmg")
        try runHdiutil([
            "create", "-quiet", "-fs", "HFS+", "-volname", "AVCPlay\(UUID().uuidString.prefix(6))",
            "-srcfolder", staging.path, "-format", "UDRO", dmgURL.path,
        ])
        try runHdiutil(["attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", resolvedMount.path, dmgURL.path])
        var detached = false
        defer { if !detached { _ = try? runHdiutil(["detach", "-quiet", resolvedMount.path]) } }

        let clipURL = resolvedMount.appendingPathComponent("clip.mp4")
        let model = await MainActor.run { LibraryModel(home: home, text: Localization(language: "en")) }
        await model.playback.play(clipURL)
        #expect(await MainActor.run { model.playback.state } == .ready)
        #expect(Originals.isOpen(clipURL))

        await MainActor.run { model.volumeWillUnmount(resolvedMount) }
        #expect(await MainActor.run { model.playback.state == .idle && model.playback.player.currentItem == nil })

        let deadline = ContinuousClock.now + .seconds(10)
        while Originals.isOpen(clipURL) && ContinuousClock.now < deadline {
            await Task.yield()
        }
        #expect(!Originals.isOpen(clipURL))

        try runHdiutil(["detach", "-quiet", resolvedMount.path])
        detached = true
    }

    @Test func stalledExternalVolumeNeverBlocksLocalOrHealthyVolumeAndRespectsConcurrencyCap() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        let stalledRoot = scratch.file("stalled-vol")
        let healthyRoot = scratch.file("healthy-vol")
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: stalledRoot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: healthyRoot, withIntermediateDirectories: true)

        let stalledPaths = try (0..<12).map { index -> URL in
            let url = stalledRoot.appendingPathComponent("s-\(index).jpg")
            try Originals.writeImage(to: url, type: .jpeg, width: 200, height: 150)
            return url
        }
        let healthyPaths = try (0..<6).map { index -> URL in
            let url = healthyRoot.appendingPathComponent("h-\(index).jpg")
            try Originals.writeImage(to: url, type: .jpeg, width: 200, height: 150)
            return url
        }
        let localRefs = try (0..<6).map { index -> ArtworkReference in
            let fp = "local-\(index)"
            try Originals.writeImage(
                to: URL(fileURLWithPath: "\(home.photoProxies)/\(fp).jpg"), type: .jpeg, width: 200, height: 150
            )
            return .photo(fingerprint: fp, originalPath: "", hasThumbnail: false, hasProxy: true)
        }

        let stalledFull = AsyncLatch(count: ImagePipeline.volumeConcurrency)
        let stalledGate = BlockingGate()
        let stalledTracker = ConcurrencyTracker()
        let healthyTracker = ConcurrencyTracker()
        let table = MountTable(mounts: [
            .init(path: stalledRoot.path, isLocal: false),
            .init(path: healthyRoot.path, isLocal: false),
            .init(path: "/", isLocal: true),
        ])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            if path.hasPrefix(stalledRoot.path) {
                _ = stalledTracker.enter()
                stalledFull.signal()
                stalledGate.wait()
                let img = ImageDecoder.decode(path: path, maximumPixelSize: size)
                stalledTracker.exit()
                return img
            }
            if path.hasPrefix(healthyRoot.path) {
                _ = healthyTracker.enter()
                let img = ImageDecoder.decode(path: path, maximumPixelSize: size)
                healthyTracker.exit()
                return img
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        defer { stalledGate.openAll() }

        let stalledTasks = stalledPaths.map { url in Task { await pipeline.crop(at: url.path, maximumPixelSize: 200) } }
        await stalledFull.wait()

        let localResults = await withTaskGroup(of: Bool.self) { group in
            for ref in localRefs {
                group.addTask { await pipeline.image(for: ref, size: .preview, maximumPixelSize: 200) != nil }
            }
            var count = 0
            for await ok in group where ok { count += 1 }
            return count
        }
        let healthyResults = await withTaskGroup(of: Bool.self) { group in
            for url in healthyPaths {
                group.addTask { await pipeline.crop(at: url.path, maximumPixelSize: 200) != nil }
            }
            var count = 0
            for await ok in group where ok { count += 1 }
            return count
        }

        #expect(localResults == localRefs.count)
        #expect(healthyResults == healthyPaths.count)
        #expect(stalledTracker.finished == 0)
        #expect(stalledTracker.peak == ImagePipeline.volumeConcurrency)
        #expect(healthyTracker.peak <= ImagePipeline.volumeConcurrency)

        for task in stalledTasks { task.cancel() }
        stalledGate.openAll()
        for task in stalledTasks { _ = await task.value }
        #expect(stalledTracker.peak <= ImagePipeline.volumeConcurrency)
        #expect(pipeline.activeFlightCount == 0)
    }

    @Test func cancelledWaiterOnStalledFlightResumesWithoutWaitingForStalledDecode() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        let stalledRoot = scratch.file("stalled-waiter-vol")
        let healthyRoot = scratch.file("healthy-waiter-vol")
        try FileManager.default.createDirectory(at: stalledRoot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: healthyRoot, withIntermediateDirectories: true)
        let stalledFile = stalledRoot.appendingPathComponent("hung.jpg")
        let healthyFile = healthyRoot.appendingPathComponent("ok.jpg")
        try Originals.writeImage(to: stalledFile, type: .jpeg, width: 200, height: 150)
        try Originals.writeImage(to: healthyFile, type: .jpeg, width: 200, height: 150)

        let started = AsyncLatch()
        let joined = AsyncLatch()
        let gate = BlockingGate()
        let table = MountTable(mounts: [
            .init(path: stalledRoot.path, isLocal: false),
            .init(path: healthyRoot.path, isLocal: false),
            .init(path: "/", isLocal: true),
        ])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            if path == stalledFile.path {
                started.signal()
                gate.wait()
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        }, hooks: .init(afterJoin: { joined.signal() }))
        defer { gate.openAll() }

        let waiter2Completed = Atomic(false)
        let waiter1 = Task { await pipeline.crop(at: stalledFile.path, maximumPixelSize: 200) }
        await started.wait()

        let waiter2 = Task {
            _ = await pipeline.crop(at: stalledFile.path, maximumPixelSize: 200)
            waiter2Completed.store(true, ordering: .sequentiallyConsistent)
        }
        await joined.wait()
        waiter2.cancel()

        #expect(await pipeline.crop(at: healthyFile.path, maximumPixelSize: 200) != nil)
        withKnownIssue("ImagePipeline does not resume a cancelled flight waiter's continuation until the in-flight stalled decode returns") {
            let completed = waiter2Completed.load(ordering: .sequentiallyConsistent)
            #expect(completed)
        }

        gate.openAll()
        _ = await waiter1.value
        await waiter2.value
        #expect(pipeline.activeFlightCount == 0)
    }

    @MainActor
    @Test func cancelledOriginalLookupQueuedBehindStalledVolumeResumesImmediately() async throws {
        let tag = UUID().uuidString.prefix(8)
        let stalledVol = "/synthetic/stalled-cancel-\(tag)"
        let healthyVol = "/synthetic/healthy-cancel-\(tag)"
        let started = AsyncLatch(count: OriginalLookup.checksPerVolume)
        let gate = BlockingGate()
        let resolver = ArtworkResolver(
            home: CatalogHome(homeDirectory: "/synthetic"),
            mounts: { MountTable(mounts: [.init(path: stalledVol, isLocal: true), .init(path: healthyVol, isLocal: true)]) },
            fileExists: { path in
                if path.hasPrefix(stalledVol) {
                    started.signal()
                    gate.wait()
                }
                return true
            }
        )
        defer { gate.openAll() }

        func req(_ path: String) -> OriginalLookup.Request {
            .init(artwork: .photo(fingerprint: path, originalPath: path, hasThumbnail: false, hasProxy: false), mounts: 0)
        }

        let blockers = (0..<OriginalLookup.checksPerVolume).map { idx in
            Task { await OriginalLookup(patience: .seconds(60)).resolve(req("\(stalledVol)/b\(idx).jpg"), with: resolver) }
        }
        await started.wait()

        let queuedCompleted = Atomic(false)
        let queued = Task {
            await OriginalLookup(patience: .seconds(60)).resolve(req("\(stalledVol)/queued.jpg"), with: resolver)
            queuedCompleted.store(true, ordering: .sequentiallyConsistent)
        }
        let queueDeadline = ContinuousClock.now + .seconds(15)
        while (OriginalLookup.queues.withLock { $0[stalledVol]?.operationCount ?? 0 }) < OriginalLookup.checksPerVolume + 1 {
            try #require(ContinuousClock.now < queueDeadline)
            await Task.yield()
        }
        queued.cancel()

        let healthyLookup = OriginalLookup(patience: .seconds(60))
        await healthyLookup.resolve(req("\(healthyVol)/fast.jpg"), with: resolver)
        #expect(healthyLookup.path(for: req("\(healthyVol)/fast.jpg")) == "\(healthyVol)/fast.jpg")

        withKnownIssue("OriginalLookup does not resume a cancelled queued check's continuation until a slot on the stalled volume unblocks") {
            let completed = queuedCompleted.load(ordering: .sequentiallyConsistent)
            #expect(completed)
        }

        for task in blockers { task.cancel() }
        gate.openAll()
        for task in blockers { await task.value }
        await queued.value
    }

    private func runHdiutil(_ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
        process.arguments = arguments
        let stderr = Pipe()
        process.standardError = stderr
        try process.run()
        process.waitUntilExit()
        try #require(
            process.terminationStatus == 0,
            "hdiutil \(arguments.joined(separator: " ")) failed: \(String(decoding: stderr.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self))"
        )
    }
}
