@testable import AVCCore
import AVCSynthetic
import Observation
import SQLite3
import Synchronization
import Testing
@testable import AVCApp

@MainActor
@Suite("Notices about data that could not be refreshed", .serialized)
struct StaleCatalogTests {
    private func execute(_ sql: String, on path: String) throws {
        var writer: OpaquePointer?
        defer { sqlite3_close_v2(writer) }
        try #require(sqlite3_open_v2(path, &writer, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK)
        try #require(sqlite3_exec(writer, sql, nil, nil, nil) == SQLITE_OK)
    }

    @Test func aFailedRefreshKeepsTheGridUntilReloadSucceeds() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        #expect(model.notices.isEmpty)
        let items = model.items
        let sql = "UPDATE files SET hidden_at = 1; UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion + 1)"
        try execute(sql, on: model.home.catalogDatabase)
        try await app.waitUntil("the stale notice appears") { !model.notices.isEmpty }
        #expect(model.notices.map { $0.hasPrefix("Showing an earlier version of the library.") } == [true])
        await model.reloadCollection()
        #expect(model.items == items)
        #expect(model.message == nil)
        try await app.snapshot("stale")

        try execute("UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion)", on: model.home.catalogDatabase)
        await model.reload()
        #expect(model.notices.isEmpty)
        try await app.waitUntil("the hidden videos leave the grid") { !model.items.contains { $0.media == .video } }
    }

    @Test(arguments: [("en", "Photos are unavailable."), ("pl", "Zdjęcia są niedostępne.")])
    func unreadablePhotosLeaveTheVideos(language: String, notice: String) async throws {
        let app = try await HostedApp(language: language) { home in
            try execute("UPDATE schema_meta SET version = 1", on: home.photosDatabase)
        }
        defer { app.close() }
        #expect(app.model.notices.map { $0.hasPrefix(notice) } == [true])
        #expect(app.model.items.allSatisfy { $0.media == .video })
        try await app.snapshot("photos-unavailable-\(language)")
    }

    @Test func aFailedPhotoQueryIsNoticedAtOnce() async throws {
        let app = try await HostedApp { home in
            try execute("ALTER TABLE photos RENAME TO renamed_photos", on: home.photosDatabase)
        }
        defer { app.close() }
        let model = app.model
        #expect(model.notices.map { $0.hasPrefix("Photos are unavailable.") } == [true])
        try execute("ALTER TABLE renamed_photos RENAME TO photos", on: model.home.photosDatabase)
        await model.reload()
        try await app.waitUntil("the photos join the grid") { model.items.contains { $0.media == .photo } }
        #expect(model.notices.isEmpty)
    }
}

@MainActor
@Suite("Following the catalog of an open library")
struct FollowedLibraryTests {
    private let scratch: ScratchDirectory
    private let model: LibraryModel
    private let library: CatalogLibrary

    init() async throws {
        scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.url.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.reloadCollection()
        library = try #require(model.library)
        try #require(model.items.count > 20)
    }

    private func changeCatalog() throws {
        try Originals.execute([(model.home.catalogDatabase, "UPDATE files SET size = size + 1")])
    }

    private func failPhotoQuery() throws {
        let clone = try #require(library.photoSource.published.clone)
        library.photoSource.recordQuery("page(_:)", on: clone, failure: CatalogError.sqlite(code: 10, message: "disk I/O error"))
        model.updateNotices(from: library)
        #expect(model.status?.hasPhotos == false)
        #expect(model.notices.map { $0.hasPrefix("Photos are unavailable.") } == [true])
    }

    @Test func tryAgainAndAGoodQueryClearAQueryFailure() async throws {
        try failPhotoQuery()
        await model.reload()
        #expect(model.notices.isEmpty && model.status?.hasPhotos == true)
        try failPhotoQuery()
        await model.reloadCollection()
        #expect(model.notices.isEmpty && model.status?.hasPhotos == true)
    }

    @Test func aCancelledLoopNeitherRefreshesNorReports() async throws {
        let (reported, generation) = (model.status, model.generation)
        try changeCatalog()
        let published = await library.refresh(immediately: true).revision
        #expect(published != reported?.revision)
        try changeCatalog()
        let loop = Task { await model.followChanges() }
        loop.cancel()
        await loop.value
        #expect(library.status.revision == published)
        #expect(model.status == reported && model.generation == generation)
        #expect(await library.refresh(immediately: true).revision != published)
    }

    @Test func aReplacedLibraryNoLongerReports() async throws {
        let loop = Task { await model.followChanges() }
        await Task.yield()
        await model.open()
        let generation = model.generation
        try changeCatalog()
        await library.refresh(immediately: true)
        await loop.value
        #expect(library.status.revision != model.status?.revision)
        #expect(model.generation == generation)
    }

    @Test func anUnchangedStatusIsNotReportedAgain() {
        let isReported = Mutex(false)
        withObservationTracking { _ = model.status } onChange: { isReported.withLock { $0 = true } }
        model.updateNotices(from: library)
        #expect(!isReported.withLock { $0 })
    }

    @Test(arguments: [1, 3])
    func theSelectionSurvivesANewSnapshot(files: Int) async throws {
        model.selection = model.items[2].id
        for item in model.items[5..<(4 + files)] { model.toggleSelection(of: item.id) }
        let (picked, revision, generation) = (model.picked, model.status?.revision, model.generation)
        #expect(picked.ids.count == files)
        try changeCatalog()
        await model.reload()
        await model.reloadCollection()
        #expect(model.status?.revision != revision && model.generation == generation + 1)
        #expect(model.picked == picked)
    }
}
