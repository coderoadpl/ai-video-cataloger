import AppKit

@MainActor
struct AccessibleElement {
    private static let depthLimit = 40
    private let object: NSObject

    var role: String? { value("accessibilityRole") as? String }
    var label: String? { value("accessibilityLabel") as? String }
    var text: String? { value("accessibilityValue") as? String }
    var frame: CGRect { (value("accessibilityFrame") as? NSValue)?.rectValue ?? .zero }

    static func all(in window: NSWindow) -> [AccessibleElement] {
        // SwiftUI builds its accessibility tree only once an assistive client announces itself.
        NSApp.perform(
            NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: NSNumber(value: true), with: "AXEnhancedUserInterface"
        )
        guard let content = window.contentView else { return [] }
        return AccessibleElement(object: content).descendants(depth: 0)
    }

    static func buttons(_ label: String, in window: NSWindow) -> [AccessibleElement] {
        all(in: window).filter { $0.role == NSAccessibility.Role.button.rawValue && $0.label == label }
    }

    static func shows(_ text: String, in window: NSWindow) -> Bool {
        all(in: window).contains { $0.label == text || $0.text == text }
    }

    func isHit(in window: NSWindow, at point: CGPoint) -> Bool {
        guard let hit = window.contentView?.accessibilityHitTest(point) as? NSObject else { return false }
        return hit === object
    }

    func press() {
        object.perform(NSSelectorFromString("accessibilityPerformPress"))
    }

    private func descendants(depth: Int) -> [AccessibleElement] {
        guard depth < Self.depthLimit else { return [] }
        let children = (value("accessibilityChildren") as? [NSObject] ?? []).map(AccessibleElement.init)
        return children + children.flatMap { $0.descendants(depth: depth + 1) }
    }

    private func value(_ name: String) -> Any? {
        object.responds(to: NSSelectorFromString(name)) ? object.value(forKey: name) : nil
    }
}
