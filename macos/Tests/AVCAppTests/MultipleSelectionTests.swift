import AVCCore
import AVCSynthetic
import Foundation
import Testing
@testable import AVCApp

@MainActor
@Suite("Hidden files and selecting several files")
struct MultipleSelectionTests {
    private let scratch: ScratchDirectory
    private let model: LibraryModel
    private let finder = FinderSpy()

    init() async throws {
        scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.url.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        try await Originals.create(for: home, in: scratch.file("originals"), files: 3)
        model = LibraryModel(home: home, text: Localization(language: "en")) { [finder] in finder.shown.append($0) }
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()
        try #require(model.items.count > 20)
    }

    private func id(_ index: Int) -> MediaID { model.items[index].id }

    private func ids(_ range: ClosedRange<Int>) -> Set<MediaID> { Set(model.items[range].map(\.id)) }

    @Test func togglingAddsAndRemovesFiles() {
        model.selection = id(2)
        model.toggleSelection(of: id(5))
        #expect(model.picked.ids == [id(2), id(5)] && model.selection == id(5))
        model.toggleSelection(of: id(5))
        #expect(model.picked.ids == [id(2)] && model.selection == id(2) && !model.picked.isMultiple)
        model.toggleSelection(of: id(2))
        #expect(model.picked.ids.isEmpty && model.selection == nil)
    }

    @Test func rangesGrowAndShrinkFromTheSameFile() {
        model.extendSelection(to: id(4))
        #expect(model.picked.ids == [id(4)])
        model.extendSelection(to: id(8))
        #expect(model.picked.ids == ids(4...8) && model.selection == id(8))
        model.extendSelection(to: id(1))
        #expect(model.picked.ids == ids(1...4) && model.selection == id(1))
        model.moveSelection(by: 2, extending: true)
        #expect(model.picked.ids == ids(3...4))
        model.moveSelection(by: 1)
        #expect(model.picked.ids == [id(4)])
    }

    @Test func selectAllCoversEveryMatchNotOnlyTheLoadedPage() async throws {
        model.media = .photo
        await model.reloadCollection()
        model.selection = id(3)
        await model.selectAll()
        #expect(model.picked.ids.count == model.page?.total && model.selection == id(3))
        #expect(model.picked.ids.allSatisfy { $0.media == .photo })

        await model.loadTotals()
        #expect(model.totals?.files == model.page?.total && model.totals?.filesWithDuration == 0)
        #expect(model.pressEscape() && model.picked.ids.isEmpty)
        await model.loadTotals()
        #expect(model.totals == nil)
    }

    @Test func escapeClearsSeveralFilesBeforeTheSearch() async {
        model.searchText = "a"
        model.selection = id(0)
        model.toggleSelection(of: id(1))
        #expect(model.pressEscape() && model.picked.ids.isEmpty && model.searchText == "a")
        #expect(model.pressEscape() && model.searchText.isEmpty)
    }

    @Test func aNarrowerViewKeepsOnlyTheFilesItLists() async throws {
        await model.selectAll()
        let everything = model.picked.ids
        model.media = .video
        await model.reloadCollection()
        #expect(model.picked.ids == everything.filter { $0.media == .video })
        #expect(model.selection.map(model.picked.ids.contains) == true)
    }

    @Test func hiddenFilesAreAFilterWithACountAndAReset() async throws {
        let visible = Set(model.items.map(\.id))
        let count = try #require(model.hiddenCount)
        #expect(count > 0 && !model.showsHidden && model.query.filters.hidden == .exclude)
        model.showsHidden = true
        await model.reloadCollection()
        #expect(model.filters == [.hidden] && model.isNarrowed && model.title == "Hidden Files")
        #expect(model.page?.total == count && model.filterCounts[.hidden] == count)
        #expect(visible.isDisjoint(with: model.items.map(\.id)))
        model.reset()
        await model.reloadCollection()
        #expect(!model.showsHidden && Set(model.items.map(\.id)) == visible)
        model.sidebarSelection = [.filter(.hidden)]
        #expect(model.showsHidden)
        model.showsHidden = false
        #expect(model.filters.isEmpty)
    }

    @Test func finderShowsTheFilesThatExistAndTheRestIsCounted() async throws {
        let present = model.items.filter { FileManager.default.fileExists(atPath: $0.artwork.originalPath) && !$0.isMissing }
        let absent = model.items.filter { !FileManager.default.fileExists(atPath: $0.artwork.originalPath) }.prefix(2)
        try #require(present.count > 1 && absent.count == 2)
        model.selection = present[0].id
        for item in present.dropFirst() + absent { model.toggleSelection(of: item.id) }
        await model.revealSelection()
        #expect(finder.shown.map { Set($0.map(\.path)) } == [Set(present.map(\.artwork.originalPath))])
        #expect(model.revealed?.missing == 2 && model.revealed?.offline == 0)
        model.toggleSelection(of: absent[absent.startIndex].id)
        #expect(model.revealed == nil)
    }

    @Test func manyFoldersNeedAConfirmation() async throws {
        let mounts = MountTable(mounts: [.init(path: "/mnt/share", isLocal: false)])
        let plan = RevealPlan(
            files: (0..<11).map { OriginalFile(path: "/mnt/share/\($0)/a.jpg", isMissing: false) },
            artwork: ArtworkResolver(home: model.home, mounts: { mounts })
        )
        model.offer(plan)
        #expect(finder.shown.isEmpty && model.pendingReveal == plan)
        model.reveal(plan)
        #expect(finder.shown.first?.count == 11)
    }
}
