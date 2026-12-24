import Foundation

public final class CatalogLibrary: Sendable {
    public let home: CatalogHome
    public let artwork: ArtworkResolver
    private let videos: VideoStore
    private let photos: PhotoStore?
    private let backgroundVideos: VideoStore
    private let backgroundPhotos: PhotoStore?
    private let mounts: @Sendable () -> MountTable

    public init(home: CatalogHome, mounts: @escaping @Sendable () -> MountTable = MountTable.current) async throws {
        self.home = home
        self.mounts = mounts
        artwork = ArtworkResolver(home: home, mounts: mounts)
        let catalog = CatalogSource(path: home.catalogDatabase, supportedVersion: CatalogSchema.catalogVersion)
        let photoCatalog = FileManager.default.fileExists(atPath: home.photosDatabase)
            ? CatalogSource(path: home.photosDatabase, supportedVersion: CatalogSchema.photosVersion)
            : nil
        async let videoStores = Self.openVideos(catalog)
        async let photoStores = Self.openPhotos(photoCatalog)
        (videos, backgroundVideos) = try await videoStores
        (photos, backgroundPhotos) = try await photoStores
    }

    private static func openVideos(_ source: CatalogSource) async throws -> (VideoStore, VideoStore) {
        (try VideoStore(source: source, label: "interactive"), try VideoStore(source: source, label: "background"))
    }

    private static func openPhotos(_ source: CatalogSource?) async throws -> (PhotoStore?, PhotoStore?) {
        (
            try source.map { try PhotoStore(source: $0, label: "interactive") },
            try source.map { try PhotoStore(source: $0, label: "background") }
        )
    }

    public func page(_ query: CollectionQuery, after cursor: CollectionCursor? = nil) async throws -> CollectionPage {
        let sort = query.resolvedSort
        guard sort != .relevance || query.text != nil else { throw CatalogError.relevanceRequiresQuery }
        let cursor = cursor ?? CollectionCursor()
        let search = try query.text.map(ParsedSearch.init)
        let offline = query.filters.hideUnavailable ? try await offlineFolderIDs() : []

        func request(_ filters: CollectionFilters, _ position: SourcePosition, photoFingerprints: [String]?) -> SourceRequest {
            SourceRequest(
                search: search, broad: query.broad, filters: filters, excludedFolderIDs: offline,
                photoFingerprints: photoFingerprints, sort: sort, limit: query.limit, position: position
            )
        }

        let videoRequest = request(query.filters, cursor.video, photoFingerprints: nil)
        async let videoPage = query.filters.supportsVideos
            ? videos.page(query.media.includesVideos ? videoRequest : videoRequest.countingOnly())
            : SourcePage()

        var photoPage = SourcePage()
        if let photos, query.filters.supportsPhotos {
            let filters = try await photoFilters(query.filters)
            let people = query.filters.people
            let fingerprints = people.isEmpty ? nil : try await backgroundVideos.photoFingerprints(forPeople: people)
            let photoRequest = request(filters, cursor.photo, photoFingerprints: fingerprints)
            photoPage = try await photos.page(query.media.includesPhotos ? photoRequest : photoRequest.countingOnly())
        }
        return Self.assemble(query, sort: sort, cursor: cursor, videoPage: try await videoPage, photoPage: photoPage)
    }

    private static func assemble(
        _ query: CollectionQuery, sort: CollectionSort, cursor: CollectionCursor, videoPage: SourcePage, photoPage: SourcePage
    ) -> CollectionPage {
        let merged = CollectionMerge.merge(
            videos: videoPage.items, photos: photoPage.items, limit: query.limit, sort: sort, cursor: cursor
        )
        let video = advance(
            cursor.video, page: videoPage, consumed: merged.videosConsumed, limit: query.limit, sort: sort,
            isEnabled: query.media.includesVideos && query.filters.supportsVideos
        )
        let photo = advance(
            cursor.photo, page: photoPage, consumed: merged.photosConsumed, limit: query.limit, sort: sort,
            isEnabled: query.media.includesPhotos && query.filters.supportsPhotos
        )
        return CollectionPage(
            items: merged.items,
            videoTotal: query.media.includesVideos ? videoPage.total : 0,
            photoTotal: query.media.includesPhotos ? photoPage.total : 0,
            videoMatches: videoPage.total,
            photoMatches: photoPage.total,
            nextCursor: video.isExhausted && photo.isExhausted
                ? nil
                : CollectionCursor(video: video.position, photo: photo.position)
        )
    }

