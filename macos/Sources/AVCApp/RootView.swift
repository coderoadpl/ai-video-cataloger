import AVCCore
import SwiftUI

struct RootView: View {
    private struct RefreshKey: Hashable {
        let library: ObjectIdentifier?
        let visible: Bool
    }

    private struct OverviewKey: Hashable {
        let isReady: Bool
        let generation: Int
    }

    struct CollectionKey: Hashable {
        let query: CollectionQuery
        let generation: Int
        let mounts: Int
    }

    static func collectionKey(for model: LibraryModel) -> CollectionKey {
        CollectionKey(query: model.query, generation: model.generation, mounts: model.hidesUnavailable ? model.mountGeneration : 0)
    }

    private struct DetailKey: Hashable {
        let selection: MediaID?
        let generation: Int
    }

    private struct TotalsKey: Hashable {
        let ids: Set<MediaID>
        let generation: Int
    }

    private static let workspace = NSWorkspace.shared.notificationCenter
    private static let typingPause = Duration.milliseconds(90)

    @State private var isVisible = false
    @Bindable var model: LibraryModel
    var pollingVisibility: Bool?
    private var text: Localization { model.text }

    var body: some View {
        content
            .task { await model.open() }
            .task(id: OverviewKey(isReady: model.library != nil, generation: model.generation)) { await model.loadOverview() }
            .task(id: Self.collectionKey(for: model)) {
                if !model.searchText.isEmpty { try? await Task.sleep(for: Self.typingPause) }
                guard !Task.isCancelled else { return }
                await model.reloadCollection()
            }
            .task(id: DetailKey(selection: model.selection, generation: model.generation)) { await model.loadDetail() }
            .task(id: TotalsKey(ids: model.picked.ids, generation: model.generation)) { await model.loadTotals() }
            .task(id: RefreshKey(library: model.library.map(ObjectIdentifier.init), visible: pollingVisibility ?? isVisible), priority: .utility) {
                guard pollingVisibility ?? isVisible else { return }
                await model.followChanges()
            }
            .background { WindowVisibilityReader(observesOcclusion: true) { isVisible = $0 } }
            .onChange(of: model.savedState) { model.saveState() }
            .background { WindowFrameKeeper(frame: model.windowFrame, onChange: model.windowMoved) }
            .environment(\.locale, text.locale)
            .onReceive(Self.workspace.publisher(for: NSWorkspace.willUnmountNotification)) { notification in
                if let volume = notification.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL { model.volumeWillUnmount(volume) }
            }
            .onReceive(Self.workspace.publisher(for: NSWorkspace.didUnmountNotification)) { _ in model.volumesChanged() }
            .onReceive(Self.workspace.publisher(for: NSWorkspace.didMountNotification)) { _ in model.volumesChanged() }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .opening:
            ProgressView(text("Opening catalog…"))
        case .failed(let reason):
            ContentUnavailableView {
                Label(text("Catalog Unavailable"), systemImage: "externaldrive.badge.exclamationmark")
            } description: {
                Text(reason)
            } actions: {
                Button(text("Try Again")) { Task { await model.open() } }
            }
        case .ready(let library):
            browser(library)
        }
    }

    private func browser(_ library: CatalogLibrary) -> some View {
        NavigationSplitView(columnVisibility: sidebarVisibility) {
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
            .safeAreaInset(edge: .top, spacing: 0) { notices }
            .navigationTitle(model.title)
            .overlay {
                if model.isPreviewing, let item = previewedArtwork {
                    PreviewView(model: model, artwork: item.artwork, title: item.title)
                }
            }
            .inspector(isPresented: $model.showsInspector) {
                InspectorView(model: model)
                    .inspectorColumnWidth(min: 260, ideal: 320, max: 480)
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button(text("Inspector"), systemImage: "sidebar.trailing") { model.showsInspector.toggle() }
                }
            }
        }
    }

    @ViewBuilder private var notices: some View {
        let notices = model.notices
        if !notices.isEmpty {
            HStack {
                VStack(alignment: .leading) {
                    ForEach(notices, id: \.self) { Label($0, systemImage: "exclamationmark.triangle") }
                }
                Spacer()
                Button(text("Try Again")) { Task { await model.reload() } }
            }
            .padding(.horizontal)
            .padding(.vertical, 8)
            .background(.yellow.opacity(0.2), ignoresSafeAreaEdges: [])
            .background(.bar)
        }
    }

    private var sidebarVisibility: Binding<NavigationSplitViewVisibility> {
        Binding { model.showsSidebar ? .all : .detailOnly } set: { model.showsSidebar = $0 != .detailOnly }
    }

    private var previewedArtwork: (artwork: ArtworkReference, title: String)? {
        guard let selection = model.selection else { return nil }
        if let item = model.items.first(where: { $0.id == selection }) { return (item.artwork, item.displayName) }
        guard let detail = model.detail, detail.id == selection else { return nil }
        return (detail.artwork, detail.fileName)
    }
}
