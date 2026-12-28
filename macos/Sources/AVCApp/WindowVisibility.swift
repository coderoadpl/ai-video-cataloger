import AppKit
import SwiftUI

struct RepeatWhileWindowIsVisible: View {
    let pause: Duration
    let action: () async -> Void
    @State private var isVisible = true
    @State private var wasHidden = false

    var body: some View {
        WindowVisibilityReader { isVisible = $0 }
            .task(id: isVisible) {
                guard isVisible else { return wasHidden = true }
                if wasHidden { await action() }
                wasHidden = false
                while (try? await Task.sleep(for: pause)) != nil { await action() }
            }
    }
}

struct WindowVisibilityReader: NSViewRepresentable {
    var observesOcclusion = false
    let onChange: (Bool) -> Void

    func makeNSView(context: Context) -> ReaderView { ReaderView() }
    func updateNSView(_ view: ReaderView, context: Context) {
        view.observesOcclusion = observesOcclusion
        view.onChange = onChange
    }

    final class ReaderView: NSView {
        var observesOcclusion = false
        var onChange: ((Bool) -> Void)?
        private var observation: NSKeyValueObservation?

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            NotificationCenter.default.removeObserver(self)
            if let window {
                for name in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification] {
                    NotificationCenter.default.addObserver(self, selector: #selector(report), name: name, object: window)
                }
                for name in [NSApplication.didHideNotification, NSApplication.didUnhideNotification] {
                    NotificationCenter.default.addObserver(self, selector: #selector(report), name: name, object: nil)
                }
            }
            observation = window?.observe(\.isVisible) { [weak self] _, _ in
                Task { @MainActor in self?.report() }
            }
            Task { report() }
        }

        @objc private func report() {
            let visible = window.map { $0.isVisible && !$0.isMiniaturized && (!observesOcclusion || $0.occlusionState.contains(.visible)) } ?? false
            onChange?(visible && !NSApp.isHidden)
        }
    }
}
