import Foundation

public enum ArtworkSize: Sendable, Hashable {
    case grid
    case preview
    case original
}

public enum OriginalAvailability: Sendable, Hashable {
    case available(path: String)
    case volumeOffline
    case missing
}

public struct ArtworkResolver: Sendable {
    private let home: CatalogHome
    private let mounts: @Sendable () -> MountTable
    private let fileExists: @Sendable (String) -> Bool

    public init(
        home: CatalogHome,
        mounts: @escaping @Sendable () -> MountTable = MountTable.current,
        fileExists: @escaping @Sendable (String) -> Bool = { access($0, R_OK) == 0 }
    ) {
        self.home = home
        self.mounts = mounts
        self.fileExists = fileExists
    }

    // Candidates next to the original are returned unprobed: the decoder opens them in order,
    // so a slow network folder costs one background open instead of a stat per grid cell.
    public func candidates(for artwork: ArtworkReference, size: ArtworkSize) -> [String] {
        if size == .original {
            let original = if case .photo = artwork { originalPath(for: artwork) } else { String?.none }
            return [original].compactMap(\.self) + candidates(for: artwork, size: .preview)
        }
        let local = localCandidates(for: artwork, size: size).filter(fileExists)
        if !local.isEmpty { return local }
        guard case .video(let folder, let fileName, let finalName) = artwork,
              mounts().state(ofPath: folder.path) != .offline
        else { return [] }
        return Self.thumbnails(in: folder.path + "/" + CatalogHome.directoryName, fileName, finalName, size)
    }

    public func original(of artwork: ArtworkReference) -> OriginalAvailability {
        availability(ofPath: artwork.originalPath)
    }

    public func originalPath(for artwork: ArtworkReference) -> String? {
        readablePath(artwork.originalPath)
    }

    public func cropPath(_ path: String) -> String? {
        readablePath(path)
    }

    private func readablePath(_ path: String) -> String? {
        if case .available(let path) = availability(ofPath: path) { path } else { nil }
    }

    private func availability(ofPath path: String) -> OriginalAvailability {
        switch mounts().state(ofPath: path) {
        case .local: fileExists(path) ? .available(path: path) : .missing
        case .remote: .available(path: path)
        case .offline: .volumeOffline
        }
    }

    private func localCandidates(for artwork: ArtworkReference, size: ArtworkSize) -> [String] {
        switch artwork {
        case .photo(let fingerprint, _, let hasThumbnail, let hasProxy):
            let grid = home.photoThumbnails + "/\(fingerprint).grid.jpg"
            let thumbnail = hasThumbnail ? [home.photoThumbnails + "/\(fingerprint).jpg"] : []
            let proxy = hasProxy ? [home.photoProxies + "/\(fingerprint).jpg"] : []
            return size == .grid ? [grid] + thumbnail + proxy : proxy + [grid] + thumbnail
        case .video(let folder, let fileName, let finalName):
            return FolderIdentity.mirrorIDs(for: folder).flatMap { mirror in
                Self.thumbnails(in: home.readOnlyFolderMirrors + "/" + mirror, fileName, finalName, size)
            }
        }
    }

    private static func thumbnails(
        in directory: String, _ fileName: String, _ finalName: String?, _ size: ArtworkSize
    ) -> [String] {
        let stems = [fileName, finalName].compactMap(\.self).map { ($0 as NSString).deletingPathExtension }.uniqued()
        let suffixes = size == .grid ? [".grid.jpg", ".jpg"] : [".jpg", ".grid.jpg"]
        return stems.flatMap { stem in suffixes.map { directory + "/thumbnails/" + stem + $0 } }
    }
}
