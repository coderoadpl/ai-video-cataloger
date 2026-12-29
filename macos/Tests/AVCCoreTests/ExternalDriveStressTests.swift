@testable import AVCCore
import AVCSynthetic
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import Synchronization
import Testing
import UniformTypeIdentifiers

private func realPath(of path: String) -> String {
    guard let resolved = realpath(path, nil) else { return path }
    defer { free(resolved) }
    return String(cString: resolved)
}

private final class RecordingProbe: Sendable {
    private let existing: Set<String>
    private let visited = Mutex<[String]>([])

    init(existing: Set<String> = []) { self.existing = existing }

    var paths: [String] { visited.withLock { $0 } }

    func exists(_ path: String) -> Bool {
        visited.withLock { $0.append(path) }
        return existing.contains(path)
    }
}

private struct EphemeralDiskImage {
    let imageURL: URL
    let mountPoint: URL

    static func createReadOnly(stagingDirectory: URL, workingDirectory: URL, volumeName: String) throws -> EphemeralDiskImage {
        let imageURL = workingDirectory.appendingPathComponent("\(volumeName).dmg")
        let mountPoint = workingDirectory.appendingPathComponent("mnt-\(volumeName)", isDirectory: true)
        try FileManager.default.createDirectory(at: mountPoint, withIntermediateDirectories: true)
        let resolvedMount = mountPoint.resolvingSymlinksInPath()
        try runHdiutil([
            "create", "-quiet", "-fs", "HFS+", "-volname", volumeName,
            "-srcfolder", stagingDirectory.path, "-format", "UDRO", imageURL.path,
        ])
        return EphemeralDiskImage(imageURL: imageURL, mountPoint: resolvedMount)
    }

    func attachReadOnly() throws {
        try runHdiutil([
            "attach", "-quiet", "-nobrowse", "-readonly",
            "-mountpoint", mountPoint.path, imageURL.path,
        ])
    }

    func detach() throws {
        try runHdiutil(["detach", "-quiet", mountPoint.path])
    }

    func detachBestEffort() {
        _ = try? runHdiutil(["detach", "-quiet", mountPoint.path])
    }

    private static func runHdiutil(_ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
        process.arguments = arguments
        let stderr = Pipe()
        process.standardError = stderr
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let text = String(decoding: stderr.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            throw HdiutilError(arguments: arguments, status: process.terminationStatus, stderr: text)
        }
    }

    private func runHdiutil(_ arguments: [String]) throws {
        try Self.runHdiutil(arguments)
    }

    struct HdiutilError: Error, CustomStringConvertible {
        let arguments: [String]
        let status: Int32
        let stderr: String
        var description: String { "hdiutil \(arguments.joined(separator: " ")) exited \(status): \(stderr)" }
    }
}

