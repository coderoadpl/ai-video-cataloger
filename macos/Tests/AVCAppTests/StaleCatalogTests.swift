import AVCCore
import AVCSynthetic
import SQLite3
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
        let sql = "UPDATE files SET hidden_at = 1; UPDATE schema_meta SET version = 20"
        try execute(sql, on: model.home.catalogDatabase)
        try await app.waitUntil("the stale notice appears") { !model.notices.isEmpty }
        #expect(model.notices.map { $0.hasPrefix("Showing an earlier version of the library.") } == [true])
        await model.reloadCollection()
        #expect(model.items == items)
        #expect(model.message == nil)
        try await app.snapshot("stale")

        try execute("UPDATE schema_meta SET version = 19", on: model.home.catalogDatabase)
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
}
