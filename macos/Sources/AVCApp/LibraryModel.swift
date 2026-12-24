import AVCCore
import Foundation
import Observation

enum SidebarItem: Hashable {
    case allMedia
    case people
    case map
    case folder(String)
    case tag(String)
    case year(String)
    case place(String)
    case person(String)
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
    private(set) var phase = Phase.opening

    var sidebar = SidebarItem.allMedia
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
    private(set) var generation = 0
    private var loadedQuery: CollectionQuery?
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
        switch sidebar {
        case .allMedia, .people, .map: break
        case .folder(let folderID): query.filters.folderID = folderID
        case .tag(let name): query.filters.tags = [name]
        case .year(let year): (query.filters.capturedFrom, query.filters.capturedTo) = (year, year + "-12-31T23:59:59.999Z")
        case .place(let name): query.filters.place = name
        case .person(let personID): query.filters.people = [personID]
        }
        return query
    }

    var showsCollection: Bool { sidebar != .people && sidebar != .map }

    var title: String {
        switch sidebar {
        case .allMedia: "Library"
        case .people: "People"
        case .map: "Map"
        case .folder(let folderID): facets?.folders.first { $0.folderId == folderID }?.displayName ?? "Folder"
        case .tag(let name): "#" + name
        case .year(let year): year
        case .place(let name): name
        case .person(let personID): people.first { $0.personID == personID }?.label ?? "Person"
        }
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
        guard let library, showsCollection else { return }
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
        } catch {
            guard !Task.isCancelled else { return }
            items = []
            page = nil
            loadedQuery = nil
            report(error)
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
