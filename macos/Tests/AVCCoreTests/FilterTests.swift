@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing

@Suite("Filters select exactly the matching rows of the whole collection")
struct FilterTests {
    private static func everything(_ library: CatalogLibrary, _ query: CollectionQuery) async throws -> [CollectionItem] {
        var (items, cursor): ([CollectionItem], CollectionCursor?) = ([], nil)
        repeat {
            let page = try await library.page(query, after: cursor)
            items += page.items
            cursor = page.nextCursor
        } while cursor != nil
        return items
    }

    @Test(arguments: [CollectionSort.capturedDescending, .capturedAscending, .nameAscending])
    func filteredPagesKeepTheOrderAboveAndBelowTheSortLimit(_ sort: CollectionSort) async throws {
        var profile = SyntheticProfile.small
        (profile.videos, profile.photos, profile.folders, profile.transcriptWords) = (120, 2 * SourcePager.sortedInMemoryLimit, 1, 5)
        let library = try await SyntheticHome(profile: profile).library()
        var query = CollectionQuery()
        (query.sort, query.limit) = (sort, 700)
        let all = try await Self.everything(library, query)
        #expect(all.count > SourcePager.sortedInMemoryLimit)

        let folder = try #require(try await library.facets().folders.first)
        query.filters.folderID = folder.folderId
        #expect(folder.count == all.count)
        #expect(try await Self.everything(library, query).map(\.id) == all.map(\.id))

        query.filters.tags = ["street"]
        let tagged = all.filter { $0.tags.contains("street") }
        #expect((1..<SourcePager.sortedInMemoryLimit).contains(tagged.count))
        #expect(try await Self.everything(library, query).map(\.id) == tagged.map(\.id))
    }

    @Test func ratingsCountAndSelectPhotosOnly() async throws {
        let library = try await SyntheticHome().library()
        let ratings = try await library.facets().ratings
        #expect(ratings.map(\.minimum) == [5, 4, 3, 2, 1])
        for rating in ratings {
            var query = CollectionQuery()
            query.filters.minimumRating = rating.minimum
            let items = try await Self.everything(library, query)
            #expect(items.count == rating.count)
            #expect(try await library.count(query) == rating.count)
            for item in items {
                let stars = try #require(try await library.detail(item.id)?.camera?.rating)
                #expect((rating.minimum...5).contains(stars))
            }
            query.media = .video
            #expect(try await library.count(query) == 0)
        }
    }

    @Test func combinedFiltersIntersect() async throws {
        let library = try await SyntheticHome().library()
        let all = try await Self.everything(library, CollectionQuery())
        let rating = try #require(try await library.facets().ratings.last)
        let folder = try #require(try await library.facets().folders.first)
        func matches(_ change: (inout CollectionFilters) -> Void) async throws -> Set<MediaID> {
            var query = CollectionQuery()
            change(&query.filters)
            return Set(try await Self.everything(library, query).map(\.id))
        }
        let inFolder = try await matches { $0.folderID = folder.folderId }
        let rated = try await matches { $0.minimumRating = rating.minimum }
        let tagged = Set(all.filter { $0.tags.contains("street") }.map(\.id))
        #expect(try await matches { ($0.folderID, $0.minimumRating) = (folder.folderId, rating.minimum) } == inFolder.intersection(rated))
        #expect(try await matches { ($0.tags, $0.minimumRating) = (["street"], rating.minimum) } == tagged.intersection(rated))
        #expect(try await matches { ($0.folderID, $0.tags) = (folder.folderId, ["street"]) } == inFolder.intersection(tagged))
    }

    @Test func facetsFollowACommittedChange() async throws {
        let fixture = try SyntheticHome()
        let library = try await fixture.library()
        let before = try await library.facets()
        #expect(try await library.facets() == before)
        try CatalogWriter(path: fixture.home.photosDatabase).execute("UPDATE photos SET hidden_at = 'x'")
        await library.refresh(immediately: true)
        let videosOnly = try await library.facets()
        #expect(videosOnly.counts.hidden > before.counts.hidden)
        #expect(videosOnly.folders.allSatisfy { $0.media == .video })
        try CatalogWriter(path: fixture.home.catalogDatabase).execute("UPDATE files SET hidden_at = 'x'")
        await library.refresh(immediately: true)
        #expect(try await library.facets().counts.total == 0)
        #expect(try await library.facets().folders.allSatisfy { $0.count == 0 })
    }

    @Test func droppingCachedResultsKeepsTheAnswers() async throws {
        let library = try await SyntheticHome().library()
        let (facets, page) = (try await library.facets(), try await library.page(CollectionQuery()))
        await library.dropCachedResults()
        #expect(try await library.facets() == facets)
        #expect(try await library.page(CollectionQuery()).total == page.total)
    }
}
