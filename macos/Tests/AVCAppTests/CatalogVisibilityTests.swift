import AppKit
import AVCCore
import Testing
@testable import AVCApp

@MainActor
@Suite(.serialized)
struct CatalogVisibilityTests {
    @Test func invisibleCatalogPollingPausesAndResumesImmediately() async throws {
        let app = try await HostedApp(pollingVisibility: false)
        defer { app.close() }
        let revision = app.model.status?.revision
        try Originals.execute([(app.model.home.catalogDatabase, "UPDATE files SET size = size + 1")])
        try await Task.sleep(for: .seconds(3))
        #expect(app.model.status?.revision == revision)
        let resumed = ContinuousClock.now
        try app.setPollingVisibility(true)
        try await app.waitUntil("the resumed window adopts the change") { app.model.status?.revision != revision }
        #expect(resumed.duration(to: .now) < .seconds(1.5))
    }
}

@MainActor
struct WindowVisibilityTests {
    private final class Window: NSWindow {
        var shown = true
        var minimized = false
        var exposed = true
        override var isVisible: Bool { shown }
        override var isMiniaturized: Bool { minimized }
        override var occlusionState: NSWindow.OcclusionState { exposed ? .visible : [] }
    }

    @Test func windowNotificationsReportOcclusionMinimizationAndClosure() async throws {
        _ = NSApplication.shared
        let window = Window(contentRect: .zero, styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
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
        window.contentView = nil
        try await HostedApp.waitUntil("detached reader") { reported == false }
    }
}
