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

private struct WindowVisibilityReader: NSViewRepresentable {
    let onChange: (Bool) -> Void

    func makeNSView(context: Context) -> ReaderView { ReaderView() }
    func updateNSView(_ view: ReaderView, context: Context) { view.onChange = onChange }

    final class ReaderView: NSView {
        var onChange: ((Bool) -> Void)?
        private var observation: NSKeyValueObservation?

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observation = window?.observe(\.isVisible, options: .initial) { [weak self] _, _ in
                Task { @MainActor in
                    if let self, let window = self.window { self.onChange?(window.isVisible) }
                }
            }
        }
    }
}
