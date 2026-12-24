import AppKit
import AVCCore
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct PreviewWindowTests {
    @Test func videosPlayInPlaceAndCloseTheirFiles() async throws {
        let app = try await HostedApp(realOriginals: 3)
        defer { app.close() }
        let model = app.model
        try app.select(.video)
        let clip = try #require(model.items.first { $0.id == model.selection }).artwork.originalPath

        try app.press(49, " ")
        try await app.waitUntil("the clip plays") { model.playback.player.rate == 1 }
        #expect(model.playback.url?.path == clip)
        try await app.waitUntil("the picture is on screen") { app.playerView?.isReadyForDisplay ?? false }
        try await app.snapshot("preview-video")
        try await app.snapshot("inspector-video", of: InspectorView(model: model), width: 340)
        try app.press(49, " ")
        #expect(model.playback.player.rate == 0 && model.isPreviewing)
        try app.press(49, " ")
        #expect(model.playback.player.rate == 1)

        try app.press(124, "\u{F703}")
        try await app.waitUntil("moving on releases the clip") { model.playback.url?.path != clip }
        try app.press(53, "\u{1B}")
        try await app.waitUntil("closing stops playback") { model.playback.state == .idle && !model.isPreviewing }
        try await app.waitUntil("the file is closed") { !Originals.isOpen(URL(fileURLWithPath: clip)) }
    }

    @Test func scrollingFastOpensOnlyTheLastClip() async throws {
        let app = try await HostedApp(realOriginals: 3)
        defer { app.close() }
        let model = app.model
        model.media = .video
        try await app.waitUntil("only videos are listed") { model.page?.photoMatches == 0 || model.items.allSatisfy { $0.media == .video } }
        let clips = model.items.prefix(3)
        model.selection = clips.first?.id
        model.isPreviewing = true
        try app.press(124, "\u{F703}")
        try app.press(124, "\u{F703}")
        try await app.waitUntil("the last clip plays") { model.playback.state == .ready }
        #expect(model.playback.url?.path == clips.last?.artwork.originalPath)
    }

    @Test func photosAndMissingFilesArePreviewed() async throws {
        let app = try await HostedApp(realOriginals: 3)
        defer { app.close() }
        let model = app.model
        try app.select(.photo)
        let photo = try #require(model.items.first { $0.id == model.selection }).artwork
        try app.press(36, "\r")
        try await app.waitUntil("the original is decoded") {
            model.images.cachedImage(for: photo, size: .original, maximumPixelSize: PreviewView.originalPixels)?.width == 1200
        }
        try await app.snapshot("preview-photo")

        let absent = try #require(model.items.last { $0.media == .video })
        model.selection = absent.id
        try await Task.sleep(for: .milliseconds(400))
        #expect(model.playback.state == .idle && model.isPreviewing)
        try await app.snapshot("preview-missing")
    }

    @Test func filteringFromTheKeyboardAndTheBar() async throws {
        let app = try await HostedApp()
        defer { app.close() }
        let model = app.model
        let folder = try #require(model.facets?.folders.first)
        model.show(.folder(folder.folderId))
        model.add(.rating(2))
        try await app.waitUntil("both chips are counted") { model.filterCounts.count == 2 }
        try await app.snapshot("filters")
        try app.pressCommand(3, "f")
        try await app.waitUntil("the search field has focus") { app.window.firstResponder is NSTextView }
    }
}
