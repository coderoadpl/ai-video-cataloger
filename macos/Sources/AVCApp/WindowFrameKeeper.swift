import SwiftUI

struct WindowFrameKeeper: NSViewRepresentable {
    let frame: CGRect?
    let onChange: (CGRect) -> Void

    func makeNSView(context: Context) -> KeeperView { KeeperView(frame: frame, onChange: onChange) }
    func updateNSView(_ view: KeeperView, context: Context) {}

    static func fitted(_ frame: CGRect, screens: [CGRect]) -> CGRect? {
        let numbers = [frame.origin.x, frame.origin.y, frame.size.width, frame.size.height]
        guard numbers.allSatisfy(\.isFinite), frame.size.width > 0, frame.size.height > 0, let main = screens.first else { return nil }
        func overlap(_ screen: CGRect) -> CGFloat {
            let shared = screen.intersection(frame)
            return shared.isNull ? 0 : shared.width * shared.height
        }
        let screen = screens.max { overlap($0) < overlap($1) } ?? main
        let isVisible = overlap(screen) > 0
        let target = isVisible ? screen : main
        let size = CGSize(width: min(frame.width, target.width), height: min(frame.height, target.height))
        guard isVisible else {
            return CGRect(origin: CGPoint(x: target.midX - size.width / 2, y: target.midY - size.height / 2), size: size)
        }
        return CGRect(
            x: min(max(frame.minX, target.minX), target.maxX - size.width),
            y: min(max(frame.minY, target.minY), target.maxY - size.height),
            width: size.width, height: size.height
        )
    }

    final class KeeperView: NSView {
        private let saved: CGRect?
        private let onChange: (CGRect) -> Void

        init(frame saved: CGRect?, onChange: @escaping (CGRect) -> Void) {
            (self.saved, self.onChange) = (saved, onChange)
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func viewDidMoveToWindow() {
            NotificationCenter.default.removeObserver(self)
            guard let window else { return }
            if let saved, let frame = WindowFrameKeeper.fitted(saved, screens: NSScreen.screens.map(\.visibleFrame)) {
                window.setFrame(frame, display: true)
            }
            for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(frameChanged), name: name, object: window)
            }
        }

        @objc private func frameChanged() {
            guard let window, !window.styleMask.contains(.fullScreen) else { return }
            onChange(window.frame)
        }
    }
}
