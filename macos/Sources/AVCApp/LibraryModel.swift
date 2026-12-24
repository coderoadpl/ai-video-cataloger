import AVCCore
import Foundation
import Observation

enum LibrarySection: Hashable {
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
    let images: ImagePipeline
    let playback = PlaybackController()
    private(set) var phase = Phase.opening

    private(set) var section = LibrarySection.collection
    private(set) var filters: [LibraryFilter] = []
    var searchText = ""
    var isBroadSearch = false
    var media = MediaScope.all
    var sort: CollectionSort?
    var hidesUnavailable = false
    var selection: MediaID?
    var isPreviewing = false

    private(set) var items: [CollectionItem] = []
    private(set) var page: CollectionPage?
    private(set) var message: String?
    private(set) var detail: MediaDetail?
    private(set) var facets: LibraryFacets?
    private(set) var folders: [FolderNode] = []
    private(set) var people: [PersonSummary] = []
    private(set) var mapTotals: MapTotals?
    private(set) var filterCounts: [LibraryFilter: Int] = [:]
    private(set) var generation = 0
    private(set) var mountGeneration = 0
    private var loadedQuery: CollectionQuery?
    private var countedGeneration = 0
    private var isLoadingMore = false

    init(home: CatalogHome) {
        self.home = home
        images = ImagePipeline(home: home)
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

    var isNarrowed: Bool { !filters.isEmpty || !searchText.isEmpty || media != .all || hidesUnavailable }

    var sidebarSelection: Set<SidebarItem> {
        get { section == .collection && !filters.isEmpty ? Set(filters.map(SidebarItem.filter)) : [.section(section)] }
        set { select(newValue) }
    }

    var title: String {
        switch section {
        case .people: "People"
        case .map: "Map"
        case .collection: filters.isEmpty ? "Library" : filters.map(label).joined(separator: " · ")
        }
    }

    func label(for filter: LibraryFilter) -> String {
        switch filter {
        case .folder(let folderID): facets?.folders.first { $0.folderId == folderID }?.displayName ?? "Folder"
        case .tag(let name): "#" + name
        case .year(let year): year
        case .place(let name): name
        case .person(let personID): people.first { $0.personID == personID }?.label ?? "Person"
        case .rating(let minimum): minimum == 5 ? "5 stars" : "\(minimum)+ stars"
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

    func open() async {
        phase = .opening
        do {
            phase = .ready(try await CatalogLibrary(home: home, mounts: MountMonitor.shared.current))
            generation += 1
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    func loadOverview() async {
        guard let library else { return }
        do {
            async let facets = library.facets()
            async let people = library.people()
            async let totals = library.mapTotals()
            let loaded = try await facets
            self.facets = loaded
            folders = FolderNode.tree(from: loaded.folders)
            self.people = try await people
            mapTotals = try await totals
        } catch {
            report(error)
        }
    }

    func reloadCollection() async {
        guard let library, section == .collection else { return }
        let requested = query
        var refreshed = requested
        if requested == loadedQuery { refreshed.limit = max(requested.limit, items.count) }
        do {
            let first = try await library.page(refreshed)
            try Task.checkCancellation()
            loadedQuery = requested
            page = first
            items = first.items
            message = nil
            if let selection, !items.contains(where: { $0.id == selection }) { self.selection = nil }
            if selection == nil { isPreviewing = false }
            try await countFilters(in: library)
        } catch {
            guard !Task.isCancelled else { return }
            items = []
            page = nil
            loadedQuery = nil
            report(error)
        }
    }

    private func countFilters(in library: CatalogLibrary) async throws {
        if countedGeneration != generation { (filterCounts, countedGeneration) = ([:], generation) }
        for filter in filters where filterCounts[filter] == nil {
            var query = CollectionQuery()
            filter.apply(to: &query.filters)
            let count = try await library.count(query)
            try Task.checkCancellation()
            filterCounts[filter] = count
        }
    }

    func loadMoreIfNeeded(at index: Int) async {
        guard index >= items.count - Self.pageSize / 2, !isLoadingMore, let library, let cursor = page?.nextCursor else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let requested = query
        do {
            let next = try await library.page(requested, after: cursor)
            guard requested == query, page?.nextCursor == cursor else { return }
            page = next
            items += next.items
        } catch {
            report(error)
        }
    }

    func loadDetail() async {
        guard let library, let selection else {
            detail = nil
            return
        }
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
        var known = try? await library.revision()
        while !Task.isCancelled {
            try? await Task.sleep(for: Self.revisionPollInterval)
            guard let current = try? await library.revision(), current != known else { continue }
            known = current
            generation += 1
        }
    }

    func moveSelection(by offset: Int) {
        guard !items.isEmpty else { return }
        guard let index = selectedIndex else {
            selection = items[0].id
            return
        }
        selection = items[min(max(index + offset, 0), items.count - 1)].id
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

    private func report(_ error: any Error) {
        guard !Task.isCancelled, !(error is CancellationError) else { return }
        message = error.localizedDescription
    }
}

extension PersonSummary {
    var label: String { displayName ?? "Person \(fallbackIndex + 1)" }
}

extension FilePerson {
    var label: String { displayName ?? "Person \(fallbackIndex + 1)" }
}