private func writeSyntheticJPEG(to url: URL, width: Int, height: Int) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ))
    context.setFillColor(CGColor(srgbRed: 0.15, green: 0.6, blue: 0.35, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let destination = try #require(CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, try #require(context.makeImage()), nil)
    try #require(CGImageDestinationFinalize(destination))
}

@Suite("External drives and read-only volumes", .serialized)
struct ExternalDriveStressTests {
    private static let volumesRoot = "/" + "Volumes"
    private static let externalVolume = volumesRoot + "/ExternalStressDrive"

    @Test func driveMissingAtStartNeverProbesOfflineVolumeAndMirrorsWork() async throws {
        let fixture = try SyntheticHome()
        defer { withExtendedLifetime(fixture) {} }
        let externalVideoFolder = Self.externalVolume + "/videos"
        let externalPhotoFolder = Self.externalVolume + "/photos"
        let derivedPhotoFolderID = FolderIdentity.derivedID(forPath: externalPhotoFolder)

        try CatalogWriter(path: fixture.home.catalogDatabase).execute("""
        UPDATE folders SET current_path = '\(externalVideoFolder)' WHERE folder_id = 'folder-0001'
        """)
        let oldPhotoFolderPath = "/synthetic/library/photos/roll-0001"
        let oldPhotoFolderID = FolderIdentity.derivedID(forPath: oldPhotoFolderPath)
        try CatalogWriter(path: fixture.home.photosDatabase).execute("""
        UPDATE photo_folders SET folder_id = '\(derivedPhotoFolderID)', current_path = '\(externalPhotoFolder)'
        WHERE folder_id = '\(oldPhotoFolderID)';
        UPDATE photos SET folder_id = '\(derivedPhotoFolderID)',
            current_path = replace(current_path, '\(oldPhotoFolderPath)', '\(externalPhotoFolder)')
        WHERE folder_id = '\(oldPhotoFolderID)';
        UPDATE photo_paths SET folder_id = '\(derivedPhotoFolderID)',
            current_path = replace(current_path, '\(oldPhotoFolderPath)', '\(externalPhotoFolder)')
        WHERE folder_id = '\(oldPhotoFolderID)';
        """)

        let offlineTable = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let library = try await CatalogLibrary(home: fixture.home, mounts: { offlineTable })
        let mirrorThumb = fixture.home.readOnlyFolderMirrors + "/folder-0001/thumbnails/clip.grid.jpg"
        let photoProxy = fixture.home.photoProxies + "/pho_0000000.jpg"
        let probe = RecordingProbe(existing: [mirrorThumb, photoProxy])
        let resolver = ArtworkResolver(home: fixture.home, mounts: { offlineTable }, fileExists: probe.exists)

        let offlineVideo = ArtworkReference.video(
            folder: FolderReference(folderID: "folder-0001", path: externalVideoFolder, displayName: "videos"),
            fileName: "clip.mp4", finalName: nil
        )
        let offlinePhoto = ArtworkReference.photo(
            fingerprint: "pho_0000000", originalPath: externalPhotoFolder + "/IMG_00000.jpg",
            hasThumbnail: false, hasProxy: true
        )

        #expect(resolver.original(of: offlineVideo) == .volumeOffline)
        #expect(resolver.original(of: offlinePhoto) == .volumeOffline)
        #expect(resolver.candidates(for: offlineVideo, size: .grid) == [mirrorThumb])
        #expect(resolver.candidates(for: offlinePhoto, size: .original) == [photoProxy])

        let plan = RevealPlan(files: [
            OriginalFile(path: offlineVideo.originalPath, isMissing: false),
            OriginalFile(path: offlinePhoto.originalPath, isMissing: false),
        ], artwork: resolver)
        #expect(plan.paths.isEmpty && plan.offline == 2 && plan.missing == 0)
        #expect(probe.paths.allSatisfy { !$0.hasPrefix(Self.externalVolume) })

        var videoQuery = CollectionQuery()
        videoQuery.media = .video
        videoQuery.filters.hideUnavailable = true
        videoQuery.limit = 200
        let availableVideos = try await library.page(videoQuery)
        #expect(availableVideos.items.allSatisfy { !$0.artwork.originalPath.hasPrefix(Self.externalVolume) })
    }

    @Test func hideUnavailableDropsOfflinePhotosWhenExternalDriveIsUnmounted() async throws {
        let fixture = try SyntheticHome()
        defer { withExtendedLifetime(fixture) {} }
        let externalPhotoFolder = Self.externalVolume + "/photo-archive"
        let derivedID = FolderIdentity.derivedID(forPath: externalPhotoFolder)
        let oldPhotoFolderPath = "/synthetic/library/photos/roll-0001"
        let oldPhotoFolderID = FolderIdentity.derivedID(forPath: oldPhotoFolderPath)
        try CatalogWriter(path: fixture.home.photosDatabase).execute("""
        UPDATE photo_folders SET folder_id = '\(derivedID)', current_path = '\(externalPhotoFolder)'
        WHERE folder_id = '\(oldPhotoFolderID)';
        UPDATE photos SET folder_id = '\(derivedID)',
            current_path = replace(current_path, '\(oldPhotoFolderPath)', '\(externalPhotoFolder)'), missing_at = NULL
        WHERE folder_id = '\(oldPhotoFolderID)';
        UPDATE photo_paths SET folder_id = '\(derivedID)',
            current_path = replace(current_path, '\(oldPhotoFolderPath)', '\(externalPhotoFolder)')
        WHERE folder_id = '\(oldPhotoFolderID)';
        """)
        let offlineTable = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let library = try await CatalogLibrary(home: fixture.home, mounts: { offlineTable })

        var query = CollectionQuery()
        query.media = .photo
        query.filters.hideUnavailable = true
        query.limit = 200
        let page = try await library.page(query)
        let leakedOfflinePhotos = page.items.filter { $0.artwork.originalPath.hasPrefix(Self.externalVolume) }

        withKnownIssue("CatalogLibrary.offlineFolderIDs only checks video folders and PhotoQueries ignores offline external volumes when hideUnavailable is enabled") {
            #expect(leakedOfflinePhotos.isEmpty)
        }
    }

    @Test func driveRemovedAndReturnedUpdatesHideUnavailableAndResolverImmediately() async throws {
        let fixture = try SyntheticHome()
        defer { withExtendedLifetime(fixture) {} }
        let externalFolder = Self.externalVolume + "/trips"
        try CatalogWriter(path: fixture.home.catalogDatabase).execute("""
        UPDATE folders SET current_path = '\(externalFolder)' WHERE folder_id = 'folder-0001';
        UPDATE files SET missing_at = NULL WHERE folder_id = 'folder-0001';
        """)

        let isMounted = Atomic(true)
        let mounts: @Sendable () -> MountTable = {
            let boot = MountTable.Mount(path: "/", isLocal: true)
            let drive = MountTable.Mount(path: Self.externalVolume, isLocal: true)
            return MountTable(mounts: isMounted.load(ordering: .sequentiallyConsistent) ? [boot, drive] : [boot])
        }
        let library = try await CatalogLibrary(home: fixture.home, mounts: mounts)

        var query = CollectionQuery()
        query.media = .video
        query.filters.hideUnavailable = true
        query.limit = 200

        let initial = try await library.page(query)
        let onExternal = initial.items.filter { $0.artwork.originalPath.hasPrefix(externalFolder) }
        #expect(!onExternal.isEmpty)

        isMounted.store(false, ordering: .sequentiallyConsistent)
        let whileRemoved = try await library.page(query)
        #expect(whileRemoved.items.allSatisfy { !$0.artwork.originalPath.hasPrefix(externalFolder) })
        #expect(whileRemoved.videoTotal == initial.videoTotal - onExternal.count)
        let sample = try #require(onExternal.first)
        #expect(library.artwork.original(of: sample.artwork) == .volumeOffline)

        isMounted.store(true, ordering: .sequentiallyConsistent)
        let afterReturn = try await library.page(query)
        #expect(afterReturn.videoTotal == initial.videoTotal)
        #expect(afterReturn.items.filter { $0.artwork.originalPath.hasPrefix(externalFolder) }.count == onExternal.count)
    }

    @Test func readOnlyDiskImageOpensCatalogAndDetachesCleanly() async throws {
        let work = FileManager.default.temporaryDirectory.appendingPathComponent("avc-dmg-ro-\(UUID().uuidString)", isDirectory: true)
        let staging = work.appendingPathComponent("staging", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: work) }

        let stagedHome = CatalogHome(homeDirectory: staging.path)
        try SyntheticCatalog.create(in: stagedHome, profile: .small)
        let samplePhoto = staging.appendingPathComponent("media/sample.jpg")
        try writeSyntheticJPEG(to: samplePhoto, width: 640, height: 480)
        let sampleSidecar = staging.appendingPathComponent("media/.ai-video-cataloger/thumbnails/clip.grid.jpg")
        try writeSyntheticJPEG(to: sampleSidecar, width: 480, height: 320)

        let disk = try EphemeralDiskImage.createReadOnly(
            stagingDirectory: staging, workingDirectory: work,
            volumeName: "AVCRO\(UUID().uuidString.prefix(8))"
        )
        try disk.attachReadOnly()
        var detached = false
        defer { if !detached { disk.detachBestEffort() } }

        let mountedPath = realPath(of: disk.mountPoint.path)
        let probeWrite = disk.mountPoint.appendingPathComponent("must-fail.tmp")
        #expect(throws: (any Error).self) { try Data("x".utf8).write(to: probeWrite) }

        let table = MountTable.current()
        #expect(table.state(ofPath: mountedPath + "/media/sample.jpg") == .local)
        #expect(table.mountPath(ofPath: mountedPath + "/media/sample.jpg") == mountedPath)

        do {
            let library = try await CatalogLibrary(home: CatalogHome(homeDirectory: mountedPath))
            let page = try await library.page(CollectionQuery())
            #expect(page.total > 0)
            #expect(try await !library.facets().folders.isEmpty)
            let decodedOriginal = ImageDecoder.decode(path: mountedPath + "/media/sample.jpg", maximumPixelSize: 320)
            #expect(decodedOriginal?.width == 320)
            let decodedThumb = ImageDecoder.decode(path: mountedPath + "/media/.ai-video-cataloger/thumbnails/clip.grid.jpg", maximumPixelSize: 480)
            #expect(decodedThumb?.width == 480)
        }

        try disk.detach()
        detached = true
    }

    @Test func realDiskImageDetachAndReattachRestoresFileAccess() throws {
        let work = FileManager.default.temporaryDirectory.appendingPathComponent("avc-dmg-cycle-\(UUID().uuidString)", isDirectory: true)
        let staging = work.appendingPathComponent("staging", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: work) }

        try writeSyntheticJPEG(to: staging.appendingPathComponent("thumb.jpg"), width: 480, height: 320)
        let disk = try EphemeralDiskImage.createReadOnly(
            stagingDirectory: staging, workingDirectory: work,
            volumeName: "AVCCyc\(UUID().uuidString.prefix(8))"
        )
        try disk.attachReadOnly()
        var isAttached = true
        defer { if isAttached { disk.detachBestEffort() } }

        let thumbPath = disk.mountPoint.resolvingSymlinksInPath().appendingPathComponent("thumb.jpg").path
        #expect(FileStamp(path: thumbPath).exists)
        #expect(ImageDecoder.decode(path: thumbPath, maximumPixelSize: 480)?.width == 480)

        try disk.detach()
        isAttached = false
        #expect(!FileStamp(path: thumbPath).exists)
        #expect(ImageDecoder.decode(path: thumbPath, maximumPixelSize: 480) == nil)

        try disk.attachReadOnly()
        isAttached = true
        #expect(FileStamp(path: thumbPath).exists)
        #expect(ImageDecoder.decode(path: thumbPath, maximumPixelSize: 480)?.width == 480)

        try disk.detach()
        isAttached = false
    }
}
