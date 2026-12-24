import Foundation

public enum MediaKind: String, Sendable, Codable, Hashable, CaseIterable {
    case video
    case photo
}

public struct MediaID: Sendable, Hashable {
    public let media: MediaKind
    public let fingerprint: String

    public init(media: MediaKind, fingerprint: String) {
        self.media = media
        self.fingerprint = fingerprint
    }
}

public struct Coordinate: Sendable, Hashable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct Place: Sendable, Hashable {
    public let name: String
    public let region: String?
    public let country: String?
    public let countryCode: String?

    public var label: String {
        [name, region, country].compactMap(\.self).joined(separator: ", ")
    }
}

public struct FolderReference: Sendable, Hashable {
    public let folderID: String
    public let path: String
    public let displayName: String

    public init(folderID: String, path: String, displayName: String) {
        self.folderID = folderID
        self.path = path
        self.displayName = displayName
    }
}

public struct CollectionItem: Sendable, Hashable, Identifiable {
    public let id: MediaID
    public let fileName: String
    public let finalName: String?
    public let description: String?
    public let snippet: String
    public let tags: [String]
    public let variantCount: Int
    public let capturedAt: String?
    public let isMissing: Bool
    public let artwork: ArtworkReference

    public var media: MediaKind { id.media }
    public var fingerprint: String { id.fingerprint }
    public var displayName: String { finalName ?? fileName }
}

public enum ArtworkReference: Sendable, Hashable {
    case photo(fingerprint: String, originalPath: String, hasThumbnail: Bool, hasProxy: Bool)
    case video(folder: FolderReference, fileName: String, finalName: String?)

    public var originalPath: String {
        switch self {
        case .photo(_, let originalPath, _, _): originalPath
        case .video(let folder, let fileName, _): folder.path + "/" + fileName
        }
    }
}

public struct MediaVariant: Sendable, Hashable, Identifiable {
    public static let legacyConfigID = "legacy"

    public let configID: String
    public let label: String
    public let finalName: String?
    public let description: String
    public let transcript: String?
    public let scene: String?
    public let quality: String?
    public let language: String?
    public let analyzer: String?
    public let model: String?
    public let createdAt: String
    public let tags: [String]
    public let isSelected: Bool

    public var id: String { configID }
}

public struct CameraMetadata: Sendable, Hashable {
    public let make: String?
    public let model: String?
    public let lens: String?
    public let iso: Int?
    public let fNumber: Double?
    public let exposureTime: Double?
    public let rating: Int?
}

public struct FilePerson: Sendable, Hashable, Identifiable {
    public let personID: String
    public let displayName: String?
    public let fallbackIndex: Int

    public var id: String { personID }
}

public struct MediaDetail: Sendable, Hashable, Identifiable {
    public let id: MediaID
    public let fileName: String
    public let paths: [String]
    public let size: Int
    public let width: Int?
    public let height: Int?
    public let durationSeconds: Double?
    public let capturedAt: String?
    public let coordinate: Coordinate?
    public let place: Place?
    public let camera: CameraMetadata?
    public let isMissing: Bool
    public let isHidden: Bool
    public let analysisError: String?
    public let variants: [MediaVariant]
    public var people: [FilePerson]
    public let artwork: ArtworkReference

    public var selectedVariant: MediaVariant? { variants.first(where: \.isSelected) ?? variants.first }
}

public struct FileTotals: Sendable, Hashable {
    public var files = 0
    public var bytes = 0
    public var durationSeconds = 0.0
    public var filesWithDuration = 0

    public init(files: Int = 0, bytes: Int = 0, durationSeconds: Double = 0, filesWithDuration: Int = 0) {
        self.files = files
        self.bytes = bytes
        self.durationSeconds = durationSeconds
        self.filesWithDuration = filesWithDuration
    }

    static func + (left: FileTotals, right: FileTotals) -> FileTotals {
        FileTotals(
            files: left.files + right.files,
            bytes: left.bytes + right.bytes,
            durationSeconds: left.durationSeconds + right.durationSeconds,
            filesWithDuration: left.filesWithDuration + right.filesWithDuration
        )
    }
}

public struct PersonSummary: Sendable, Hashable, Identifiable {
    public let personID: String
    public let displayName: String?
    public let fallbackIndex: Int
    public let videoCount: Int
    public let photoCount: Int
    public let faceCount: Int
    public internal(set) var coverCropPath: String?

    public var id: String { personID }
    public var fileCount: Int { videoCount + photoCount }
}

public struct TagFacet: Sendable, Hashable, Codable {
    public let name: String
    public let count: Int
}

public struct PersonFacet: Sendable, Hashable, Codable {
    public let personId: String
    public let displayName: String?
    public let count: Int
    public let fallbackIndex: Int
}

public struct PlaceFacet: Sendable, Hashable, Codable {
    public let name: String
    public let country: String?
    public let countryCode: String?
    public let count: Int
}

public struct YearFacet: Sendable, Hashable, Codable {
    public let year: String
    public let count: Int
}

public struct FolderFacet: Sendable, Hashable, Codable {
    public enum Media: String, Sendable, Codable {
        case video, photo, both
    }

    public let folderId: String
    public let displayName: String
    public let currentPath: String
    public internal(set) var count: Int
    public internal(set) var media: Media

    public init(folderId: String, displayName: String, currentPath: String, count: Int, media: Media) {
        self.folderId = folderId
        self.displayName = displayName
        self.currentPath = currentPath
        self.count = count
        self.media = media
    }
}

public struct RatingFacet: Sendable, Hashable, Codable {
    public let minimum: Int
    public let count: Int
}

public struct LibraryCounts: Sendable, Hashable, Codable {
    public let total: Int
    public let withGps: Int
    public let withoutCaptureDate: Int
    public let missing: Int
    public internal(set) var hidden: Int
}

public struct LibraryFacets: Sendable, Hashable, Codable {
    public let tags: [TagFacet]
    public internal(set) var people: [PersonFacet]
    public let places: [PlaceFacet]
    public let years: [YearFacet]
    public internal(set) var folders: [FolderFacet]
    public internal(set) var ratings: [RatingFacet] = []
    public internal(set) var counts: LibraryCounts

    private enum CodingKeys: CodingKey {
        case tags, people, places, years, folders, counts
    }
}
