@testable import AVCApp
@testable import AVCCore
import Compression
import CoreGraphics
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers

private enum SyntheticPNG {
    private static let crcTable: [UInt32] = (0..<256).map { index in
        var value = UInt32(index)
        for _ in 0..<8 { value = (value & 1) != 0 ? (0xEDB8_8320 ^ (value >> 1)) : (value >> 1) }
        return value
    }

    static func writeHugeSolid(to url: URL, width: Int, height: Int) throws {
        let rowBytes = 1 + (width + 7) / 8
        let rawCount = rowBytes * height
        var raw = Data(count: rawCount)
        let compressedCapacity = max(65_536, rawCount / 4)
        var compressed = Data(count: compressedCapacity)
        let encodedSize = raw.withUnsafeBytes { source in
            compressed.withUnsafeMutableBytes { destination in
                compression_encode_buffer(
                    destination.bindMemory(to: UInt8.self).baseAddress!,
                    compressedCapacity,
                    source.bindMemory(to: UInt8.self).baseAddress!,
                    rawCount,
                    nil,
                    COMPRESSION_ZLIB
                )
            }
        }
        try #require(encodedSize > 0)
        raw.removeAll(keepingCapacity: false)
        compressed.count = encodedSize

        var zlib = Data([0x78, 0x01])
        zlib.append(compressed)
        let adlerS1: UInt32 = 1
        let adlerS2 = UInt32(rawCount % 65_521)
        zlib.appendBigEndian((adlerS2 << 16) | adlerS1)

        var ihdr = Data()
        ihdr.appendBigEndian(UInt32(width))
        ihdr.appendBigEndian(UInt32(height))
        ihdr.append(contentsOf: [1, 0, 0, 0, 0])

        var png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        appendChunk(&png, type: "IHDR", payload: ihdr)
        appendChunk(&png, type: "IDAT", payload: zlib)
        appendChunk(&png, type: "IEND", payload: Data())
        try png.write(to: url)
    }

    private static func appendChunk(_ output: inout Data, type: String, payload: Data) {
        output.appendBigEndian(UInt32(payload.count))
        let typeBytes = Data(type.utf8)
        output.append(typeBytes)
        output.append(payload)
        var crc: UInt32 = 0xFFFF_FFFF
        for byte in typeBytes { crc = crcTable[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8) }
        for byte in payload { crc = crcTable[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8) }
        output.appendBigEndian(crc ^ 0xFFFF_FFFF)
    }
}

private extension Data {
    mutating func appendBigEndian(_ value: UInt32) {
        var big = value.bigEndian
        Swift.withUnsafeBytes(of: &big) { append(contentsOf: $0) }
    }
}

