@testable import AVCApp
@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing

@MainActor
@Suite("Collection model at large library scale")
struct CollectionLargeLibraryTests {
    private static func makeLargeHome() throws -> (scratch: ScratchDirectory, home: CatalogHome) {
        let scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.url.path)
        var profile = SyntheticProfile.small
        profile.videos = 500
        profile.photos = 700
        profile.folders = 100
        profile.people = 24
        profile.faceObservations = 800
        profile.transcriptWords = 6
        profile.descriptionWords = 6
        profile.minutesBetweenFiles = 17
        try SyntheticCatalog.create(in: home, profile: profile)
        return (scratch, home)
    }

    @Test func largeCollectionOpensScrollsThroughAllPagesAndPreservesDepthOnRefresh() async throws {
        let (scratch, home) = try Self.makeLargeHome()
        defer { withExtendedLifetime(scratch) {} }

        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()

        let expectedTotal = try #require(model.page?.total)
        #expect(expectedTotal > 1_000)
        #expect(model.items.count == 200)
        #expect(!model.folders.isEmpty)
        let facetsSum = (model.facets?.folders ?? []).reduce(0) { $0 + $1.count }
        #expect(model.folders.reduce(0) { $0 + $1.totalCount } == facetsSum)

        await model.loadMoreIfNeeded(at: 0)
        await model.loadMoreIfNeeded(at: 99)
        #expect(model.items.count == 200)

        var scrollSteps = 0
        while model.page?.nextCursor != nil {
            let previous = model.items.count
            await model.loadMoreIfNeeded(at: previous - 1)
            try #require(model.items.count > previous && model.items.count <= expectedTotal)
            scrollSteps += 1
            try #require(scrollSteps < 20)
        }
        try #require(model.items.count == expectedTotal)
        #expect(Set(model.items.map(\.id)).count == expectedTotal)

        let deepSelection = model.items[expectedTotal - 5].id
        model.selection = deepSelection
        await model.reloadCollection()
        #expect(model.items.count == expectedTotal)
        #expect(model.selection == deepSelection)

        model.media = .photo
        await model.reloadCollection()
        #expect(model.items.count == 200)
        #expect(model.items.allSatisfy { $0.media == .photo })
    }

    @Test func selectAllAndTotalsWorkAcrossUnloadedPagesAndNarrowingFilters() async throws {
        let (scratch, home) = try Self.makeLargeHome()
        defer { withExtendedLifetime(scratch) {} }

        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()

        let total = try #require(model.page?.total)
        #expect(model.items.count == 200 && total > 1_000)

        await model.selectAll()
        #expect(model.picked.ids.count == total)
        await model.loadTotals()
        #expect(model.totals?.files == total)
        #expect((model.totals?.bytes ?? 0) > 0)

        model.add(.tag("beach"))
        await model.reloadCollection()
        let beachTotal = try #require(model.page?.total)
        #expect(beachTotal > 0 && beachTotal < total)
        #expect(model.picked.ids.count == beachTotal)
        #expect(model.filterCounts[.tag("beach")] == beachTotal)

        model.reset()
        await model.reloadCollection()
        model.selection = model.items[5].id
        model.extendSelection(to: model.items[40].id)
        #expect(model.picked.ids.count == 36)
    }

    @Test func concurrentLoadMoreCallsLoadExactlyOneNextPage() async throws {
        let (scratch, home) = try Self.makeLargeHome()
        defer { withExtendedLifetime(scratch) {} }

        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.reloadCollection()
        #expect(model.items.count == 200)

        let triggerIndex = model.items.count - 1
        async let a: Void = model.loadMoreIfNeeded(at: triggerIndex)
        async let b: Void = model.loadMoreIfNeeded(at: triggerIndex)
        async let c: Void = model.loadMoreIfNeeded(at: triggerIndex)
        async let d: Void = model.loadMoreIfNeeded(at: triggerIndex)
        _ = await (a, b, c, d)

        #expect(model.items.count == 400)
        #expect(Set(model.items.map(\.id)).count == 400)
    }
}
