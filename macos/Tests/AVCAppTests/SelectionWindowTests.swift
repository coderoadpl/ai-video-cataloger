import AppKit
import AVCCore
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct SelectionWindowTests {
    private static let gridLeft = 250.0
    private static let toolbarHeight = 52.0

    private func cellPoint(_ index: Int, in app: HostedApp) async throws -> CGPoint {
        let item = app.model.items[index]
        var point: CGPoint?
        try await app.waitUntil("cell \(index) has a visible frame and is the accessibility hit target") {
            let content = try #require(app.window.contentView)
            let visible = app.window.convertToScreen(content.convert(content.visibleRect, to: nil))
            guard let cell = AccessibleElement.buttons(item.displayName, in: app.window).first(where: {
                $0.frame.width > 0 && $0.frame.height > 0 && visible.contains($0.frame)
            }) else { return false }
            let center = CGPoint(x: cell.frame.midX, y: cell.frame.midY)
            guard cell.isHit(in: app.window, at: center) else { return false }
            let location = app.window.convertPoint(fromScreen: center)
            point = CGPoint(x: location.x, y: content.bounds.height - location.y)
            return true
        }
        return try #require(point)
    }

    @Test(arguments: [1100.0, 1440.0]) func clicksWithCommandAndShiftSelectSeveralFiles(width: Double) async throws {
        let app = try await HostedApp(realOriginals: 3)
        defer { app.close() }
        let model = app.model
        app.window.setContentSize(CGSize(width: width, height: 900))

        try app.click(await cellPoint(0, in: app))
        try await app.waitUntil("a click selects one file") { model.picked.ids.count == 1 }
        #expect(model.picked.ids == [model.items[0].id])
        let first = try #require(model.selectedIndex)
        try app.click(await cellPoint(2, in: app), modifiers: .command)
        try await app.waitUntil("⌘-click adds a file") { model.picked.ids.count == 2 }
        #expect(model.selectedIndex == first + 2)
        #expect(model.picked.ids == [model.items[0].id, model.items[2].id])
        try await Task.sleep(for: .seconds(NSEvent.doubleClickInterval))
        try app.click(await cellPoint(2, in: app), modifiers: .command)
        try await app.waitUntil("⌘-click removes it again") { model.picked.ids.count == 1 }
        #expect(model.picked.ids == [model.items[0].id])
        try app.click(await cellPoint(0, in: app))
        try app.click(await cellPoint(1, in: app), modifiers: .shift)
        try await app.waitUntil("⇧-click selects the range") { model.picked.ids.count == 2 }
        #expect(model.picked.ids == [model.items[0].id, model.items[1].id])
        try app.press(124, "\u{F703}", modifiers: .shift)
        try await app.waitUntil("⇧→ extends the range") { model.picked.ids.count == 3 }

        app.perform(#selector(NSResponder.selectAll(_:)))
        try await app.waitUntil("⌘A selects every match") { model.picked.ids.count == model.page?.total && model.totals?.files == model.page?.total }
        try await app.snapshot("selection")
        try await app.snapshot("selection-summary", of: InspectorView(model: model), width: 340)

        try app.press(53, "\u{1B}")
        #expect(model.picked.ids.isEmpty)
        try await Task.sleep(for: .seconds(NSEvent.doubleClickInterval))
        try app.click(await cellPoint(1, in: app), modifiers: .command, clicks: 2)
        try await Task.sleep(for: .seconds(NSEvent.doubleClickInterval))
        #expect(!model.isPreviewing)
        try app.click(await cellPoint(1, in: app), clicks: 2)
        try await app.waitUntil("a double click opens the preview") { model.isPreviewing }
    }

    @Test func aClusterThatCannotSplitListsItsFiles() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let store = try SavedStateStore(in: scratch)
        var state = SavedState()
        state.showsInspector = false
        store.save(state)
        let app = try await HostedApp(store: store, prepare: { home in
            try Originals.execute([("files", home.catalogDatabase), ("photos", home.photosDatabase)].map { table, database in
                (database, "UPDATE \(table) SET gps_lat = 50.0614, gps_lon = 19.9366 WHERE gps_lat IS NOT NULL")
            })
        })
        defer { app.close() }
        let model = app.model
        let popover = { NSApp.windows.first { $0 !== app.window && $0.isVisible && $0.parent === app.window } }
        model.show(.map)
        try await app.waitUntil("map totals load") { model.mapTotals != nil }
        let located = try #require(model.mapTotals.map { $0.locatedFiles + $0.locatedPhotos })
        let area = try #require(app.window.contentView).bounds.size
        let cluster = CGPoint(x: (Self.gridLeft + area.width) / 2, y: (Self.toolbarHeight + area.height) / 2)
        let onScreen = app.window.convertPoint(toScreen: CGPoint(x: cluster.x, y: area.height - cluster.y))
        try await app.waitUntil("the cluster is in the middle of the map") {
            AccessibleElement.buttons("\(located) files", in: app.window).contains { $0.frame.contains(onScreen) }
        }
        let besideItsCount = CGPoint(x: cluster.x, y: cluster.y - 10)
        try await app.waitUntil("the cluster is drawn") { app.color(at: besideItsCount).map { $0.saturationComponent > 0.3 } == true }
        #expect(popover() == nil)

        try app.click(cluster)
        try await app.waitUntil("the list of files opens") { popover() != nil }
        #expect(model.selection == nil)
        let list = try #require(popover())
        try await app.waitUntil("every file is listed") {
            HostedApp.first(NSTableView.self, in: list)?.numberOfRows == located
        }
        try await app.snapshot("map-cluster", of: list)

        try #require(HostedApp.first(NSTableView.self, in: list)).selectRowIndexes([2], byExtendingSelection: false)
        try await app.waitUntil("the inspector shows the chosen file") { model.selection != nil && model.detail?.id == model.selection }

        let (chosen, generation) = (model.selection, model.generation)
        try Originals.execute([(model.home.catalogDatabase, "UPDATE files SET size = size + 1")])
        try await app.waitUntil("the catalog refreshes in the background") { model.generation > generation }
        try Originals.execute([(model.home.catalogDatabase, "UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion + 1)")])
        try await app.waitUntil("the notice appears above the map") { !model.notices.isEmpty }
        try await Task.sleep(for: .milliseconds(500))
        #expect(popover() === list && model.selection == chosen)
        #expect(HostedApp.first(NSTableView.self, in: list)?.numberOfRows == located)
    }

    @Test func hiddenFilesShowTheirChipAndCount() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        model.showsHidden = true
        try await app.waitUntil("only hidden files are listed") { model.page?.total == model.hiddenCount && model.filterCounts[.hidden] != nil }
        try await app.snapshot("hidden")
        try await app.snapshot("hidden-sidebar", of: SidebarView(model: model).listStyle(.inset), width: 260)
    }

    @Test func polishTextsFitTheWindow() async throws {
        let app = try await HostedApp(language: "pl")
        defer { app.close() }
        let model = app.model
        #expect(model.title == "Kolekcja")
        try app.press(124, "\u{F703}")
        try await app.waitUntil("the inspector shows the selection") { model.detail?.id == model.selection }
        try await app.snapshot("polish-library")
        try await app.snapshot("polish-inspector", of: InspectorView(model: model), width: 340)
        try await app.snapshot("polish-sidebar", of: SidebarView(model: model).listStyle(.inset), width: 260)
        model.showsHidden = true
        model.add(.rating(3))
        await model.selectAll()
        try await app.waitUntil("the filters apply") { model.filterCounts.count == 2 }
        try await app.snapshot("polish-filters")
        model.reset()
        try await app.waitUntil("everything is listed") { model.page.map { $0.videoMatches > 0 } ?? false }
        await model.selectAll()
        try await app.waitUntil("the totals load") { model.totals?.files == model.picked.ids.count }
        try await app.snapshot("polish-selection", of: InspectorView(model: model), width: 260)
        model.show(.map)
        try await app.waitUntil("map totals load") { model.mapTotals != nil }
        try await app.snapshot("polish-map")
    }

    @Test func theWindowOpensWhereItWasLeft() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let screen = try #require(NSScreen.main?.visibleFrame)
        var state = SavedState()
        state.windowFrame = CGRect(x: screen.minX + 20, y: screen.minY + 20, width: 980, height: 620)
        (state.showsInspector, state.media) = (false, .photo)
        let store = try SavedStateStore(in: scratch)
        store.save(state)

        let app = try await HostedApp(store: store)
        defer { app.close() }
        app.window.setFrameOrigin(CGPoint(x: screen.minX + 30, y: screen.minY + 25))
        #expect(store.load().windowFrame?.origin == app.window.frame.origin)
        #expect(app.model.items.allSatisfy { $0.media == .photo } && !app.model.showsInspector)
        app.model.show(.map)
        try await app.waitUntil("the change is saved") { store.load().section == .map }
    }
}
