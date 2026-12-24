import AVCCore
import SwiftUI

struct RootView: View {
    private struct OverviewKey: Hashable {
        let isReady: Bool
        let generation: Int
    }

    private struct CollectionKey: Hashable {
        let query: CollectionQuery
        let generation: Int
    }

    private struct DetailKey: Hashable {
        let selection: MediaID?
        let generation: Int
    }

    private static let workspace = NSWorkspace.shared.notificationCenter
    private static let typingPause = Duration.milliseconds(90)

    @Bindable var model: LibraryModel
    @State private var showsInspector = true

    var body: some View {
        content
            .task { await model.open() }
            .task(id: OverviewKey(isReady: model.library != nil, generation: model.generation)) { await model.loadOverview() }
            .task(id: CollectionKey(query: model.query, generation: model.generation)) {
                if !model.searchText.isEmpty { try? await Task.sleep(for: Self.typingPause) }
                guard !Task.isCancelled else { return }
                await model.reloadCollection()
            }
            .task(id: DetailKey(selection: model.selection, generation: model.generation)) { await model.loadDetail() }
            .task(id: model.library.map(ObjectIdentifier.init)) { await model.followChanges() }
            .onReceive(Self.workspace.publisher(for: NSWorkspace.willUnmountNotification)) { notification in
                if let volume = notification.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL { model.volumeWillUnmount(volume) }
            }
            .onReceive(Self.workspace.publisher(for: NSWorkspace.didUnmountNotification)) { _ in model.volumesChanged() }
            .onReceive(Self.workspace.publisher(for: NSWorkspace.didMountNotification)) { _ in model.volumesChanged() }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .opening:
            ProgressView("Opening catalog…")
        case .failed(let reason):
            ContentUnavailableView {
                Label("Catalog Unavailable", systemImage: "externaldrive.badge.exclamationmark")
            } description: {
                Text(reason)
            } actions: {
                Button("Try Again") { Task { await model.open() } }
            }
        case .ready(let library):
            browser(library)
        }
    }

    private func browser(_ library: CatalogLibrary) -> some View {
        NavigationSplitView {
            SidebarView(model: model)
                .navigationSplitViewColumnWidth(min: 200, ideal: 250, max: 380)
        } detail: {
            Group {
                switch model.section {
                case .people: PeopleView(model: model)
                case .map: MapBrowserView(model: model, library: library)
                case .collection: CollectionView(model: model)
                }
            }
            .navigationTitle(model.title)
            .overlay {
                if model.isPreviewing, let item = previewedArtwork {
                    PreviewView(model: model, artwork: item.artwork, title: item.title)
                }
            }
            .inspector(isPresented: $showsInspector) {
                InspectorView(model: model)
                    .inspectorColumnWidth(min: 260, ideal: 320, max: 480)
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button("Inspector", systemImage: "sidebar.trailing") { showsInspector.toggle() }
                }
            }
        }
    }

    private var previewedArtwork: (artwork: ArtworkReference, title: String)? {
        guard let selection = model.selection else { return nil }
        if let item = model.items.first(where: { $0.id == selection }) { return (item.artwork, item.displayName) }
        guard let detail = model.detail, detail.id == selection else { return nil }
        return (detail.artwork, detail.fileName)
    }
}
