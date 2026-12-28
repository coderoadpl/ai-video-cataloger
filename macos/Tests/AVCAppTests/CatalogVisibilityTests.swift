import AppKit
import AVCCore
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct CatalogVisibilityTests {
    @Test func invisibleCatalogPollingPausesAndResumesImmediately() async throws {
        let app = try await HostedApp(pollingVisibility: false)
        defer { app.close() }
        let window = PollingWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700), styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        let previous = try #require(app.model.library)
        window.contentViewController = NSHostingController(rootView: RootView(model: app.model))
        defer { window.close() }
        try await app.waitUntil("the mounted root opens the current library") {
            app.model.library != nil && app.model.library !== previous
        }
        let library = try #require(app.model.library)
        window.exposed = false
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        try await Task.sleep(for: .milliseconds(100))
        let revision = library.status.revision
        try Originals.execute([(app.model.home.catalogDatabase, "UPDATE files SET size = size + 1")])
        try await Task.sleep(for: .seconds(7))
        #expect(library.status.revision == revision)
        let resumed = ContinuousClock.now
        window.exposed = true
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        try await app.waitUntil("the resumed window adopts the change") { app.model.status?.revision != revision }
        #expect(resumed.duration(to: .now) < .seconds(2))
    }

    @Test func resumingDoesNotEraseAnUnrepairedPhotoQueryFailure() async throws {
        let app = try await HostedApp(pollingVisibility: false) { home in
            try Originals.execute([(home.photosDatabase, "DROP TABLE photos")])
        }
        defer { app.close() }
        let library = try #require(app.model.library)
        #expect(library.status.photosFailure != nil)
        #expect(!library.status.hasPhotos)
        try app.setPollingVisibility(true)
        try await Task.sleep(for: .milliseconds(200))
        try app.setPollingVisibility(false)
        try app.setPollingVisibility(true)
        try await Task.sleep(for: .milliseconds(200))
        #expect(library.status.photosFailure != nil)
        #expect(app.model.status?.hasPhotos == false)
        #expect(app.model.notices.contains { $0.hasPrefix("Photos are unavailable.") })
    }

}

@MainActor
struct WindowVisibilityTests {

    @Test func windowNotificationsReportOcclusionMinimizationAndClosure() async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        _ = NSApplication.shared
        let window = PollingWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        let reader = WindowVisibilityReader.ReaderView()
        reader.observesOcclusion = true
        var reported: Bool?
        reader.onChange = { reported = $0 }
        window.contentView = reader
        defer { window.close() }
        try await HostedApp.waitUntil("initial visibility") { reported == true }
        window.exposed = false
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        #expect(reported == false)
        window.exposed = true
        window.minimized = true
        NotificationCenter.default.post(name: NSWindow.didMiniaturizeNotification, object: window)
        #expect(reported == false)
        window.minimized = false
        NotificationCenter.default.post(name: NSWindow.didDeminiaturizeNotification, object: window)
        #expect(reported == true)
        window.shown = false
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        #expect(reported == false)
        window.shown = true
        NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: window)
        #expect(reported == true)
        window.contentView = nil
        try await HostedApp.waitUntil("detached reader") { reported == false }
    }
}

@MainActor
final class PollingWindow: NSWindow {
        var shown = true
        var minimized = false
        var exposed = true
        override var isVisible: Bool { shown }
        override var isMiniaturized: Bool { minimized }
        override var occlusionState: NSWindow.OcclusionState { exposed ? .visible : [] }
    }

