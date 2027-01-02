import AppKit
import AVCCore
import Observation

enum LibrarySection: String, Hashable, Codable {
    case collection, people, map
}

enum SidebarItem: Hashable {
    case section(LibrarySection)
    case filter(LibraryFilter)
}

@MainActor
@Observable
final class LibraryModel {
    enum Phase {
        case opening
        case failed(String)
        case ready(CatalogLibrary)
    }

    private static let pageSize = 200
    private static let revisionPollInterval = Duration.seconds(2)

    let home: CatalogHome
    let text: Localization
    let images: ImagePipeline
    let playback = PlaybackController()
    private(set) var phase = Phase.opening

    private(set) var section = LibrarySection.collection {
        didSet {
            guard section == .collection, oldValue != section else { return }
            if loadedKey?.generation != generation || (hidesUnavailable && loadedKey?.mounts != mountGeneration) {
                page = nil
            }
        }
    }
    private(set) var filters: [LibraryFilter] = []
    var searchText = ""
    var isBroadSearch = false
    var media = MediaScope.all
    var sort: CollectionSort?
    var hidesUnavailable = false
    var showsSidebar = true
    var showsInspector = true
    @ObservationIgnored private(set) var windowFrame: CGRect?
    var picked = GridSelection() {
        didSet { if picked != oldValue { revealed = nil } }
    }
    var totals: FileTotals?
    var pendingReveal: RevealPlan?
    var revealed: RevealPlan?
    var isPreviewing = false

    private var loadedItems: [CollectionItem] = []
    private(set) var page: CollectionPage?
    var items: [CollectionItem] { page == nil ? [] : loadedItems }
    private(set) var message: String?
    private(set) var detail: MediaDetail?
    private(set) var facets: LibraryFacets?
    private(set) var folders: [FolderNode] = []
    private(set) var people: [PersonSummary] = []
    private(set) var mapTotals: MapTotals?
    private(set) var hiddenCount: Int?
    private(set) var filterCounts: [LibraryFilter: Int] = [:]
    private(set) var status: CatalogStatus?
    private(set) var generation = 0
    private(set) var mountGeneration = 0
    private var loadedKey: CollectionKey?
    private var countedGeneration = 0
    private var loadingMore: CollectionKey?
    private var checksRestoredFilters = false
    private let store: SavedStateStore?
    let showInFinder: ([URL]) -> Void

    init(
        home: CatalogHome, text: Localization = .system, store: SavedStateStore? = nil,
        showInFinder: @escaping ([URL]) -> Void = NSWorkspace.shared.activateFileViewerSelecting
    ) {
        self.home = home
        self.text = text
        self.store = store
        self.showInFinder = showInFinder
        images = ImagePipeline(home: home)
        if let store { restore(store.load()) }
    }

    var savedState: SavedState {
        var state = SavedState()
        (state.section, state.filters) = (section, filters)
        (state.media, state.sort) = (media, sort)
        (state.isBroadSearch, state.hidesUnavailable) = (isBroadSearch, hidesUnavailable)
        (state.showsSidebar, state.showsInspector) = (showsSidebar, showsInspector)
        state.windowFrame = windowFrame
        return state
    }

    private func restore(_ state: SavedState) {
        state.filters.forEach(add)
        section = state.section
        if section != .collection { filters = [] }
        (media, sort) = (state.media, state.sort)
        (isBroadSearch, hidesUnavailable) = (state.isBroadSearch, state.hidesUnavailable)
        (showsSidebar, showsInspector) = (state.showsSidebar, state.showsInspector)
        windowFrame = state.windowFrame
        checksRestoredFilters = true
    }

    func saveState() {
        store?.save(savedState)
    }

    func windowMoved(to frame: CGRect) {
        windowFrame = frame
        saveState()
    }

    var library: CatalogLibrary? {
        if case .ready(let library) = phase { library } else { nil }
    }

    var query: CollectionQuery {
        var query = CollectionQuery()
        let text = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        query.text = text.isEmpty ? nil : text
        query.broad = isBroadSearch
        query.media = media
        query.sort = sort == .relevance && query.text == nil ? nil : sort
        query.limit = Self.pageSize
        query.filters.hideUnavailable = hidesUnavailable
        for filter in filters { filter.apply(to: &query.filters) }
        return query
    }

    var selection: MediaID? {
        get { picked.primary }
        set { picked = GridSelection(newValue) }
    }

    var showsHidden: Bool {
        get { filters.contains(.hidden) }
        set { newValue ? add(.hidden) : remove(.hidden) }
    }

    var isNarrowed: Bool { !filters.isEmpty || !searchText.isEmpty || media != .all || hidesUnavailable }

    var sidebarSelection: Set<SidebarItem> {
        get { section == .collection && !filters.isEmpty ? Set(filters.map(SidebarItem.filter)) : [.section(section)] }
        set { select(newValue) }
    }

