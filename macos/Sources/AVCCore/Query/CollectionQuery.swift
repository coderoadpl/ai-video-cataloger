import Foundation

public enum CollectionSort: String, Sendable, Codable, CaseIterable {
    case relevance
    case capturedDescending = "captured_desc"
    case capturedAscending = "captured_asc"
    case nameAscending = "name_asc"
}

public enum MediaScope: String, Sendable, Codable, CaseIterable {
    case all, video, photo

    var includesVideos: Bool { self != .photo }
    var includesPhotos: Bool { self != .video }
}

public enum HiddenScope: String, Sendable, Codable {
    case exclude, only, include
}

public struct CollectionFilters: Sendable, Hashable {
    public var tags: [String] = []
    public var people: [String] = []
    public var place: String?
    public var capturedFrom: String?
    public var capturedTo: String?
    public var hasGps: Bool?
    public var folderID: String?
    public var hideUnavailable = false
    public var hidden = HiddenScope.exclude
    public var minimumRating: Int?

    public init() {}

    // The Electron collection drops photos whenever a place or GPS filter is active.
    var supportsPhotos: Bool { place == nil && hasGps == nil }
    var supportsVideos: Bool { minimumRating == nil }
}

public struct CollectionQuery: Sendable, Hashable {
    public var text: String?
    public var broad = false
    public var filters = CollectionFilters()
    public var sort: CollectionSort?
    public var media = MediaScope.all
    public var limit = 100

    public init() {}

    public var resolvedSort: CollectionSort { sort ?? (text == nil ? .capturedDescending : .relevance) }
}

public struct RowAnchor: Sendable, Hashable {
    let capturedAt: String?
    let fileName: String
    let displayName: String
    let fingerprint: String

    init(_ item: CollectionItem) {
        capturedAt = item.capturedAt
        fileName = item.fileName
        displayName = item.displayName
        fingerprint = item.fingerprint
    }
}

struct SourcePosition: Sendable, Hashable {
    var offset = 0
    var anchor: RowAnchor?
}

public struct CollectionCursor: Sendable, Hashable {
    var video = SourcePosition()
    var photo = SourcePosition()
}

public struct CollectionPage: Sendable, Hashable {
    public let items: [CollectionItem]
    public let videoTotal: Int
    public let photoTotal: Int
    public let videoMatches: Int
    public let photoMatches: Int
    public let nextCursor: CollectionCursor?

    public var total: Int { videoTotal + photoTotal }
}

struct SourcePage: Sendable {
    var total = 0
    var items: [CollectionItem] = []
}

struct SourceRequest: Sendable {
    let search: ParsedSearch?
    let broad: Bool
    var filters: CollectionFilters
    let excludedFolderIDs: [String]
    var photoFingerprints: [String]?
    let sort: CollectionSort
    var limit: Int
    var position = SourcePosition()

    func at(_ position: SourcePosition) -> SourceRequest {
        var request = self
        request.position = position
        return request
    }

    func countingOnly() -> SourceRequest {
        var request = at(SourcePosition())
        request.limit = 0
        return request
    }
}