@Suite("Damaged media handling across decoder, image pipeline and playback")
struct DamagedMediaStressTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome
    private static let proxyWidth = 640

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)
    }

    private func pipeline(
        mounts: MountTable = MountTable(mounts: [.init(path: "/", isLocal: true)]),
        decode: @escaping ImagePipeline.Decode = ImageDecoder.decode
    ) -> ImagePipeline {
        ImagePipeline(home: home, mounts: { mounts }, decode: decode)
    }

    private func photoWithProxy(_ name: String, originalURL: URL? = nil, proxy: Bool = true) throws -> ArtworkReference {
        if proxy {
            try Originals.writeImage(
                to: URL(fileURLWithPath: "\(home.photoProxies)/\(name).jpg"),
                type: .jpeg, width: Self.proxyWidth, height: 480
            )
        }
        return .photo(
            fingerprint: name,
            originalPath: (originalURL ?? scratch.file(name + ".jpg")).path,
            hasThumbnail: false,
            hasProxy: proxy
        )
    }

    @Test func zeroByteImagesAndVideosDegradeCleanlyWithoutCachingErrors() async throws {
        let zeroPhotoURL = scratch.file("empty.jpg")
        try Data().write(to: zeroPhotoURL)
        let zeroGridURL = URL(fileURLWithPath: "\(home.photoThumbnails)/zero-grid.grid.jpg")
        try Data().write(to: zeroGridURL)

        let pipeline = pipeline()
        #expect(ImageDecoder.decode(path: zeroPhotoURL.path, maximumPixelSize: 480) == nil)

        let originalRef = try photoWithProxy("zero-orig", originalURL: zeroPhotoURL)
        #expect(await pipeline.image(for: originalRef, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(pipeline.cachedImage(for: originalRef, size: .original, maximumPixelSize: 3200) == nil)

        let gridOnlyRef = ArtworkReference.photo(fingerprint: "zero-grid", originalPath: zeroPhotoURL.path, hasThumbnail: false, hasProxy: false)
        #expect(await pipeline.image(for: gridOnlyRef, size: .grid, maximumPixelSize: 480) == nil)
        #expect(await pipeline.crop(at: zeroPhotoURL.path, maximumPixelSize: 192) == nil)

        try Originals.writeImage(to: zeroGridURL, type: .jpeg, width: 320, height: 240)
        #expect(await pipeline.image(for: gridOnlyRef, size: .grid, maximumPixelSize: 480)?.width == 320)

        let zeroVideoURL = scratch.file("empty.mp4")
        try Data().write(to: zeroVideoURL)
        let playback = await MainActor.run { PlaybackController() }
        await playback.play(zeroVideoURL)
        let state = await MainActor.run { (playback.state, playback.player.currentItem == nil) }
        #expect(state.0 == .unplayable && state.1)
    }

    @Test func truncatedJPEGAndTruncatedMP4HandleGracefully() async throws {
        let validJPEG = scratch.file("valid.jpg")
        try Originals.writeImage(to: validJPEG, type: .jpeg, width: 1000, height: 800)
        let fullJPEG = try Data(contentsOf: validJPEG)

        let headerCutJPEG = scratch.file("header-cut.jpg")
        try fullJPEG.prefix(24).write(to: headerCutJPEG)
        #expect(ImageDecoder.decode(path: headerCutJPEG.path, maximumPixelSize: 480) == nil)

        let pipeline = pipeline()
        let headerCutRef = try photoWithProxy("header-cut", originalURL: headerCutJPEG)
        #expect(await pipeline.image(for: headerCutRef, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(pipeline.cachedImage(for: headerCutRef, size: .original, maximumPixelSize: 3200) == nil)

        let midScanJPEG = scratch.file("mid-scan.jpg")
        try fullJPEG.prefix(max(64, fullJPEG.count / 3)).write(to: midScanJPEG)
        let midResult = ImageDecoder.decode(path: midScanJPEG.path, maximumPixelSize: 480)
        if let midResult { #expect(max(midResult.width, midResult.height) <= 480) }

        let validMP4 = scratch.file("valid.mp4")
        try await Originals.writeVideo(to: validMP4)
        let fullMP4 = try Data(contentsOf: validMP4)

        let playback = await MainActor.run { PlaybackController() }
        for (label, length) in [("tiny", 64), ("header", 512), ("half", fullMP4.count / 2)] {
            let cutURL = scratch.file("truncated-\(label).mp4")
            try fullMP4.prefix(min(length, fullMP4.count)).write(to: cutURL)
            await playback.play(cutURL)
            let state = await MainActor.run { (playback.state, playback.player.currentItem == nil) }
            #expect(state.0 == .unplayable && state.1, "truncated \(label) mp4 must be unplayable")
        }
    }

    @Test func wrongExtensionsDecodeByContentOrDegradeCleanly() async throws {
        let pngNamedJPG = scratch.file("actually-png.jpg")
        try Originals.writeImage(to: pngNamedJPG, type: .png, width: 600, height: 400)
        #expect(ImageDecoder.decode(path: pngNamedJPG.path, maximumPixelSize: 480)?.width == 480)

        let mp4Source = scratch.file("real.mp4")
        try await Originals.writeVideo(to: mp4Source)
        let mp4NamedJPG = scratch.file("actually-mp4.jpg")
        try FileManager.default.copyItem(at: mp4Source, to: mp4NamedJPG)
        #expect(ImageDecoder.decode(path: mp4NamedJPG.path, maximumPixelSize: 480) == nil)

        let pipeline = pipeline()
        let ref = try photoWithProxy("mp4-as-jpg", originalURL: mp4NamedJPG)
        #expect(await pipeline.image(for: ref, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(pipeline.cachedImage(for: ref, size: .original, maximumPixelSize: 3200) == nil)

        let jpgNamedMP4 = scratch.file("actually-jpg.mp4")
        try Originals.writeImage(to: jpgNamedMP4, type: .jpeg, width: 400, height: 300)
        let playback = await MainActor.run { PlaybackController() }
        await playback.play(jpgNamedMP4)
        let state = await MainActor.run { (playback.state, playback.player.currentItem == nil) }
        #expect(state.0 == .unplayable && state.1)

        let textNamedHEIC = scratch.file("text.heic")
        try Data("plain text pretending to be heic".utf8).write(to: textNamedHEIC)
        #expect(ImageDecoder.decode(path: textNamedHEIC.path, maximumPixelSize: 480) == nil)
    }

    @Test func hugeDimensionImagesAreSubsampledWithinPixelAndCacheBounds() async throws {
        let hugeSquare = scratch.file("huge-16384.png")
        try SyntheticPNG.writeHugeSolid(to: hugeSquare, width: 16_384, height: 16_384)

        let gridImage = try #require(ImageDecoder.decode(path: hugeSquare.path, maximumPixelSize: 480))
        #expect(gridImage.width == 480 && gridImage.height == 480)
        #expect(gridImage.bytesPerRow * gridImage.height < 4 << 20)

        let originalRef = try photoWithProxy("huge-orig", originalURL: hugeSquare)
        let pipeline = pipeline(mounts: MountTable(mounts: [.init(path: "/", isLocal: true)]))
        let decoded = try #require(await pipeline.image(for: originalRef, size: .original, maximumPixelSize: 1600))
        #expect(max(decoded.width, decoded.height) == 1600)
        #expect(decoded.bytesPerRow * decoded.height < 16 << 20)

        let panorama = scratch.file("panorama-20000x64.png")
        try SyntheticPNG.writeHugeSolid(to: panorama, width: 20_000, height: 64)
        let panoThumb = try #require(ImageDecoder.decode(path: panorama.path, maximumPixelSize: 480))
        #expect(panoThumb.width <= 480 && panoThumb.height >= 1 && panoThumb.height <= 480)
    }

    @Test func noPermissionFilesFallBackCleanlyAndRecoverWhenReadable() async throws {
        let lockedPhoto = scratch.file("locked.jpg")
        try Originals.writeImage(to: lockedPhoto, type: .jpeg, width: 1200, height: 800)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedPhoto.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedPhoto.path) }

        let localPipeline = pipeline()
        let ref = try photoWithProxy("locked-photo", originalURL: lockedPhoto)
        #expect(localPipeline.artwork.original(of: ref) == .missing)
        #expect(await localPipeline.image(for: ref, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(localPipeline.cachedImage(for: ref, size: .original, maximumPixelSize: 3200) == nil)

        let remoteTable = MountTable(mounts: [.init(path: scratch.url.path, isLocal: false), .init(path: "/", isLocal: true)])
        let remotePipeline = pipeline(mounts: remoteTable)
        #expect(await remotePipeline.image(for: ref, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(remotePipeline.cachedImage(for: ref, size: .original, maximumPixelSize: 3200) == nil)

        let sidecarFolder = scratch.file("video-folder")
        let lockedSidecar = sidecarFolder.appendingPathComponent(".ai-video-cataloger/thumbnails/locked-clip.grid.jpg")
        try FileManager.default.createDirectory(at: lockedSidecar.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Originals.writeImage(to: lockedSidecar, type: .jpeg, width: 480, height: 320)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedSidecar.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedSidecar.path) }
        let sidecarRef = ArtworkReference.video(
            folder: FolderReference(folderID: "vid-perm", path: sidecarFolder.path, displayName: "video-folder"),
            fileName: "locked-clip.mp4", finalName: nil
        )
        #expect(await localPipeline.image(for: sidecarRef, size: .grid, maximumPixelSize: 480) == nil)
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedSidecar.path)
        #expect(await localPipeline.image(for: sidecarRef, size: .grid, maximumPixelSize: 480)?.width == 480)

        let lockedVideo = scratch.file("locked.mp4")
        try await Originals.writeVideo(to: lockedVideo)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: lockedVideo.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedVideo.path) }

        let playback = await MainActor.run { PlaybackController() }
        await playback.play(lockedVideo)
        #expect(await MainActor.run { playback.state } == .unplayable)

        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedPhoto.path)
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: lockedVideo.path)

        #expect(await localPipeline.image(for: ref, size: .original, maximumPixelSize: 3200)?.width == 1200)
        #expect(await remotePipeline.image(for: ref, size: .original, maximumPixelSize: 3200)?.width == 1200)
        await playback.play(lockedVideo)
        #expect(await MainActor.run { playback.state } == .ready)
        await MainActor.run { playback.release() }
    }

    @Test func fileReplacedWhileBeingReadIsNotCachedAsStaleAndNextReadGetsReplacement() async throws {
        let thumbURL = URL(fileURLWithPath: "\(home.photoThumbnails)/replaced.grid.jpg")
        try Originals.writeImage(to: thumbURL, type: .jpeg, width: 300, height: 200)
        let replacementURL = scratch.file("replacement.jpg")
        try Originals.writeImage(to: replacementURL, type: .jpeg, width: 420, height: 280)

        let enteredDecode = AsyncLatch()
        let allowDecodeToFinish = BlockingGate()
        let decodeCount = Atomic(0)
        let pipeline = pipeline(decode: { path, size in
            let attempt = decodeCount.add(1, ordering: .sequentiallyConsistent).newValue
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if attempt == 1 {
                enteredDecode.signal()
                allowDecodeToFinish.wait()
            }
            return image
        })
        defer { allowDecodeToFinish.openAll() }

        let ref = ArtworkReference.photo(fingerprint: "replaced", originalPath: "", hasThumbnail: false, hasProxy: false)
        let firstTask = Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await enteredDecode.wait()

        _ = try FileManager.default.replaceItemAt(thumbURL, withItemAt: replacementURL)
        allowDecodeToFinish.openAll()

        let firstResult = try await firstTask.completed()
        #expect(firstResult?.width == 300)
        #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480) == nil)

        let secondResult = await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)
        #expect(secondResult?.width == 420)
        #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480)?.width == 420)
        #expect(decodeCount.load(ordering: .sequentiallyConsistent) == 2)
    }

    @Test func fileReplacedWithCorruptBytesWhileBeingReadDoesNotCacheCorruptState() async throws {
        let thumbURL = URL(fileURLWithPath: "\(home.photoThumbnails)/replaced-corrupt.grid.jpg")
        try Originals.writeImage(to: thumbURL, type: .jpeg, width: 300, height: 200)
        let corruptURL = scratch.file("corrupt-replacement.jpg")
        try Data("corrupted bytes".utf8).write(to: corruptURL)

        let entered = AsyncLatch()
        let finish = BlockingGate()
        let calls = Atomic(0)
        let pipeline = pipeline(decode: { path, size in
            let attempt = calls.add(1, ordering: .sequentiallyConsistent).newValue
            let image = ImageDecoder.decode(path: path, maximumPixelSize: size)
            if attempt == 1 {
                entered.signal()
                finish.wait()
            }
            return image
        })
        defer { finish.openAll() }

        let ref = ArtworkReference.photo(fingerprint: "replaced-corrupt", originalPath: "", hasThumbnail: false, hasProxy: false)
        let first = Task { await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) }
        try await entered.wait()

        _ = try FileManager.default.replaceItemAt(thumbURL, withItemAt: corruptURL)
        finish.openAll()
        #expect(try await first.completed()?.width == 300)
        #expect(pipeline.cachedImage(for: ref, size: .grid, maximumPixelSize: 480) == nil)
        #expect(await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480) == nil)

        try Originals.writeImage(to: thumbURL, type: .jpeg, width: 360, height: 240)
        #expect(await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)?.width == 360)
    }

    @Test func symlinkLoopsTerminateCleanlyAcrossAllMediaAndCatalogEntryPoints() async throws {
        let loopA = scratch.file("loop-a.jpg")
        let loopB = scratch.file("loop-b.jpg")
        let selfLoop = scratch.file("self-loop.mp4")
        try FileManager.default.createSymbolicLink(atPath: loopA.path, withDestinationPath: loopB.path)
        try FileManager.default.createSymbolicLink(atPath: loopB.path, withDestinationPath: loopA.path)
        try FileManager.default.createSymbolicLink(atPath: selfLoop.path, withDestinationPath: selfLoop.path)

        #expect(!FileStamp(path: loopA.path).exists)
        #expect(!FileStamp(path: selfLoop.path).exists)
        #expect(ImageDecoder.decode(path: loopA.path, maximumPixelSize: 480) == nil)

        let pipeline = pipeline()
        let photoRef = try photoWithProxy("loop-photo", originalURL: loopA)
        #expect(pipeline.artwork.original(of: photoRef) == .missing)
        #expect(await pipeline.image(for: photoRef, size: .original, maximumPixelSize: 3200)?.width == Self.proxyWidth)
        #expect(await pipeline.crop(at: loopA.path, maximumPixelSize: 192) == nil)

        let lookup = await MainActor.run { OriginalLookup(patience: .seconds(10)) }
        let lookupReq = OriginalLookup.Request(artwork: photoRef, mounts: 0)
        await lookup.resolve(lookupReq, with: pipeline.artwork)
        #expect(await MainActor.run { lookup.lastFound } == .missing)

        let playback = await MainActor.run { PlaybackController() }
        await playback.play(selfLoop)
        #expect(await MainActor.run { playback.state == .unplayable && playback.player.currentItem == nil })

        #expect(SourceSignature(path: loopA.path) == nil)
        #expect(throws: CatalogError.sourceKeepsChanging(database: loopA.lastPathComponent)) {
            _ = try PrivateClone(of: loopA.path)
        }
    }
}
