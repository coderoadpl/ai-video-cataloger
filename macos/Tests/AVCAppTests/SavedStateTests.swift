import AVCCore
import AVCSynthetic
import Foundation
import Testing
@testable import AVCApp

@MainActor
@Suite("Window and view restored after relaunch")
final class SavedStateTests {
    private let scratch: ScratchDirectory
    private let home: CatalogHome
    private let store: SavedStateStore

    init() throws {
        scratch = try ScratchDirectory()
        home = CatalogHome(homeDirectory: scratch.url.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        store = try SavedStateStore(in: scratch)
    }

    private func launch() -> LibraryModel {
        LibraryModel(home: home, text: Localization(language: "en"), store: store)
    }

    @Test func aRelaunchShowsTheSameView() async throws {
        let first = launch()
        await first.open()
        await first.loadOverview()
        let folder = try #require(first.facets?.folders.first)
        first.show(.folder(folder.folderId))
        first.add(.hidden)
        (first.sort, first.media) = (.nameAscending, .video)
        (first.hidesUnavailable, first.isBroadSearch) = (true, true)
        (first.showsInspector, first.showsSidebar) = (false, false)
        first.searchText = "harbour"
        first.windowMoved(to: CGRect(x: 40, y: 50, width: 1100, height: 700))

        let second = launch()
        #expect(second.savedState == first.savedState)
        #expect(second.filters == [.folder(folder.folderId), .hidden] && second.sort == .nameAscending)
        #expect(second.windowFrame == CGRect(x: 40, y: 50, width: 1100, height: 700))
        #expect(second.searchText.isEmpty && second.selection == nil)
        await second.open()
        await second.loadOverview()
        #expect(second.filters == first.filters)
    }

    @Test(arguments: [LibrarySection.people, .map])
    func otherSectionsReturnToo(_ section: LibrarySection) {
        let first = launch()
        first.show(section)
        first.saveState()
        #expect(launch().section == section)
    }

    @Test func aFolderOrPersonThatIsGoneIsForgotten() async throws {
        let facets = try await CatalogLibrary(home: home).facets()
        let kept = LibraryFilter.tag(try #require(facets.tags.first).name)
        var state = SavedState()
        state.filters = [.folder("gone"), .person("gone"), kept]
        store.save(state)
        let model = launch()
        #expect(model.filters.count == 3)
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()
        #expect(model.filters == [kept] && model.message == nil && !model.items.isEmpty)
    }

    @Test(arguments: ["", "not json", "[]", "null", #"{"section":7,"filters":"x","windowFrame":[1]}"#])
    func damagedDataFallsBackToTheDefaults(_ text: String) {
        store.defaults.set(Data(text.utf8), forKey: SavedStateStore.key)
        #expect(store.load() == SavedState())
        store.defaults.set(text, forKey: SavedStateStore.key)
        #expect(store.load() == SavedState())
    }

    @Test func readableFieldsSurviveDamagedOnes() {
        let text = #"{"section":"nowhere","sort":"name_asc","media":"photo","filters":[{"tag":{"_0":"sea"}},{"moon":{}},{"rating":{"_0":9}}]}"#
        store.defaults.set(Data(text.utf8), forKey: SavedStateStore.key)
        var expected = SavedState()
        (expected.sort, expected.media, expected.filters) = (.nameAscending, .photo, [.tag("sea")])
        #expect(store.load() == expected)
    }

    @Test func aModelWithoutAStoreKeepsNothing() {
        let model = LibraryModel(home: home)
        model.show(.map)
        model.saveState()
        #expect(LibraryModel(home: home).section == .collection)
        #expect(UserDefaults.standard.object(forKey: SavedStateStore.key) == nil)
    }

    private static let main = CGRect(x: 0, y: 0, width: 1440, height: 875)
    private static let second = CGRect(x: 1440, y: 0, width: 1920, height: 1055)

    @Test(arguments: [
        (CGRect(x: 100, y: 80, width: 1000, height: 700), CGRect(x: 100, y: 80, width: 1000, height: 700)),
        (CGRect(x: 1500, y: 80, width: 1000, height: 700), CGRect(x: 1500, y: 80, width: 1000, height: 700)),
        (CGRect(x: 9000, y: 9000, width: 1000, height: 675), CGRect(x: 220, y: 100, width: 1000, height: 675)),
        (CGRect(x: -100, y: 400, width: 1000, height: 700), CGRect(x: 0, y: 175, width: 1000, height: 700)),
        (CGRect(x: 10, y: 10, width: 5000, height: 4000), CGRect(x: 1440, y: 0, width: 1920, height: 1055)),
    ])
    func theWindowReturnsToAVisiblePlace(saved: CGRect, expected: CGRect) {
        #expect(WindowFrameKeeper.fitted(saved, screens: [Self.main, Self.second]) == expected)
    }

    @Test func unusableFramesAreIgnored() {
        for frame in [CGRect.zero, .null, CGRect(x: CGFloat.nan, y: 0, width: 900, height: 600), CGRect(x: 0, y: 0, width: -900, height: 600)] {
            #expect(WindowFrameKeeper.fitted(frame, screens: [Self.main]) == nil)
        }
        #expect(WindowFrameKeeper.fitted(Self.main, screens: []) == nil)
    }
}

extension SavedStateStore {
    // A suite named by a path is stored there. A plain name leaves a file in the user's Preferences folder even after its domain is removed.
    init(in directory: ScratchDirectory) throws {
        self.init(defaults: try #require(UserDefaults(suiteName: directory.url.appendingPathComponent("preferences").path)))
    }
}
