import AppKit
import AVCCore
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
        private let library: CatalogLibrary

        init(_ library: CatalogLibrary) { self.library = library }

        func load(_ viewport: MapViewport) async throws -> MapSnapshot {
            attempts += 1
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

    private func appWithTwoPoints() async throws -> HostedApp {
        let app = try await HostedApp(prepare: Self.keepOnePhotoAndOneVideo)
        try await app.waitUntil("map totals load") { app.model.mapTotals != nil }
        app.model.show(.map)
        try await app.waitUntil("both points are listed") { points(in: app).count == 2 }
        return app
    }

    private func points(in app: HostedApp) -> [AccessibleElement] {
        ["Photo", "Video"].flatMap { AccessibleElement.buttons($0, in: app.window) }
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
            let frame = app.window.convertFromScreen(point.frame)
            let height = try #require(app.window.contentView).bounds.height
            try app.click(CGPoint(x: frame.midX, y: height - frame.midY))
            try await app.waitUntil("a click there selects the \(label) too") { model.selection?.media == media }
        }
    }
}
