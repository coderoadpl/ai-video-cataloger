import AVCCore
import CoreGraphics
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers
@testable import AVCApp

@Suite("Preview images")
struct ImagePipelineTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome
    private let share = "/" + "Volumes" + "/share"
    private static let proxyWidth = 640

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
    }

    private func pipeline(limits: ImagePipeline.Limits = .init()) -> ImagePipeline {
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        return ImagePipeline(home: home, mounts: { table }, limits: limits)
    }

    private func photo(_ name: String, at path: String? = nil, proxy: Bool = true) throws -> ArtworkReference {
        if proxy {
            try Originals.writeImage(
                to: URL(fileURLWithPath: "\(home.photoProxies)/\(name).jpg"), type: .jpeg, width: Self.proxyWidth, height: 480
            )
        }
        return .photo(fingerprint: name, originalPath: path ?? scratch.file(name).path, hasThumbnail: false, hasProxy: proxy)
    }

    @Test(arguments: [UTType.jpeg, .png, .heic, .tiff])
    func originalsAreDecodedAtTheRequestedSize(type: UTType) async throws {
        let reference = try photo("original")
        try Originals.writeImage(to: scratch.file("original"), type: type)
        let pipeline = pipeline()
        #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == 1200)
        #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 900)?.width == 900)
        #expect(await pipeline.image(for: reference, size: .preview, maximumPixelSize: 3200)?.width == Self.proxyWidth)
    }

    @Test func offlineMissingAndDamagedOriginalsFallBackToTheProxy() async throws {
        try Data("not an image".utf8).write(to: scratch.file("damaged"))
        let pipeline = pipeline()
        for (reference, availability) in [
            (try photo("offline", at: share + "/a.jpg"), OriginalAvailability.volumeOffline),
            (try photo("missing"), .missing),
            (try photo("damaged"), .available(path: scratch.file("damaged").path)),
        ] {
            #expect(pipeline.artwork.original(of: reference) == availability)
            #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        }
        let unknown = try photo("unknown", proxy: false)
        #expect(await pipeline.image(for: unknown, size: .original, maximumPixelSize: 3200) == nil)
    }

    @Test(arguments: [true, false])
    func aRepairedOriginalReplacesTheFallback(isLocal: Bool) async throws {
        let table = MountTable(mounts: [.init(path: scratch.url.path, isLocal: isLocal)])
        let pipeline = ImagePipeline(home: home, mounts: { table })
        let damaged = scratch.file("damaged")
        try Data("not an image".utf8).write(to: damaged)
        for name in ["damaged", "missing"] {
            let reference = try photo(name)
            #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
            #expect(pipeline.cachedImage(for: reference, size: .original, maximumPixelSize: 3200) == nil)
            try Originals.writeImage(to: scratch.file(name), type: .jpeg)
            #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == 1200)
            #expect(pipeline.cachedImage(for: reference, size: .original, maximumPixelSize: 3200)?.width == 1200)
        }
    }

    @Test func aRemountedVolumeServesTheOriginalAgain() async throws {
        let isMounted = Atomic(false)
        let mount = MountTable.Mount(path: scratch.url.path, isLocal: false)
        let pipeline = ImagePipeline(home: home, mounts: {
            MountTable(mounts: isMounted.load(ordering: .relaxed) ? [mount] : [])
        })
        let reference = try photo("remounted")
        try Originals.writeImage(to: scratch.file("remounted"), type: .jpeg)
        #expect(pipeline.artwork.original(of: reference) == .volumeOffline)
        #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)

        isMounted.store(true, ordering: .relaxed)
        #expect(await pipeline.image(for: reference, size: .original, maximumPixelSize: 3200)?.width == 1200)
    }

    private func writeThumbnail(_ name: String, width: Int) throws {
        let url = URL(fileURLWithPath: "\(home.photoThumbnails)/\(name).grid.jpg")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Originals.writeImage(to: url, type: .jpeg, width: width, height: 200)
    }

    private func gridWidth(_ reference: ArtworkReference, in pipeline: ImagePipeline) async -> Int? {
        await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480)?.width
    }

    @Test func aSlowFallbackNeverOverwritesANewerPreferredThumbnail() async throws {
        let reference = try photo("ordered")
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            let decoded = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path.hasSuffix("ordered.jpg"), !started.exchange(true, ordering: .relaxed) {
                _ = release.wait(timeout: .now() + 10)
            }
            return decoded
        })
        let older = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        defer { release.signal() }
        for _ in 0..<500 where !started.load(ordering: .relaxed) { try await Task.sleep(for: .milliseconds(10)) }
        let didStart = started.load(ordering: .relaxed)
        try #require(didStart)
        try writeThumbnail("ordered", width: 400)
        #expect(await gridWidth(reference, in: pipeline) == 400)
        release.signal()
        _ = await older.value
        #expect(pipeline.cachedImage(for: reference, size: .grid, maximumPixelSize: 480)?.width == 400)
    }

    @Test func aSlowFallbackNeverOverwritesAThumbnailConfirmedMeanwhile() async throws {
        let reference = try photo("confirmed")
        try writeThumbnail("confirmed", width: 400)
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            let decoded = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path.hasSuffix("confirmed.jpg") {
                started.store(true, ordering: .relaxed)
                _ = release.wait(timeout: .now() + 60)
            }
            return decoded
        })
        #expect(await gridWidth(reference, in: pipeline) == 400)
        let thumbnail = "\(home.photoThumbnails)/confirmed.grid.jpg"
        try FileManager.default.moveItem(atPath: thumbnail, toPath: thumbnail + ".away")
        let fallback = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        defer { release.signal() }
        try await HostedApp.waitUntil("the fallback decode starts") { started.load(ordering: .relaxed) }
        try FileManager.default.moveItem(atPath: thumbnail + ".away", toPath: thumbnail)
        #expect(await gridWidth(reference, in: pipeline) == 400)
        release.signal()
        #expect(await fallback.value?.width == 480)
        #expect(pipeline.cachedImage(for: reference, size: .grid, maximumPixelSize: 480)?.width == 400)
    }

    @Test func aRegeneratedThumbnailReplacesTheCachedOne() async throws {
        let reference = try photo("regenerated", proxy: false)
        let pipeline = pipeline()
        try writeThumbnail("regenerated", width: 300)
        #expect(await gridWidth(reference, in: pipeline) == 300)
        try writeThumbnail("regenerated", width: 320)
        #expect(await gridWidth(reference, in: pipeline) == 320)
        #expect(pipeline.cachedImage(for: reference, size: .grid, maximumPixelSize: 480)?.width == 320)
    }

    @Test func anUnchangedThumbnailIsDecodedOnce() async throws {
        let reference = try photo("unchanged", proxy: false)
        let pipeline = pipeline()
        try writeThumbnail("unchanged", width: 300)
        let first = await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480)
        let second = await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480)
        #expect(first != nil && first === second)
    }

    @Test func aMissingThumbnailAppearsAndABetterOneTakesOver() async throws {
        let reference = try photo("late", proxy: false)
        let pipeline = pipeline()
        #expect(await gridWidth(reference, in: pipeline) == nil)
        _ = try photo("late")
        let withProxy = ArtworkReference.photo(fingerprint: "late", originalPath: "", hasThumbnail: false, hasProxy: true)
        #expect(await gridWidth(withProxy, in: pipeline) == 480)
        try writeThumbnail("late", width: 300)
        #expect(await gridWidth(withProxy, in: pipeline) == 300)
    }

    @Test func aDeletedThumbnailStaysOnScreen() async throws {
        let reference = try photo("deleted", proxy: false)
        let pipeline = pipeline()
        try writeThumbnail("deleted", width: 300)
        #expect(await gridWidth(reference, in: pipeline) == 300)
        try FileManager.default.removeItem(atPath: "\(home.photoThumbnails)/deleted.grid.jpg")
        #expect(await gridWidth(reference, in: pipeline) == 300)
    }

    @Test func aRegeneratedFaceReplacesTheCachedOne() async throws {
        let pipeline = pipeline()
        let face = scratch.file("face.jpg")
        for width in [200, 220] {
            try Originals.writeImage(to: face, type: .jpeg, width: width, height: 180)
            #expect(await pipeline.crop(at: face.path, maximumPixelSize: 480)?.width == width)
            #expect(pipeline.cachedCrop(at: face.path)?.width == width)
        }
    }

    @Test func eachPixelSizeIsCachedSeparately() async throws {
        let reference = try photo("sizes")
        let pipeline = pipeline()
        _ = await pipeline.image(for: reference, size: .preview, maximumPixelSize: 300)
        #expect(pipeline.cachedImage(for: reference, size: .preview, maximumPixelSize: 300)?.width == 300)
        #expect(pipeline.cachedImage(for: reference, size: .preview, maximumPixelSize: 600) == nil)
        #expect(pipeline.cachedImage(for: reference, size: .original, maximumPixelSize: 300) == nil)
    }

    @Test(arguments: [
        ImagePipeline.Limits(images: 4),
        ImagePipeline.Limits(bytes: 4 * 640 * 480 * 4 + 1024),
    ])
    func theCacheStaysWithinItsLimits(limits: ImagePipeline.Limits) async throws {
        let pipeline = pipeline(limits: limits)
        let references = try (0..<12).map { try photo("photo-\($0)") }
        for reference in references {
            #expect(await pipeline.image(for: reference, size: .preview, maximumPixelSize: 1600) != nil)
        }
        let cached = references.filter { pipeline.cachedImage(for: $0, size: .preview, maximumPixelSize: 1600) != nil }
        #expect((1...4).contains(cached.count))
        #expect(await pipeline.image(for: references[0], size: .preview, maximumPixelSize: 1600) != nil)
    }

    @MainActor
    @Test func cancelledRequestsDecodeNothing() async throws {
        let references = try (0..<20).map { try photo("photo-\($0)") }
        let pipeline = pipeline()
        let requests = references.map { reference in
            Task { await pipeline.image(for: reference, size: .preview, maximumPixelSize: 1600) }
        }
        for request in requests.dropLast() { request.cancel() }
        for request in requests.dropLast() { #expect(await request.value == nil) }
        #expect(await requests.last?.value != nil)
        let cached = references.filter { pipeline.cachedImage(for: $0, size: .preview, maximumPixelSize: 1600) != nil }
        #expect(cached.count == 1)
    }

    @Test func staleFallbackNeverReEntersCacheAfterNewerEntryIsEvicted() async throws {
        let target = try photo("evicted-stale")
        let evictors = try (0..<8).map { try photo("evictor-\($0)") }
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, limits: .init(images: 2), decode: { path, size in
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if path.hasSuffix("evicted-stale.jpg"), !started.exchange(true, ordering: .sequentiallyConsistent) {
                _ = release.wait(timeout: .now() + 30)
            }
            return image
        })

        let stale = Task { await pipeline.image(for: target, size: .grid, maximumPixelSize: 480) }
        try await HostedApp.waitUntil("the stale fallback decode starts") { started.load(ordering: .sequentiallyConsistent) }

        try writeThumbnail("evicted-stale", width: 320)
        #expect(await gridWidth(target, in: pipeline) == 320)
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480)?.width == 320)

        for evictor in evictors {
            #expect(await pipeline.image(for: evictor, size: .grid, maximumPixelSize: 480) != nil)
        }
        try #require(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)

        release.signal()
        #expect(await stale.value?.width == 480)
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)
        try await HostedApp.waitUntil("ordering metadata is released once requests finish") { pipeline.trackedOrderingCount == 0 }
    }

    @Test(arguments: [false, true])
    func failingRefreshDoesNotReturnSupersededCachedImage(evictNewer: Bool) async throws {
        let target = try photo("superseded-\(evictNewer)", proxy: false)
        let evictors = try (0..<8).map { try photo("superseded-evictor-\(evictNewer)-\($0)") }
        let corruptMode = Atomic(false)
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, limits: .init(images: 2), decode: { path, size in
            if path.hasSuffix("superseded-\(evictNewer).grid.jpg"),
               corruptMode.load(ordering: .sequentiallyConsistent),
               !started.exchange(true, ordering: .sequentiallyConsistent) {
                _ = release.wait(timeout: .now() + 30)
                return nil
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })

        try writeThumbnail("superseded-\(evictNewer)", width: 300)
        #expect(await gridWidth(target, in: pipeline) == 300)

        let thumbnailPath = "\(home.photoThumbnails)/superseded-\(evictNewer).grid.jpg"
        try Data("bad".utf8).write(to: URL(fileURLWithPath: thumbnailPath))
        corruptMode.store(true, ordering: .sequentiallyConsistent)

        let staleRefresh = Task { await pipeline.image(for: target, size: .grid, maximumPixelSize: 480) }
        try await HostedApp.waitUntil("the failing refresh starts") { started.load(ordering: .sequentiallyConsistent) }

        corruptMode.store(false, ordering: .sequentiallyConsistent)
        try writeThumbnail("superseded-\(evictNewer)", width: 360)
        #expect(await gridWidth(target, in: pipeline) == 360)
        #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480)?.width == 360)

        if evictNewer {
            for evictor in evictors {
                #expect(await pipeline.image(for: evictor, size: .grid, maximumPixelSize: 480) != nil)
            }
            try #require(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)
        }

        release.signal()
        let returnedWidth = await staleRefresh.value?.width
        if evictNewer {
            #expect(returnedWidth == nil)
            #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480) == nil)
        } else {
            #expect(returnedWidth == 360)
            #expect(pipeline.cachedImage(for: target, size: .grid, maximumPixelSize: 480)?.width == 360)
        }
        try await HostedApp.waitUntil("ordering metadata is released once requests finish") { pipeline.trackedOrderingCount == 0 }
    }

    @Test(arguments: [false, true])
    func nonCacheableOriginalFallbackDoesNotReturnSupersededCachedOriginal(evictNewer: Bool) async throws {
        let name = "orig-fallback-\(evictNewer)"
        let target = try photo(name)
        let evictors = try (0..<8).map { try photo("orig-evictor-\(evictNewer)-\($0)") }
        let originalURL = scratch.file(name)
        let corruptMode = Atomic(false)
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, limits: .init(images: 2), decode: { path, size in
            if path == originalURL.path,
               corruptMode.load(ordering: .sequentiallyConsistent),
               !started.exchange(true, ordering: .sequentiallyConsistent) {
                _ = release.wait(timeout: .now() + 30)
                return nil
            }
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })

        try Originals.writeImage(to: originalURL, type: .jpeg, width: 1000, height: 600)
        #expect(await pipeline.image(for: target, size: .original, maximumPixelSize: 3200)?.width == 1000)

        try Data("bad".utf8).write(to: originalURL)
        corruptMode.store(true, ordering: .sequentiallyConsistent)
        let staleOriginal = Task { await pipeline.image(for: target, size: .original, maximumPixelSize: 3200) }
        try await HostedApp.waitUntil("the failing original decode starts") { started.load(ordering: .sequentiallyConsistent) }

        corruptMode.store(false, ordering: .sequentiallyConsistent)
        try Originals.writeImage(to: originalURL, type: .jpeg, width: 1200, height: 800)
        #expect(await pipeline.image(for: target, size: .original, maximumPixelSize: 3200)?.width == 1200)

        if evictNewer {
            for evictor in evictors {
                #expect(await pipeline.image(for: evictor, size: .preview, maximumPixelSize: 1600) != nil)
            }
            try #require(pipeline.cachedImage(for: target, size: .original, maximumPixelSize: 3200) == nil)
        }

        release.signal()
        let returnedWidth = await staleOriginal.value?.width
        if evictNewer {
            #expect(returnedWidth == Self.proxyWidth)
            #expect(pipeline.cachedImage(for: target, size: .original, maximumPixelSize: 3200) == nil)
        } else {
            #expect(returnedWidth == 1200)
            #expect(pipeline.cachedImage(for: target, size: .original, maximumPixelSize: 3200)?.width == 1200)
        }
        try await HostedApp.waitUntil("ordering metadata is released once requests finish") { pipeline.trackedOrderingCount == 0 }
    }
}
