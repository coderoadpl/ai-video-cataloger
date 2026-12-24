import AVCCore
import SQLite3
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct LibraryWindowTests {
    @Test func browsingSearchingAndPreviewing() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model

        try app.press(124, "\u{F703}")
        #expect(model.selectedIndex == 0)
        try app.press(124, "\u{F703}")
        #expect(model.selectedIndex == 1)
        try app.press(125, "\u{F701}")
        #expect((model.selectedIndex ?? 0) > 2)
        try await app.waitUntil("the inspector shows the selection") { model.detail?.id == model.selection }
        try await app.snapshot("library")
        try await app.snapshot("sidebar", of: SidebarView(model: model).listStyle(.inset), width: 260)
        try await app.snapshot("inspector", of: InspectorView(model: model), width: 340)

        try app.press(49, " ")
        #expect(model.isPreviewing)
        try await app.snapshot("preview")
        try app.press(53, "\u{1B}")
        #expect(!model.isPreviewing)

        let everything = try #require(model.page?.total)
        model.searchText = "harbour"
        try await app.waitUntil("search narrows the grid") { model.page.map { $0.total < everything } ?? false }
        try await app.snapshot("search")
        model.searchText = "zzzznothing"
        try await app.waitUntil("search finds nothing") { model.page?.total == 0 }
        try await app.snapshot("empty")
    }

    @Test func sidebarDestinations() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model

        model.show(.people)
        try await app.waitUntil("people load") { !model.people.isEmpty }
        try await app.snapshot("people")
        model.show(.map)
        try await app.waitUntil("map totals load") { model.mapTotals != nil }
        try await app.snapshot("map")

        let facets = try #require(model.facets)
        let folder = try #require(facets.folders.first)
        let tag = try #require(facets.tags.first)
        let year = try #require(facets.years.first)
        let place = try #require(facets.places.first)
        let person = try #require(model.people.first)
        for (item, expected) in [
            (LibraryFilter.folder(folder.folderId), folder.count),
            (.place(place.name), place.count),
        ] {
            model.show(item)
            try await app.waitUntil("\(item) shows \(expected) files") { model.page?.total == expected }
        }
        for (item, videos) in [(LibraryFilter.year(year.year), year.count), (.tag(tag.name), tag.count)] {
            let previous = model.page
            model.show(item)
            try await app.waitUntil("\(item) includes its \(videos) videos") {
                model.page != previous && (model.page?.videoMatches ?? 0) >= videos
            }
        }
        model.show(.person(person.personID))
        try await app.waitUntil("a person filter loads") { model.page.map { $0.total > 0 } ?? false && model.title == model.text.label(for: person) }
    }

    @Test func changesMadeByAnotherProcessAppear() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        let total = try #require(model.page?.total)
        let hidden = try #require(model.items.first { $0.media == .video })

        var writer: OpaquePointer?
        defer { sqlite3_close_v2(writer) }
        try #require(sqlite3_open_v2(model.home.catalogDatabase, &writer, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK)
        let sql = "UPDATE files SET hidden_at = 1 WHERE fingerprint = '\(hidden.id.fingerprint)'"
        try #require(sqlite3_exec(writer, sql, nil, nil, nil) == SQLITE_OK)

        try await app.waitUntil("the hidden video leaves the grid") {
            model.page?.total == total - 1 && !model.items.contains { $0.id == hidden.id }
        }
    }
}
