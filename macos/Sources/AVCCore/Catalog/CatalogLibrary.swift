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
        let request = try await request(for: query)
        let cursor = cursor ?? CollectionCursor()
        let videoRequest = request.at(cursor.video)
        async let videoPage = query.filters.supportsVideos
            ? videos.page(query.media.includesVideos ? videoRequest : videoRequest.countingOnly())
            : SourcePage()

        var photoPage = SourcePage()
        if let photos, query.filters.supportsPhotos {
            let photoRequest = try await photoRequest(from: request).at(cursor.photo)
            photoPage = try await photos.page(query.media.includesPhotos ? photoRequest : photoRequest.countingOnly())
        }
        return Self.assemble(query, sort: request.sort, cursor: cursor, videoPage: try await videoPage, photoPage: photoPage)
    }

    public func identifiers(matching query: CollectionQuery) async throws -> [MediaID] {
        let request = try await request(for: query)
        async let videoFingerprints = query.media.includesVideos && query.filters.supportsVideos
            ? backgroundVideos.fingerprints(matching: request)
            : []
        var photoFingerprints: [String] = []
        if let backgroundPhotos, query.media.includesPhotos, query.filters.supportsPhotos {
            photoFingerprints = try await backgroundPhotos.fingerprints(matching: photoRequest(from: request))
        }
        return try await videoFingerprints.map { MediaID(media: .video, fingerprint: $0) }
            + photoFingerprints.map { MediaID(media: .photo, fingerprint: $0) }
    }

    private func request(for query: CollectionQuery) async throws -> SourceRequest {
        let sort = query.resolvedSort
        guard sort != .relevance || query.text != nil else { throw CatalogError.relevanceRequiresQuery }
        return SourceRequest(
            search: try query.text.map(ParsedSearch.init),
            broad: query.broad,
            filters: query.filters,
            excludedFolderIDs: query.filters.hideUnavailable ? try await offlineFolderIDs() : [],
            sort: sort,
            limit: query.limit
        )
    }

    private func photoRequest(from request: SourceRequest) async throws -> SourceRequest {
        var request = request
        let people = request.filters.people
        request.filters = try await photoFilters(request.filters)
        request.photoFingerprints = people.isEmpty ? nil : try await backgroundVideos.photoFingerprints(forPeople: people)
        return request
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

    public func mapFiles(in bounds: MapBounds) async throws -> [MapFile] {
        async let videoFiles = backgroundVideos.files(in: bounds)
        async let photoFiles = backgroundPhotos?.files(in: bounds)
        return (try await videoFiles + (try await photoFiles ?? [])).sorted(by: MapFile.newestFirst)
    }

    public func totals(of ids: some Collection<MediaID> & Sendable) async throws -> FileTotals {
        async let videoTotals = backgroundVideos.totals(of: Self.fingerprints(ids, .video))
        async let photoTotals = backgroundPhotos?.totals(of: Self.fingerprints(ids, .photo))
        return try await videoTotals + (try await photoTotals ?? FileTotals())
    }

    public func originals(of ids: some Collection<MediaID> & Sendable) async throws -> [OriginalFile] {
        async let videoFiles = backgroundVideos.originals(of: Self.fingerprints(ids, .video))
        async let photoFiles = backgroundPhotos?.originals(of: Self.fingerprints(ids, .photo))
        return try await videoFiles + (try await photoFiles ?? [])
    }

    private static func fingerprints(_ ids: some Collection<MediaID>, _ media: MediaKind) -> [String] {
        ids.filter { $0.media == media }.map(\.fingerprint)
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