    var title: String {
        switch section {
        case .people: text("People")
        case .map: text("Map")
        case .collection: filters.isEmpty ? text("Library") : filters.map(label).joined(separator: " · ")
        }
    }

    func label(for filter: LibraryFilter) -> String {
        switch filter {
        case .folder(let folderID): facets?.folders.first { $0.folderId == folderID }?.displayName ?? text("Folder")
        case .tag(let name): "#" + name
        case .year(let year): year
        case .place(let name): name
        case .person(let personID): people.first { $0.personID == personID }.map { text.label(for: $0) } ?? text("Person")
        case .rating(let minimum): minimum == 5 ? text("5 stars") : text("\(minimum)+ stars")
        case .hidden: text("Hidden Files")
        }
    }

    func folder(containing artwork: ArtworkReference) -> FolderFacet? {
        let path = (artwork.originalPath as NSString).deletingLastPathComponent
        return facets?.folders.first { $0.currentPath == path }
    }

    func show(_ section: LibrarySection) {
        (self.section, filters) = (section, [])
    }

    func show(_ filter: LibraryFilter) {
        (section, filters) = (.collection, [filter])
    }

    func add(_ filter: LibraryFilter) {
        section = .collection
        guard !filters.contains(filter) else { return }
        filters.removeAll(where: filter.excludes)
        filters.append(filter)
    }

    func remove(_ filter: LibraryFilter) {
        filters.removeAll { $0 == filter }
    }

    var minimumRating: Int? { query.filters.minimumRating }

    func setMinimumRating(_ minimum: Int?) {
        if let minimum { return add(.rating(minimum)) }
        filters.removeAll { if case .rating = $0 { true } else { false } }
    }

    func reset() {
        (filters, searchText, media, hidesUnavailable) = ([], "", .all, false)
    }

    private func select(_ items: Set<SidebarItem>) {
        let added = items.subtracting(sidebarSelection)
        let sections = added.compactMap { if case .section(let section) = $0 { section } else { nil } }
        if let section = sections.first { return show(section) }
        filters.removeAll { !items.contains(.filter($0)) }
        for case .filter(let filter) in added { add(filter) }
        if items.isEmpty { section = .collection }
    }

    func open(mounts: @escaping @Sendable () -> MountTable = MountMonitor.shared.current) async {
        (phase, status) = (.opening, nil)
        do {
            let library = try await CatalogLibrary(home: home, mounts: mounts)
            phase = .ready(library)
            status = library.status
            generation += 1
        } catch {
            phase = .failed(text.description(of: error))
        }
    }

    func reload() async {
        guard let library else { return await open() }
        let known = generation
        await library.refresh(immediately: true)
        guard self.library === library else { return }
        adoptStatus(of: library)
        if generation == known { generation += 1 }
    }

    private func adoptStatus(of library: CatalogLibrary) {
        let current = library.status
        guard self.library === library, current != status else { return }
        if current.revision != status?.revision { generation += 1 }
        status = current
    }

    func updateNotices(from library: CatalogLibrary) {
        if library.status.revision == status?.revision { adoptStatus(of: library) }
    }

    var notices: [String] {
        guard let status else { return [] }
        let photosNotice = { (reason: String) in
            status.hasPhotos ? self.text("Photos may be out of date. \(reason)") : self.text("Photos are unavailable. \(reason)")
        }
        return [
            status.catalogFailure.map { text("Showing an earlier version of the library. \(text.description(of: $0))") },
            status.photosFailure.map { photosNotice(text.description(of: $0)) },
        ].compactMap(\.self)
    }

    func loadOverview() async {
        guard let library else { return }
        defer { updateNotices(from: library) }
        do {
            async let facets = library.facets()
            async let people = library.people()
            async let totals = library.mapTotals()
            async let hidden = library.count(Self.hiddenFiles)
            let loaded = try await facets
            self.facets = loaded
            folders = FolderNode.tree(from: loaded.folders)
            self.people = try await people
            mapTotals = try await totals
            hiddenCount = try await hidden
            dropVanishedFilters(in: loaded)
        } catch {
            report(error)
        }
    }

    private static var hiddenFiles: CollectionQuery {
        var query = CollectionQuery()
        query.filters.hidden = .only
        return query
    }

    private func dropVanishedFilters(in facets: LibraryFacets) {
        guard checksRestoredFilters else { return }
        checksRestoredFilters = false
        let folderIDs = Set(facets.folders.map(\.folderId))
        let personIDs = Set(people.map(\.personID))
        filters.removeAll { filter in
            switch filter {
            case .folder(let folderID): !folderIDs.contains(folderID)
            case .person(let personID): !personIDs.contains(personID)
            default: false
            }
        }
    }

    struct CollectionKey: Equatable {
        let query: CollectionQuery
        let generation: Int
        let mounts: Int?
    }

