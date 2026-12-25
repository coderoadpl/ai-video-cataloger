import AVCCore
import SwiftUI

@main
struct NativeCatalogApp: App {
    @NSApplicationDelegateAdaptor(ApplicationDelegate.self) private var delegate
    @State private var model = LibraryModel(home: CatalogHome.resolve(), store: SavedStateStore(defaults: .standard))

    var body: some Scene {
        Window("AI Video Cataloger Native", id: "library") {
            RootView(model: model)
                .frame(minWidth: 960, minHeight: 600)
        }
        .defaultSize(width: 1440, height: 900)
        .restorationBehavior(.disabled)
        .commands {
            SidebarCommands()
            InspectorCommands()
            CommandGroup(after: .toolbar) {
                Button(model.text("Reload Catalog")) { Task { await model.reload() } }
                    .keyboardShortcut("r")
            }
        }
    }
}

final class ApplicationDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        guard ProcessInfo.processInfo.environment["AVC_WINDOW_INACTIVE"] != "1" else {
            NSApp.setActivationPolicy(.accessory)
            return
        }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
