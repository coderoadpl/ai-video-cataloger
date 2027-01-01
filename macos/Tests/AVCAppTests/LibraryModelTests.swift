import AVCCore
import AVCSynthetic
import Foundation
import Testing
@testable import AVCApp

@MainActor
@Suite("Filters and keys")
struct LibraryModelTests {
    private let scratch: ScratchDirectory
    private let model: LibraryModel

    init() async throws {
        scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.url.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()
        try #require(!model.items.isEmpty)
    }

    @Test func filtersCombineAndReplaceWithinTheirKind() {
        model.show(.folder("a"))
        model.add(.tag("x"))
        model.add(.tag("y"))
        model.add(.person("p"))
        model.add(.person("p"))
        #expect(model.filters == [.folder("a"), .tag("x"), .tag("y"), .person("p")])
        model.add(.folder("b"))
        #expect(model.filters == [.tag("x"), .tag("y"), .person("p"), .folder("b")])
        #expect(model.query.filters.folderID == "b")
        #expect(model.query.filters.tags == ["x", "y"])
        #expect(model.query.filters.people == ["p"])
        model.remove(.tag("x"))
        #expect(model.query.filters.tags == ["y"])
        model.show(.year("2020"))
        #expect(model.filters == [.year("2020")])
        #expect(model.query.filters.folderID == nil)
    }

    @Test func theSidebarFollowsAndDrivesTheFilters() {
        #expect(model.sidebarSelection == [.section(.collection)])
        model.sidebarSelection = [.filter(.tag("x"))]
        #expect(model.filters == [.tag("x")])
        model.sidebarSelection = [.filter(.tag("x")), .filter(.year("2020"))]
        #expect(model.filters == [.tag("x"), .year("2020")])
        model.sidebarSelection = [.filter(.tag("x")), .filter(.year("2020")), .filter(.year("2021"))]
        #expect(model.sidebarSelection == [.filter(.tag("x")), .filter(.year("2021"))])
        model.sidebarSelection = [.filter(.year("2021"))]
        #expect(model.filters == [.year("2021")])
        model.sidebarSelection = [.section(.map)]
        #expect(model.section == .map && model.filters.isEmpty)
        model.add(.place("Harbour"))
        #expect(model.section == .collection)
        model.sidebarSelection = []
        #expect(model.sidebarSelection == [.section(.collection)])
    }

    @Test func resetReturnsToTheWholeLibrary() async {
        let everything = model.page
        #expect(!model.isNarrowed)
        model.show(.rating(3))
        (model.searchText, model.media, model.hidesUnavailable) = ("harbour", .photo, true)
        #expect(model.isNarrowed)
        await model.reloadCollection()
        #expect(model.page != everything)
        model.reset()
        #expect(!model.isNarrowed)
        await model.reloadCollection()
        #expect(model.page == everything)
    }

    @Test func chipsCountTheirOwnMatches() async throws {
        let folder = try #require(model.facets?.folders.first { $0.count > 0 })
        let rating = try #require(model.facets?.ratings.last)
        model.show(.folder(folder.folderId))
        model.add(.rating(rating.minimum))
        await model.reloadCollection()
        #expect(model.filterCounts[.folder(folder.folderId)] == folder.count)
        #expect(model.filterCounts[.rating(rating.minimum)] == rating.count)
        #expect((model.page?.total ?? .max) <= min(folder.count, rating.count))
        #expect(model.page?.videoMatches == 0)
        model.setMinimumRating(nil)
        #expect(model.filters == [.folder(folder.folderId)])
    }

    @Test func escapeUnwindsPreviewThenSearchThenSelection() {
        model.selection = model.items.first?.id
        model.searchText = "harbour"
        model.isPreviewing = true
        #expect(model.pressEscape() && !model.isPreviewing && !model.searchText.isEmpty)
        #expect(model.pressEscape() && model.searchText.isEmpty && model.selection != nil)
        #expect(model.pressEscape() && model.selection == nil)
        #expect(!model.pressEscape())
    }

    @Test func spaceAndReturnNeedASelection() {
        #expect(!model.pressSpace() && !model.pressReturn() && !model.isPreviewing)
        model.moveSelection(by: 1)
        #expect(model.selectedIndex == 0)
        #expect(model.pressReturn() && model.isPreviewing)
        #expect(model.pressReturn() && !model.isPreviewing)
        #expect(model.pressSpace() && model.isPreviewing)
        #expect(model.pressSpace() && !model.isPreviewing)
    }

    @Test func theSelectionStaysInsideTheList() {
        model.moveSelection(by: 1)
        model.moveSelection(by: -5)
        #expect(model.selectedIndex == 0)
        model.moveSelection(by: model.items.count * 2)
        #expect(model.selectedIndex == model.items.count - 1)
    }

    @Test func aFilterThatHidesTheSelectionClosesThePreview() async throws {
        model.selection = try #require(model.items.first { $0.media == .video }).id
        model.isPreviewing = true
        model.media = .photo
        await model.reloadCollection()
        #expect(model.selection == nil && !model.isPreviewing)
    }

    @Test func mountChangesRefreshCollectionKeyOnlyWhenHidingUnavailable() {
        model.hidesUnavailable = false
        let beforeShowingAll = RootView.collectionKey(for: model)
        model.volumesChanged()
        #expect(RootView.collectionKey(for: model) == beforeShowingAll)

        model.hidesUnavailable = true
        let beforeHiding = RootView.collectionKey(for: model)
        model.volumesChanged()
        #expect(RootView.collectionKey(for: model) != beforeHiding)
    }
}
