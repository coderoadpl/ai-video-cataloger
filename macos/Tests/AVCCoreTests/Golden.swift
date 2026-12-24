import AVCCore
import Foundation
import Testing

struct Golden: Decodable {
    struct Collection: Decodable, CustomTestStringConvertible {
        let name: String
        let input: Input
        let pages: [Page]
        var testDescription: String { name }
    }

    struct Input: Decodable {
        let query: String?
        let broad: Bool
        let filters: Filters
        let sort: CollectionSort?
        let media: MediaScope
        let limit: Int

        var collectionQuery: CollectionQuery {
            var result = CollectionQuery()
            result.text = query
            result.broad = broad
            result.sort = sort
            result.media = media
            result.limit = limit
            result.filters.tags = filters.tags
            result.filters.people = filters.people
            result.filters.place = filters.place
            result.filters.capturedFrom = filters.from
            result.filters.capturedTo = filters.to
            result.filters.hasGps = filters.hasGps
            result.filters.folderID = filters.folderId
            result.filters.hideUnavailable = filters.hideUnavailable
            result.filters.hidden = filters.hidden
            return result
        }
    }

    struct Filters: Decodable {
        let tags: [String]
        let people: [String]
        let place: String?
        let from: String?
        let to: String?
        let hasGps: Bool?
        let folderId: String?
        let hideUnavailable: Bool
        let hidden: HiddenScope
    }

    struct Page: Decodable, Equatable {
        struct MediaTotals: Decodable, Equatable {
            let all: Int
            let video: Int
            let photo: Int
        }

        let total: Int
        let videoTotal: Int
        let photoTotal: Int
        let mediaTotals: MediaTotals
        let hasMore: Bool
        let items: [Item]

        init(_ page: CollectionPage) {
            total = page.total
            videoTotal = page.videoTotal
            photoTotal = page.photoTotal
            mediaTotals = MediaTotals(
                all: page.videoMatches + page.photoMatches, video: page.videoMatches, photo: page.photoMatches
            )
            hasMore = page.nextCursor != nil
            items = page.items.map(Item.init)
        }
    }

    struct Item: Decodable, Equatable {
        let media: MediaKind
        let fingerprint: String
        let fileName: String
        let finalName: String?
        let capturedAt: String?
        let description: String?
        let snippet: String
        let tags: [String]
        let variantCount: Int
        let missing: Bool

        init(_ item: CollectionItem) {
            media = item.media
            fingerprint = item.fingerprint
            fileName = item.fileName
            finalName = item.finalName
            capturedAt = item.capturedAt
            description = item.description
            snippet = item.snippet
            tags = item.tags
            variantCount = item.variantCount
            missing = item.isMissing
        }
    }

    struct Locations: Decodable {
        struct Point: Decodable, Hashable {
            let media: MediaKind
            let fingerprint: String
            let lat: Double
            let lon: Double
        }

        let totalFiles: Int
        let locatedFiles: Int
        let totalPhotos: Int
        let locatedPhotos: Int
        let points: [Point]
    }

    struct Person: Decodable, Equatable {
        let personId: String
        let displayName: String?
        let fallbackIndex: Int
        let videoCount: Int
        let photoCount: Int
        let faceCount: Int
        let coverCropPath: String?

        init(_ person: PersonSummary, catalog: String) {
            personId = person.personID
            displayName = person.displayName
            fallbackIndex = person.fallbackIndex
            videoCount = person.videoCount
            photoCount = person.photoCount
            faceCount = person.faceCount
            coverCropPath = person.coverCropPath?.replacingOccurrences(of: catalog, with: "<catalog>")
        }
    }

    let people: [Person]
    let collections: [Collection]
    let facets: LibraryFacets
    let locations: Locations

    static let shared: Golden = {
        do {
            let url = Bundle.module.url(forResource: "golden", withExtension: "json", subdirectory: "Fixtures")
            return try JSONDecoder().decode(Golden.self, from: Data(contentsOf: url!))
        } catch {
            fatalError("golden.json: \(error)")
        }
    }()
}
