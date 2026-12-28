import AVCCore
import Foundation
import SQLite3
import Synchronization
import SwiftUI
import Testing
@testable import AVCApp

private struct FollowingThumbnail: View {
    let model: LibraryModel
    let images: ImagePipeline
    let artwork: ArtworkReference

    var body: some View {
        ArtworkView(
            images: images, artwork: artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels, fills: true,
            revision: model.artworkRevision
        )
    }
}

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

    private enum Absence: CaseIterable {
        case hidden, minimized, detached
    }

    @Test(arguments: Absence.allCases)
    private func aMissingThumbnailIsLookedForOnlyWhileItsWindowIsVisible(absence: Absence) async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.url.path)
        let folder = scratch.url.appendingPathComponent("videos")
        let attempts = Atomic(0)
        let images = ImagePipeline(home: home, mounts: {
            attempts.add(1, ordering: .relaxed)
            return MountTable(mounts: [.init(path: "/", isLocal: true)])
        })
        let artwork = ArtworkReference.video(
            folder: FolderReference(folderID: "late", path: folder.path, displayName: "late"), fileName: "late.mp4", finalName: nil
        )
        let pause = Duration.milliseconds(200)
        let window = HostedApp.host(
            ArtworkView(
                images: images, artwork: artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels, fills: true,
                revision: ArtworkRevision(), missingImagePause: pause
            ),
            width: 300, height: 200
        )
        defer { window.close() }
        window.styleMask = [.titled, .miniaturizable]
        let count = { attempts.load(ordering: .relaxed) }
        let showsThumbnail = {
            let color = try HostedApp.drawnColor(atTheCenterOf: window)
            return color.blueComponent - color.redComponent > 0.3
        }
        try await HostedApp.waitUntil("a completed miss is followed by more lookups") { count() >= 3 }

        #expect(try !showsThumbnail())

        let content = try #require(window.contentView)
        switch absence {
        case .hidden: window.orderOut(nil)
        case .minimized: window.miniaturize(nil)
        case .detached: window.contentView = nil
        }
        try await HostedApp.waitUntil("the thumbnail is out of sight") { !window.isVisible || content.window == nil }
        try await Task.sleep(for: pause)
        let whenHidden = count()
        try await Task.sleep(for: pause * 4)
        #expect(count() == whenHidden)

        let thumbnails = folder.appendingPathComponent(".ai-video-cataloger/thumbnails")
        try FileManager.default.createDirectory(at: thumbnails, withIntermediateDirectories: true)
        try Originals.writeImage(to: thumbnails.appendingPathComponent("late.grid.jpg"), type: .jpeg, width: 480, height: 360)
        switch absence {
        case .hidden: window.orderBack(nil)
        case .minimized: window.deminiaturize(nil)
        case .detached: window.contentView = content
        }
        try await HostedApp.waitUntil("the thumbnail appears once the window is back") { try showsThumbnail() }
        let whenFound = count()
        try await Task.sleep(for: pause * 3)
        #expect(count() == whenFound)
    }

    @Test func aViewThatReturnsToItsWindowRefreshesOnce() async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        let refreshes = Atomic(0)
        let window = HostedApp.host(
            RepeatWhileWindowIsVisible(pause: .seconds(60)) { refreshes.add(1, ordering: .relaxed) }, width: 300, height: 200
        )
        defer { window.close() }
        let content = try #require(window.contentView)
        let count = { refreshes.load(ordering: .relaxed) }
        for returns in 1...2 {
            try await Task.sleep(for: .milliseconds(200))
            window.contentView = nil
            try await Task.sleep(for: .milliseconds(200))
            #expect(count() == returns - 1)
            window.contentView = content
            try await HostedApp.waitUntil("the view refreshes") { count() == returns }
        }
        try await Task.sleep(for: .milliseconds(200))
        #expect(count() == 2)
    }

    @Test func aRegeneratedThumbnailReplacesTheVisibleOneAfterACatalogChange() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        let photo = try #require(model.items.first { $0.media == .photo })
        let image = { model.images.cachedImage(for: photo.artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels) }
        try await app.waitUntil("the grid shows its thumbnails") { image()?.width == 480 }

        try Originals.writeImage(
            to: URL(fileURLWithPath: "\(model.home.photoThumbnails)/\(photo.id.fingerprint).grid.jpg"), type: .jpeg, width: 400, height: 300
        )
        let hidden = try #require(model.items.first { $0.media == .video })
        try Originals.execute([
            (model.home.catalogDatabase, "UPDATE files SET hidden_at = 1 WHERE fingerprint = '\(hidden.id.fingerprint)'"),
        ])
        try await app.waitUntil("the new thumbnail is shown") { image()?.width == 400 }
    }

    @Test func aBackgroundRefreshDuringALoadNeverBringsTheOldThumbnailBack() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        let photo = try #require(model.items.first { $0.media == .photo })
        let release = DispatchSemaphore(value: 0)
        defer { release.signal() }
        let decodes = Mutex((widths: [Int](), finished: 0, onMain: 0))
        let images = ImagePipeline(home: model.home, decode: { path, maximumPixelSize in
            let isMain = Thread.isMainThread
            let image = ImageDecoder.decode(path: path, maximumPixelSize: maximumPixelSize)
            let isFirst = decodes.withLock {
                $0.widths.append(image?.width ?? 0)
                $0.onMain += isMain ? 1 : 0
                return $0.widths.count == 1
            }
            if isFirst { _ = release.wait(timeout: .now() + 20) }
            decodes.withLock { $0.finished += 1 }
            return image
        })
        let window = HostedApp.host(FollowingThumbnail(model: model, images: images, artwork: photo.artwork), width: 300, height: 200)
        defer { window.close() }
        let cachedWidth = { images.cachedImage(for: photo.artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels)?.width }
        try await app.waitUntil("the old thumbnail is being decoded") { decodes.withLock { $0.widths } == [480] }

        try Originals.writeImage(
            to: URL(fileURLWithPath: "\(model.home.photoThumbnails)/\(photo.id.fingerprint).grid.jpg"), type: .jpeg, width: 400, height: 300
        )
        try Originals.execute([(model.home.catalogDatabase, "UPDATE files SET size = size + 1")])
        try await app.waitUntil("the refresh loads the new thumbnail") { cachedWidth() == 400 }
        release.signal()
        try await app.waitUntil("the old decode ends") { decodes.withLock { $0.finished == $0.widths.count } }
        try await Task.sleep(for: .milliseconds(200))
        #expect(cachedWidth() == 400)
        #expect(decodes.withLock { $0.widths == [480, 400] && $0.onMain == 0 })
        let color = try HostedApp.drawnColor(atTheCenterOf: window)
        #expect(color.blueComponent - color.redComponent > 0.3)
    }
}
