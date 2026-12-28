import AppKit
import AVCCore
import AVCSynthetic
import SwiftUI
import Synchronization
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct MapReviewRegressionTests {
    private struct Broken: Error {}

    private static func two(in home: CatalogHome) throws {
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

    private func points(_ window: NSWindow) -> [AccessibleElement] {
        ["Photo", "Video"].flatMap { AccessibleElement.buttons($0, in: window) }
    }

    @Test func panningTheChosenPointAwayDoesNotRetargetTheKeyboard() async throws {
        let app = try await HostedApp(prepare: Self.two)
        defer { app.close() }
        try await app.waitUntil("totals") { app.model.mapTotals != nil }
        app.model.show(.map)
        try await app.waitUntil("two points") { points(app.window).count == 2 }
        try app.press(124, "\u{F703}")
        try app.press(36, "\r")
        try await app.waitUntil("selected") { app.model.selection != nil }
        let chosen = try #require(app.model.selection)
        let label = chosen.media == .video ? "Video" : "Photo"
        let other = chosen.media == .video ? "Photo" : "Video"
        let a = try #require(AccessibleElement.buttons(label, in: app.window).first).frame
        let b = try #require(AccessibleElement.buttons(other, in: app.window).first).frame
        let direction: CGFloat = a.midX < b.midX ? -1 : 1
        let middle = app.window.convertPoint(fromScreen: CGPoint(x: (a.midX + b.midX) / 2, y: min(a.midY, b.midY) - 120))
        func send(_ type: NSEvent.EventType, _ dx: CGFloat) throws {
            app.window.sendEvent(try #require(NSEvent.mouseEvent(
                with: type, location: CGPoint(x: middle.x + dx, y: middle.y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: app.window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
        }
        try send(.leftMouseDown, 0)
        for step in 1...15 { try send(.leftMouseDragged, direction * CGFloat(step) * 15); try await Task.sleep(for: .milliseconds(10)) }
        try send(.leftMouseUp, direction * 225)
        try await app.waitUntil("chosen point is off screen") {
            AccessibleElement.buttons(label, in: app.window).isEmpty && AccessibleElement.buttons(other, in: app.window).count == 1
        }
        try await Task.sleep(for: .milliseconds(400))
        #expect(app.model.selection == chosen)
        try app.press(49, " ")
        try await Task.sleep(for: .milliseconds(400))
        #expect(app.model.selection == chosen)
    }

    @Test func theListHeaderWhileLoadingAndTheSelectionAfterAFailure() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let library = try #require(app.model.library)
        let clusters = try await library.mapSnapshot(in: MapViewport(width: 900, height: 900)).clusters
        let cluster = try #require(clusters.max { $0.count < $1.count })
        let gate = Atomic(false)
        var fails = false
        let window = HostedApp.host(ClusterListView(model: app.model, library: library, cluster: cluster, close: {}, loadFiles: { bounds in
            while !gate.load(ordering: .relaxed) { try await Task.sleep(for: .milliseconds(10)) }
            if fails { throw Broken() }
            return try await library.mapFiles(in: bounds)
        }), width: 340)
        defer { window.close() }
        try await app.waitUntil("the header while loading") { AccessibleElement.shows("\(cluster.count) files at this place", in: window) }
        gate.store(true, ordering: .relaxed)
        try await app.waitUntil("loaded") { AccessibleElement.shows("\(cluster.count) files at this place", in: window) }
        let file = try #require(try await library.mapFiles(in: cluster.bounds).first)
        app.model.selection = file.id
        try await Task.sleep(for: .milliseconds(300))
        fails = true
        await app.model.reload()
        try await app.waitUntil("failed") { AccessibleElement.shows("Map Unavailable", in: window) }
        try await Task.sleep(for: .milliseconds(300))
        #expect(app.model.selection == file.id)
    }
}

struct CacheReviewRegressionTests {
    @Test func aCancelledNewerRequestDoesNotDiscardTheOlderResult() async throws {
        let scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoProxies, withIntermediateDirectories: true)
        try Originals.writeImage(to: URL(fileURLWithPath: "\(home.photoProxies)/a.jpg"), type: .jpeg, width: 640, height: 480)
        let reference = ArtworkReference.photo(fingerprint: "a", originalPath: "", hasThumbnail: false, hasProxy: true)
        let started = Atomic(false)
        let release = DispatchSemaphore(value: 0)
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let pipeline = ImagePipeline(home: home, mounts: { table }, decode: { path, size in
            guard !started.exchange(true, ordering: .relaxed) else { return nil }
            _ = release.wait(timeout: .now() + 10)
            return ImageDecoder.decode(path: path, maximumPixelSize: size)
        })
        let older = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        defer { release.signal() }
        for _ in 0..<500 where !started.load(ordering: .relaxed) { try await Task.sleep(for: .milliseconds(10)) }
        let didStart = started.load(ordering: .relaxed)
        try #require(didStart)
        let newer = Task { await pipeline.image(for: reference, size: .grid, maximumPixelSize: 480) }
        newer.cancel()
        _ = await newer.value
        release.signal()
        #expect(await older.value != nil)
        #expect(pipeline.cachedImage(for: reference, size: .grid, maximumPixelSize: 480) != nil)
    }
}