    var collectionKey: CollectionKey {
        CollectionKey(query: query, generation: generation, mounts: hidesUnavailable ? mountGeneration : nil)
    }

    func isCurrent(_ request: CollectionKey) -> Bool {
        !Task.isCancelled && section == .collection && request == collectionKey
    }

    func reloadCollection() async {
        guard let library, section == .collection else { return }
        defer { updateNotices(from: library) }
        let requested = collectionKey
        do {
            if page == nil || requested != loadedKey {
                var refreshed = requested.query
                if refreshed == loadedKey?.query { refreshed.limit = max(refreshed.limit, loadedItems.count) }
                let first = try await library.page(refreshed)
                guard isCurrent(requested) else { return }
                let listed = picked.isMultiple ? Set(try await library.identifiers(matching: requested.query)) : nil
                guard isCurrent(requested) else { return }
                loadedKey = requested
                page = first
                loadedItems = first.items
                message = nil
                dropUnlistedSelection(keeping: listed)
            }
            try await countFilters(in: library, for: requested)
        } catch {
            guard isCurrent(requested) else { return }
            loadedItems = []
            page = nil
            loadedKey = nil
            report(error)
        }
    }

    private func dropUnlistedSelection(keeping listed: Set<MediaID>?) {
        let previewed = selection
        if let listed {
            picked.keep(only: listed, in: items.map(\.id))
        } else if let selection, !items.contains(where: { $0.id == selection }) {
            self.selection = nil
        }
        if selection == nil || selection != previewed { isPreviewing = false }
    }

    private func countFilters(in library: CatalogLibrary, for requested: CollectionKey) async throws {
        if countedGeneration != generation { (filterCounts, countedGeneration) = ([:], generation) }
        for filter in filters where filterCounts[filter] == nil {
            var query = CollectionQuery()
            filter.apply(to: &query.filters)
            let count = try await library.count(query)
            guard isCurrent(requested) else { return }
            filterCounts[filter] = count
        }
    }

    func loadMoreIfNeeded(at index: Int) async {
        guard index >= items.count - Self.pageSize / 2, let library, let cursor = page?.nextCursor,
              let requested = loadedKey, isCurrent(requested), loadingMore != requested else { return }
        loadingMore = requested
        defer {
            if loadingMore == requested { loadingMore = nil }
            updateNotices(from: library)
        }
        do {
            let next = try await library.page(requested.query, after: cursor)
            guard isCurrent(requested), loadedKey == requested, page?.nextCursor == cursor else { return }
            page = next
            loadedItems += next.items
        } catch {
            if isCurrent(requested) { report(error) }
        }
    }

    func loadDetail() async {
        guard let library, let selection else {
            detail = nil
            return
        }
        defer { updateNotices(from: library) }
        do {
            let loaded = try await library.detail(selection)
            guard !Task.isCancelled else { return }
            detail = loaded
        } catch {
            report(error)
        }
    }

    func followChanges() async {
        guard let library else { return }
        var resumed = true
        repeat {
            guard !Task.isCancelled else { return }
            await library.refresh(bypassDebounce: resumed)
            resumed = false
            guard !Task.isCancelled, self.library === library else { return }
            adoptStatus(of: library)
        } while (try? await Task.sleep(for: Self.revisionPollInterval)) != nil
    }

    func moveSelection(by offset: Int, extending: Bool = false) {
        guard !items.isEmpty else { return }
        guard let index = selectedIndex else {
            selection = items[0].id
            return
        }
        let target = items[min(max(index + offset, 0), items.count - 1)].id
        if extending { extendSelection(to: target) } else { selection = target }
    }

    func pressSpace() -> Bool {
        guard selection != nil else { return false }
        guard isPreviewing else {
            isPreviewing = true
            return true
        }
        switch playback.state {
        case .loading: break
        case .ready: playback.togglePlayback()
        case .idle, .unplayable: isPreviewing = false
        }
        return true
    }

    func pressReturn() -> Bool {
        guard selection != nil else { return false }
        isPreviewing.toggle()
        return true
    }

    func pressEscape() -> Bool {
        if isPreviewing {
            isPreviewing = false
        } else if picked.isMultiple {
            selection = nil
        } else if !searchText.isEmpty {
            searchText = ""
        } else if selection != nil {
            selection = nil
        } else {
            return false
        }
        return true
    }

    func volumeWillUnmount(_ volume: URL) {
        playback.releaseFiles(onVolume: volume)
    }

    func volumesChanged() {
        MountMonitor.shared.refresh()
        mountGeneration += 1
    }

    var selectedIndex: Int? { items.firstIndex { $0.id == selection } }

    func report(_ error: any Error) {
        guard !Task.isCancelled, !(error is CancellationError) else { return }
        message = text.description(of: error)
    }
}