    private static func advance(
        _ position: SourcePosition, page: SourcePage, consumed: Int, limit: Int, sort: CollectionSort, isEnabled: Bool
    ) -> (position: SourcePosition, isExhausted: Bool) {
        if sort == .relevance {
            let offset = position.offset + consumed
            return (SourcePosition(offset: offset), !isEnabled || offset >= page.total)
        }
        let anchor = consumed > 0 ? RowAnchor(page.items[consumed - 1]) : position.anchor
        let isExhausted = !isEnabled || (page.items.count < limit && consumed == page.items.count)
        return (SourcePosition(anchor: anchor), isExhausted)
    }

    private func photoFilters(_ filters: CollectionFilters) async throws -> CollectionFilters {
        guard let folderID = filters.folderID, let path = try await backgroundVideos.folderPath(for: folderID) else {
            return filters
        }
        var translated = filters
        translated.folderID = FolderIdentity.derivedID(forPath: path)
        return translated
    }

    private func offlineFolderIDs() async throws -> [String] {
        let table = mounts()
        return try await backgroundVideos.folders().filter { table.state(ofPath: $0.path) == .offline }.map(\.folderID)
    }

    public func count(_ query: CollectionQuery) async throws -> Int {
        var query = query
        query.limit = 0
        return try await page(query).total
    }

    public func facets() async throws -> LibraryFacets {
        async let prepared: Void = backgroundVideos.prepareFacets()
        let photoFacets = try await backgroundPhotos?.facets()
        try await prepared
        return try await backgroundVideos.facets(photos: photoFacets)
    }

    public func detail(_ id: MediaID) async throws -> MediaDetail? {
        guard id.media == .photo else { return try await videos.detail(id.fingerprint) }
        guard let photos, var detail = try await photos.detail(id.fingerprint) else { return nil }
        detail.people = try await videos.people(inFile: id.fingerprint)
        return detail
    }

    public func people() async throws -> [PersonSummary] {
        let hiddenPhotos = try await backgroundPhotos?.hiddenFingerprints() ?? []
        return try await backgroundVideos.people(hiddenPhotos: hiddenPhotos).map { person in
            var person = person
            person.coverCropPath = person.coverCropPath.map(home.reanchored)
            return person
        }
    }

    public func mapSnapshot(in viewport: MapViewport) async throws -> MapSnapshot {
        let bounds = viewport.visibleBounds
        async let videoPoints = backgroundVideos.points(in: bounds)
        async let photoPoints = backgroundPhotos?.points(in: bounds)
        return MapClustering.cluster(try await videoPoints + (try await photoPoints ?? []), in: viewport)
    }

    public func mapPoints() async throws -> [MapPoint] {
        try await backgroundVideos.points() + (try await backgroundPhotos?.points() ?? [])
    }

    public func mapTotals() async throws -> MapTotals {
        let points = try await mapPoints()
        let locatedFiles = points.count { $0.id.media == .video }
        return MapTotals(
            totalFiles: try await backgroundVideos.total(),
            locatedFiles: locatedFiles,
            totalPhotos: try await backgroundPhotos?.total() ?? 0,
            locatedPhotos: points.count - locatedFiles,
            bounds: MapBounds.enclosing(points.map(\.coordinate))
        )
    }

    public func revision() async throws -> [Int] {
        try await videos.revision() + (try await photos?.revision() ?? [])
    }

    public func dropCachedResults() async {
        await videos.dropCachedResults()
        await backgroundVideos.dropCachedResults()
        await photos?.dropCachedResults()
        await backgroundPhotos?.dropCachedResults()
    }
}
