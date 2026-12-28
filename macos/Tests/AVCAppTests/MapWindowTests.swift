import AppKit
import AVCCore
import AVCSynthetic
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct MapWindowTests {
    private struct Unreadable: LocalizedError {
        var errorDescription: String? { "The places cannot be read." }
    }

    @MainActor
    private final class Loader {
        var fails = true
        private(set) var attempts = 0
        private(set) var lastViewport: MapViewport?
        private let library: CatalogLibrary

        init(_ library: CatalogLibrary) { self.library = library }

        func load(_ viewport: MapViewport) async throws -> MapSnapshot {
            (attempts, lastViewport) = (attempts + 1, viewport)
            if fails { throw Unreadable() }
            return try await library.mapSnapshot(in: viewport)
        }
    }

    private static func keepOnePhotoAndOneVideo(in home: CatalogHome) throws {
        try Originals.execute([
            ("files", home.catalogDatabase, "50.0, gps_lon = 19.9"), ("photos", home.photosDatabase, "40.7, gps_lon = -74.0"),
        ].flatMap { table, database, position in
            let kept = "(SELECT fingerprint FROM \(table) WHERE gps_lat IS NOT NULL AND hidden_at IS NULL ORDER BY fingerprint LIMIT 1)"
            return [
                (database, "UPDATE \(table) SET gps_lat = NULL, gps_lon = NULL WHERE fingerprint NOT IN \(kept)"),
                (database, "UPDATE \(table) SET gps_lat = \(position) WHERE gps_lat IS NOT NULL"),
            ]
        })
    }

    private static func breakMap(_ home: CatalogHome) -> (database: String, sql: String) {
        (home.catalogDatabase, "ALTER TABLE files RENAME COLUMN gps_lat TO gps_gone")
    }

    private static func repairMap(_ home: CatalogHome) -> (database: String, sql: String) {
        (home.catalogDatabase, "ALTER TABLE files RENAME COLUMN gps_gone TO gps_lat")
    }

    private static func locateAnotherVideo(_ home: CatalogHome) -> (database: String, sql: String) {
        (home.catalogDatabase, """
            UPDATE files SET gps_lat = 45, gps_lon = -30 WHERE fingerprint =
            (SELECT fingerprint FROM files WHERE gps_lat IS NULL AND hidden_at IS NULL ORDER BY fingerprint LIMIT 1)
            """)
    }

    private func choosePointFromTheKeyboard(in app: HostedApp) async throws -> MediaID {
        try app.press(124, "\u{F703}")
        try app.press(36, "\r")
        try await app.waitUntil("Return selects the focused point") { app.model.selection != nil }
        return try #require(app.model.selection)
    }

    private func expectSpacePreviews(_ chosen: MediaID, in app: HostedApp) async throws {
        #expect(app.model.selection == chosen && !app.model.isPreviewing)
        try app.press(49, " ")
        try await app.waitUntil("Space previews the chosen point") { app.model.isPreviewing }
        #expect(app.model.selection == chosen)
    }

    private func appWithTwoPoints() async throws -> HostedApp {
        let app = try await HostedApp(prepare: Self.keepOnePhotoAndOneVideo)
        do {
            try await app.waitUntil("map totals load") { app.model.mapTotals != nil }
            app.model.show(.map)
            try await app.waitUntil("both points are listed") { points(in: app.window).count == 2 }
            return app
        } catch {
            app.close()
            throw error
        }
    }

    private func points(in window: NSWindow) -> [AccessibleElement] {
        ["Photo", "Video"].flatMap { AccessibleElement.buttons($0, in: window) }
    }

    private func listedRows(in window: NSWindow) -> Int? {
        func table(in view: NSView) -> NSTableView? {
            (view as? NSTableView) ?? view.subviews.lazy.compactMap(table).first
        }
        return window.contentView.flatMap(table)?.numberOfRows
    }

    @Test func aFailedClusterListClearsItsRowsAndRetryUpdatesTheCount() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let library = try #require(app.model.library)
        let viewport = MapViewport(width: 900, height: 900)
        let cluster = try #require(try await library.mapSnapshot(in: viewport).clusters.first)
        var fails = false
        var limit = 1
        let window = HostedApp.host(ClusterListView(model: app.model, library: library, cluster: cluster, close: {}, loadFiles: { bounds in
            if fails { throw Unreadable() }
            return Array(try await library.mapFiles(in: bounds).prefix(limit))
        }), width: 340)
        defer { window.close() }
        try await app.waitUntil("the list shows its current count and row") {
            AccessibleElement.shows("1 file at this place", in: window) && listedRows(in: window) == 1
        }
        fails = true
        await app.model.reload()
        try await app.waitUntil("failed rows are removed") {
            AccessibleElement.shows("Map Unavailable", in: window) && listedRows(in: window) == 0
        }
        #expect(AccessibleElement.shows("1 file at this place", in: window))
        fails = false
        limit = 0
        try #require(AccessibleElement.buttons("Try Again", in: window).first).press()
        try await app.waitUntil("retry clears the error") { !AccessibleElement.shows("Map Unavailable", in: window) }
        #expect(AccessibleElement.shows("0 files at this place", in: window))
        fails = true
        await app.model.reload()
        try await app.waitUntil("the list fails again") { AccessibleElement.shows("Map Unavailable", in: window) }
        #expect(AccessibleElement.shows("0 files at this place", in: window))
    }

    @Test func anEmptyCellAfterResizeFocusesTheNearestRemainingCluster() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let library = try #require(app.model.library)
        let viewport = MapViewport(width: 900, height: 900)
        let clusters = try await library.mapSnapshot(in: viewport).clusters
        let chosen = try #require(clusters.first)
        let empty = WorldPoint(x: chosen.center.x + 0.1, y: chosen.center.y)
        let resized = MapViewport(width: 1300, height: 900)
        let loaded = try await library.mapSnapshot(in: resized).clusters
        try #require(!loaded.contains { $0.id == resized.cell(containing: empty) })
        let nearest = loaded.min {
            hypot($0.center.x - empty.x, $0.center.y - empty.y) < hypot($1.center.x - empty.x, $1.center.y - empty.y)
        }
        #expect(MapBrowserView.focusedCluster(near: empty, in: resized, clusters: loaded) == nearest)
        #expect(MapBrowserView.focusedCluster(near: nil, in: resized, clusters: loaded) == nil)
        #expect(MapBrowserView.focusedCluster(near: empty, in: resized, clusters: []) == nil)
    }

    @Test func aFailedMapSaysSoAndRecovers() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        try await app.waitUntil("map totals load") { app.model.mapTotals != nil }
        let library = try #require(app.model.library)
        let loader = Loader(library)
        let window = HostedApp.host(MapBrowserView(model: app.model, library: library, loadSnapshot: loader.load), width: 900)
        defer { window.close() }

        try await app.waitUntil("the reason is shown") { AccessibleElement.shows("The places cannot be read.", in: window) }
        #expect(AccessibleElement.shows("Map Unavailable", in: window) && !AccessibleElement.shows("Loading…", in: window))
        try await app.snapshot("map-failed", of: window)

        let failedAttempts = loader.attempts
        try #require(AccessibleElement.buttons("Try Again", in: window).first).press()
        try await app.waitUntil("another failure is shown again") {
            loader.attempts > failedAttempts && AccessibleElement.shows("Map Unavailable", in: window)
        }
        loader.fails = false
        try #require(AccessibleElement.buttons("Try Again", in: window).first).press()
        let located = try #require(app.model.mapTotals.map { $0.locatedFiles + $0.locatedPhotos })
        try await app.waitUntil("the points replace the error") {
            AccessibleElement.shows("\(located) files in view", in: window) && !AccessibleElement.shows("Map Unavailable", in: window)
        }
    }

    @Test func everyPointCanBeChosenFromTheKeyboard() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let model = app.model
        #expect(model.selection == nil)
        try app.press(124, "\u{F703}")
        #expect(model.selection == nil)
        try await app.snapshot("map-focus")
        try app.press(36, "\r")
        try await app.waitUntil("Return selects the focused point") { model.selection != nil }
        let first = try #require(model.selection)

        try app.press(first.media == .video ? 125 : 126, first.media == .video ? "\u{F701}" : "\u{F700}")
        try app.press(36, "\r")
        try await app.waitUntil("an arrow and Return select the other point") { model.selection.map { $0.media != first.media } ?? false }
        try app.press(49, " ")
        try await app.waitUntil("Space previews the selected point") { model.isPreviewing }
        let previewed = model.selection
        try app.press(124, "\u{F703}")
        try app.press(49, " ")
        try await app.waitUntil("Space closes the preview") { !model.isPreviewing }
        #expect(model.selection == previewed)
    }

    private static let mapKeys: [(code: UInt16, characters: String)] = [
        (123, "\u{F702}"), (124, "\u{F703}"), (125, "\u{F701}"), (126, "\u{F700}"), (24, "="), (27, "-"), (29, "0"),
    ]
    private static let confirmingKeys: [(code: UInt16, characters: String)] = [(36, "\r"), (49, " ")]

    @Test(arguments: [NSEvent.ModifierFlags.command, .control, .option])
    func shortcutsPassThroughTheMap(modifier: NSEvent.ModifierFlags) async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let model = app.model
        let window = HostedApp.host(MapBrowserView(model: model, library: try #require(model.library)), width: 900)
        defer { window.close() }
        try await app.waitUntil("both points are listed") { points(in: window).count == 2 }
        try app.press(124, "\u{F703}", in: window)
        let frames = points(in: window).map(\.frame)
        let unhandled = UnhandledKeys(leftBy: try #require(window.contentView))
        let keys = Self.mapKeys + Self.confirmingKeys
        for key in keys { try app.press(key.code, key.characters, modifiers: modifier, in: window) }
        #expect(unhandled.characters == keys.map(\.characters))
        #expect(model.selection == nil && points(in: window).map(\.frame) == frames)
        try app.press(36, "\r", in: window)
        try await app.waitUntil("Return alone still selects the point") { model.selection != nil }
    }

    @Test func theKeyboardLeavesAnUnavailableMapAlone() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        try await app.waitUntil("map totals load") { app.model.mapTotals != nil }
        let library = try #require(app.model.library)
        let loader = Loader(library)
        let window = HostedApp.host(MapBrowserView(model: app.model, library: library, loadSnapshot: loader.load), width: 900)
        defer { window.close() }
        try await app.waitUntil("the map is unavailable") { AccessibleElement.shows("Map Unavailable", in: window) }
        let viewport = loader.lastViewport
        let unhandled = UnhandledKeys(leftBy: try #require(window.contentView))
        let keys = Self.mapKeys + Self.confirmingKeys
        for key in keys { try app.press(key.code, key.characters, in: window) }
        #expect(unhandled.characters == keys.map(\.characters))
        #expect(app.model.selection == nil && !app.model.isPreviewing)

        loader.fails = false
        try #require(AccessibleElement.buttons("Try Again", in: window).first).press()
        try await app.waitUntil("the map is back") { !AccessibleElement.shows("Map Unavailable", in: window) && loader.lastViewport == viewport }
        try app.press(24, "=", in: window)
        try await app.waitUntil("the keyboard zooms again") { loader.lastViewport != viewport }
    }

    @Test func aPreviewKeepsItsKeysWhenTheMapBehindItFails() async throws {
        let app = try await HostedApp(realOriginals: 3)
        defer { app.close() }
        let model = app.model
        try await app.waitUntil("map totals load") { model.mapTotals != nil }
        model.show(.map)
        let located = try #require(model.mapTotals.map { $0.locatedFiles + $0.locatedPhotos })
        try await app.waitUntil("the map has points") { AccessibleElement.shows("\(located) files in view", in: app.window) }
        try app.select(.video)
        model.isPreviewing = true
        try await app.waitUntil("the clip plays") { model.playback.player.rate == 1 }

        try Originals.execute([Self.breakMap(model.home)])
        try await app.waitUntil("the map behind the preview fails") { AccessibleElement.shows("Map Unavailable", in: app.window) }
        #expect(model.isPreviewing && model.playback.player.rate == 1)
        try app.press(49, " ")
        #expect(model.isPreviewing && model.playback.player.rate == 0)
        try app.press(49, " ")
        #expect(model.isPreviewing && model.playback.player.rate == 1)
        try app.press(36, "\r")
        #expect(!model.isPreviewing)
    }

    @Test func aBackgroundRefreshAddsPointsWithoutClearingSelection() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let chosen = try await choosePointFromTheKeyboard(in: app)
        try Originals.execute([Self.locateAnotherVideo(app.model.home)])
        try await app.waitUntil("the new point appears") { points(in: app.window).count == 3 }
        try await expectSpacePreviews(chosen, in: app)
    }

    @Test func aNoticeAboveTheMapKeepsTheChosenPoint() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let chosen = try await choosePointFromTheKeyboard(in: app)
        let frames = points(in: app.window).map(\.frame)
        try Originals.execute([(app.model.home.catalogDatabase, "UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion + 1)")])
        try await app.waitUntil("the notice moves the points") {
            !app.model.notices.isEmpty && points(in: app.window).count == 2 && points(in: app.window).map(\.frame) != frames
        }
        try await Task.sleep(for: .milliseconds(300))
        try await expectSpacePreviews(chosen, in: app)
    }

    @Test func aBackgroundRefreshRepairsAFailedMapWithoutClearingSelection() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let chosen = try await choosePointFromTheKeyboard(in: app)
        try Originals.execute([Self.breakMap(app.model.home)])
        try await app.waitUntil("the map fails") { AccessibleElement.shows("Map Unavailable", in: app.window) }
        #expect(app.model.selection == chosen)
        try Originals.execute([Self.repairMap(app.model.home), Self.locateAnotherVideo(app.model.home)])
        try await app.waitUntil("the points are back with the new one") {
            points(in: app.window).count == 3 && !AccessibleElement.shows("Map Unavailable", in: app.window)
        }
        try await expectSpacePreviews(chosen, in: app)
    }

    @Test func tryAgainOnTheMapReadsTheCatalogAgain() async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.url.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()
        await model.reloadCollection()
        let library = try #require(model.library)
        let located = try #require(model.mapTotals.map { $0.locatedFiles + $0.locatedPhotos })
        model.selection = try #require(model.items.first).id
        let chosen = model.selection
        let window = HostedApp.host(MapBrowserView(model: model, library: library), width: 900)
        defer { window.close() }
        let showsPoints = { AccessibleElement.shows("\(located) files in view", in: window) }
        try await HostedApp.waitUntil("the map has points", showsPoints)

        try Originals.execute([Self.breakMap(home)])
        await model.reload()
        try await HostedApp.waitUntil("the map fails") { AccessibleElement.shows("Map Unavailable", in: window) }
        try Originals.execute([Self.repairMap(home)])
        try #require(AccessibleElement.buttons("Try Again", in: window).first).press()
        try await HostedApp.waitUntil("the points are back", showsPoints)
        #expect(!AccessibleElement.shows("Map Unavailable", in: window) && model.selection == chosen)
    }

    private func click(_ point: AccessibleElement, in app: HostedApp) throws {
        let frame = app.window.convertFromScreen(point.frame)
        try app.click(CGPoint(x: frame.midX, y: try #require(app.window.contentView).bounds.height - frame.midY))
    }

    @Test(arguments: [true, false])
    func aChosenPointIsTheOneTheKeyboardOpens(isClicked: Bool) async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let model = app.model
        for (label, media) in [("Photo", MediaKind.photo), ("Video", .video)] {
            let point = try #require(AccessibleElement.buttons(label, in: app.window).first)
            if isClicked { try click(point, in: app) } else { point.press() }
            try await app.waitUntil("the \(label) is selected") { model.selection?.media == media }
            try app.press(49, " ")
            try await app.waitUntil("Space previews the \(label)") { model.isPreviewing }
            #expect(model.selection?.media == media)
            try app.press(49, " ")
            try await app.waitUntil("Space closes the preview") { !model.isPreviewing }
        }
    }

    @Test func aClickMovesTheKeyboardAwayFromTheArrowedPoint() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let model = app.model
        try app.press(124, "\u{F703}")
        try app.press(36, "\r")
        try await app.waitUntil("Return selects the focused point") { model.selection != nil }
        let other = try #require(model.selection).media == .video ? "Photo" : "Video"
        try click(try #require(AccessibleElement.buttons(other, in: app.window).first), in: app)
        try await app.waitUntil("the click selects the other point") { model.selection?.media == (other == "Photo" ? .photo : .video) }
        let clicked = model.selection
        try app.press(36, "\r")
        try await app.waitUntil("Return previews the clicked point") { model.isPreviewing }
        #expect(model.selection == clicked)
    }

    @Test func everyPointIsAnAccessibleButtonWhereItIsDrawn() async throws {
        let app = try await appWithTwoPoints()
        defer { app.close() }
        let model = app.model
        for (label, media, position) in [("Photo", MediaKind.photo, "40.700, -74.000"), ("Video", .video, "50.000, 19.900")] {
            let point = try #require(AccessibleElement.buttons(label, in: app.window).first)
            #expect(point.text == position)
            model.selection = nil
            point.press()
            try await app.waitUntil("pressing selects the \(label)") { model.selection?.media == media }

            model.selection = nil
            try click(point, in: app)
            try await app.waitUntil("a click there selects the \(label) too") { model.selection?.media == media }
        }
    }
}
