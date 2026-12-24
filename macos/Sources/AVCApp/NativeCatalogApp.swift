import AVCCore
import SwiftUI

@main
struct NativeCatalogApp: App {
    @NSApplicationDelegateAdaptor(ApplicationDelegate.self) private var delegate
    @State private var model = LibraryModel(home: CatalogHome.resolve())

    var body: some Scene {
        Window("AI Video Cataloger Native", id: "library") {
            RootView(model: model)
                .frame(minWidth: 960, minHeight: 600)
        }
        .defaultSize(width: 1440, height: 900)
        .commands {
            SidebarCommands()
            InspectorCommands()
            CommandGroup(after: .toolbar) {
                Button("Reload Catalog") { Task { await model.open() } }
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
