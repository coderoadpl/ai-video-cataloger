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
    let finder: FinderSpy
    private let homeDirectory: URL
    private let applicationLease: ApplicationTestLease

    init(
        size: CGSize = CGSize(width: 1440, height: 900), realOriginals: Int = 0, language: String = "en", store: SavedStateStore? = nil,
        pollingVisibility: Bool? = true, prepare: (CatalogHome) throws -> Void = { _ in }
    ) async throws {
        let lease = await ApplicationTestLease.acquire()
        applicationLease = lease
        var opened: NSWindow?
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("avc-app-\(UUID().uuidString)")
        do {
            homeDirectory = directory
            let home = CatalogHome(homeDirectory: homeDirectory.path)
            try SyntheticCatalog.create(in: home, profile: .small)
            if realOriginals > 0 {
                try await Originals.create(for: home, in: homeDirectory.appendingPathComponent("originals"), files: realOriginals)
            }
            _ = try await SyntheticArtwork.create(in: home, files: 60)
            try prepare(home)
            let finder = FinderSpy()
            self.finder = finder
            model = LibraryModel(home: home, text: Localization(language: language), store: store) { finder.shown.append($0) }
            NSApplication.shared.setActivationPolicy(.accessory)
            window = Self.window(size: size, styleMask: [.titled, .resizable, .fullSizeContentView])
            opened = window
            let hosting = NSHostingController(rootView: RootView(model: model, pollingVisibility: pollingVisibility))
            hosting.sizingOptions = []
            window.contentViewController = hosting
            window.setContentSize(size)
            window.orderBack(nil)
            try await waitUntil("the first page and facets load") { !self.model.items.isEmpty && self.model.facets != nil }
            try await waitUntil("the grid takes the keyboard") { self.window.firstResponder !== self.window }
        } catch {
            opened?.close()
            try? FileManager.default.removeItem(at: directory)
            lease.release()
            throw error
        }
    }

    func setPollingVisibility(_ visible: Bool) throws {
        let controller = try #require(window.contentViewController as? NSHostingController<RootView>)
        controller.rootView = RootView(model: model, pollingVisibility: visible)
    }

    func close() {
        window.close()
        applicationLease.release()
        try? FileManager.default.removeItem(at: homeDirectory)
    }

    func waitUntil(_ expectation: String, _ condition: () throws -> Bool) async throws {
        try await Self.waitUntil(expectation, condition)
    }

    static func waitUntil(_ expectation: String, _ condition: () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(15)
        while try !condition() {
            guard ContinuousClock.now < deadline else { throw Timeout(expectation: expectation) }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    var playerView: AVPlayerView? { Self.first(AVPlayerView.self, in: window) }

    static func first<View: NSView>(_ type: View.Type, in window: NSWindow) -> View? {
        var views = [window.contentView].compactMap(\.self)
        while let view = views.popLast() {
            if let match = view as? View { return match }
            views += view.subviews
        }
        return nil
    }

    func perform(_ action: Selector) {
        var responder = window.firstResponder
        while let candidate = responder, !candidate.responds(to: action) { responder = candidate.nextResponder }
        #expect(NSApp.sendAction(action, to: responder, from: nil))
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

    func press(_ keyCode: UInt16, _ characters: String, modifiers: NSEvent.ModifierFlags = [], in window: NSWindow? = nil) throws {
        let window = window ?? self.window
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            let event = try #require(NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: modifiers, timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode
            ))
            window.sendEvent(event)
        }
    }

    func click(_ point: CGPoint, modifiers: NSEvent.ModifierFlags = [], clicks: Int = 1) throws {
        let location = CGPoint(x: point.x, y: try #require(window.contentView).bounds.height - point.y)
        for click in 1...clicks {
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                let event = try #require(NSEvent.mouseEvent(
                    with: type, location: location, modifierFlags: modifiers, timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: click, pressure: 1
                ))
                window.sendEvent(event)
            }
        }
    }

    // While a press is held in one window, SwiftUI ignores clicks in every other window of the process.
    // Not being async keeps other tests from running before the button is released.
    func drag(from start: CGPoint, by distance: CGFloat, steps: Int) throws {
        let moves = (1...steps).map { (NSEvent.EventType.leftMouseDragged, distance * CGFloat($0) / CGFloat(steps)) }
        for (type, offset) in [(.leftMouseDown, 0)] + moves + [(.leftMouseUp, distance)] {
            window.sendEvent(try #require(NSEvent.mouseEvent(
                with: type, location: CGPoint(x: start.x + offset, y: start.y), modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                eventNumber: 0, clickCount: 1, pressure: 1
            )))
        }
    }

    static func drawnColor(atTheCenterOf window: NSWindow) throws -> NSColor {
        let view = try #require(window.contentView)
        let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        return try #require(bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.sRGB))
    }

    // In the test process the system animation of a closing window never ends and keeps a dispatch thread.
    // After 64 windows no thread is left and the catalog checks wait forever.
    static func window(size: CGSize, styleMask: NSWindow.StyleMask) -> NSWindow {
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: styleMask, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        return window
    }

    static func host(_ panel: some View, width: CGFloat, height: CGFloat = 900) -> NSWindow {
        let window = window(size: CGSize(width: width, height: height), styleMask: [.borderless])
        window.contentView = NSHostingView(rootView: panel.background(.background))
        window.orderBack(nil)
        return window
    }

    func color(at point: CGPoint) -> NSColor? {
        guard let view = window.contentView else { return nil }
        let area = CGRect(x: point.x, y: view.isFlipped ? point.y : view.bounds.height - point.y, width: 1, height: 1)
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: area) else { return nil }
        view.cacheDisplay(in: area, to: bitmap)
        return bitmap.colorAt(x: 0, y: 0)?.usingColorSpace(.sRGB)
    }

    func snapshot(_ name: String) async throws {
        try await snapshot(name, of: window)
    }

    func snapshot(_ name: String, of panel: some View, width: CGFloat) async throws {
        let panelWindow = Self.host(panel, width: width)
        defer { panelWindow.close() }
        try await snapshot(name, of: panelWindow)
    }

    func snapshot(_ name: String, of window: NSWindow) async throws {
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

final class UnhandledKeys: NSResponder {
    private(set) var characters: [String] = []

    init(leftBy view: NSView) {
        super.init()
        nextResponder = view.nextResponder
        view.nextResponder = self
    }

    required init?(coder: NSCoder) { nil }

    override func keyDown(with event: NSEvent) { characters.append(event.charactersIgnoringModifiers ?? "") }
}

@MainActor
final class FinderSpy {
    var shown: [[URL]] = []
}

struct Timeout: Error, CustomStringConvertible {
    let expectation: String
    var description: String { "timed out waiting until \(expectation)" }
}
