import AppKit
import AVCCore
import AVCSynthetic
import AVKit
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
final class HostedApp {
    static let snapshotDirectoryKey = "AVC_SNAPSHOT_DIR"

    let model: LibraryModel
    let window: NSWindow
    private let homeDirectory: URL

    init(size: CGSize = CGSize(width: 1440, height: 900), realOriginals: Int = 0) async throws {
        homeDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("avc-app-\(UUID().uuidString)")
        let home = CatalogHome(homeDirectory: homeDirectory.path)
        try SyntheticCatalog.create(in: home, profile: .small)
        if realOriginals > 0 {
            try await Originals.create(for: home, in: homeDirectory.appendingPathComponent("originals"), files: realOriginals)
        }
        _ = try await SyntheticArtwork.create(in: home, files: 60)
        model = LibraryModel(home: home)
        NSApplication.shared.setActivationPolicy(.accessory)
        window = NSWindow(
            contentRect: CGRect(origin: .zero, size: size),
            styleMask: [.titled, .resizable, .fullSizeContentView], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        let hosting = NSHostingController(rootView: RootView(model: model))
        hosting.sizingOptions = []
        window.contentViewController = hosting
        window.setContentSize(size)
        window.orderBack(nil)
        try await waitUntil("the first page and facets load") { !self.model.items.isEmpty && self.model.facets != nil }
        try await waitUntil("the grid takes the keyboard") { self.window.firstResponder !== self.window }
    }

    func close() {
        window.close()
        try? FileManager.default.removeItem(at: homeDirectory)
    }

    func waitUntil(_ expectation: String, _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(15)
        while !condition() {
            guard ContinuousClock.now < deadline else { throw Timeout(expectation: expectation) }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    var playerView: AVPlayerView? {
        var views = [window.contentView].compactMap(\.self)
        while let view = views.popLast() {
            if let player = view as? AVPlayerView { return player }
            views += view.subviews
        }
        return nil
    }

    func select(_ media: MediaKind) throws {
        model.selection = try #require(model.items.first { $0.media == media && !$0.isMissing }).id
    }

    func pressCommand(_ keyCode: UInt16, _ character: String) throws {
        let event = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: character,
            charactersIgnoringModifiers: character, isARepeat: false, keyCode: keyCode
        ))
        #expect(window.performKeyEquivalent(with: event))
    }

    func press(_ keyCode: UInt16, _ characters: String) throws {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            let event = try #require(NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode
            ))
            window.sendEvent(event)
        }
    }

    func snapshot(_ name: String) async throws {
        try await snapshot(name, of: window)
    }

    func snapshot(_ name: String, of panel: some View, width: CGFloat) async throws {
        let panelWindow = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: width, height: 900), styleMask: [.borderless], backing: .buffered, defer: false
        )
        panelWindow.isReleasedWhenClosed = false
        panelWindow.contentView = NSHostingView(rootView: panel.background(.background))
        panelWindow.orderBack(nil)
        defer { panelWindow.close() }
        try await snapshot(name, of: panelWindow)
    }

    private func snapshot(_ name: String, of window: NSWindow) async throws {
        guard let directory = ProcessInfo.processInfo.environment[Self.snapshotDirectoryKey] else { return }
        try await Task.sleep(for: .seconds(1))
        let content = try #require(window.contentView)
        let view = content.superview ?? content
        let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
    }
}

struct Timeout: Error, CustomStringConvertible {
    let expectation: String
    var description: String { "timed out waiting until \(expectation)" }
}
