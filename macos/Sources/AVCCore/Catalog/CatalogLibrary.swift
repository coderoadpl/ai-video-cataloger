import Foundation

public final class CatalogLibrary: Sendable {
    public let home: CatalogHome
    public let artwork: ArtworkResolver
    private let videoSource: CatalogSource
    let photoSource: CatalogSource
    private let videos: VideoStore
    private let photos: PhotoStore
    private let backgroundVideos: VideoStore
    private let backgroundPhotos: PhotoStore
    private let mounts: @Sendable () -> MountTable

    public init(home: CatalogHome, mounts: @escaping @Sendable () -> MountTable = MountTable.current) async throws {
        self.home = home
        self.mounts = mounts
        artwork = ArtworkResolver(home: home, mounts: mounts)
        videoSource = CatalogSource(path: home.catalogDatabase, supportedVersion: CatalogSchema.catalogVersion)
        photoSource = CatalogSource(path: home.photosDatabase, supportedVersion: CatalogSchema.photosVersion, isOptional: true)
        videos = VideoStore(source: videoSource, label: "interactive")
        backgroundVideos = VideoStore(source: videoSource, label: "background")
        photos = PhotoStore(source: photoSource, label: "interactive")
        backgroundPhotos = PhotoStore(source: photoSource, label: "background")
        async let openedVideos: Void = videoSource.open()
        async let openedPhotos: Void = photoSource.openIfPresent()
        try await openedVideos
        try await openedPhotos
    }

    public var status: CatalogStatus {
        let (video, photo) = (videoSource.published, photoSource.published)
        return CatalogStatus(
            revision: [video.generation, photo.generation], hasPhotos: photo.clone != nil && photo.queryFailure == nil,
            catalogFailure: video.failure, photosFailure: photo.failure
        )
    }

    @discardableResult
    public func refresh(immediately: Bool = false, bypassDebounce: Bool = false) async -> CatalogStatus {
        if immediately { photoSource.forgetQueryFailures() }
        async let videos: Void = videoSource.refresh(immediately: immediately, bypassDebounce: bypassDebounce)
        async let photos: Void = photoSource.refresh(immediately: immediately, bypassDebounce: bypassDebounce)
        _ = await (videos, photos)
        return status
    }

    private func reading<Value: Sendable>(
        _ store: PhotoStore, _ read: @Sendable (PhotoStore) async throws -> Value
    ) async throws -> Value? {
        do {
            return try await read(store)
        } catch CatalogError.databaseMissing {
            return nil
        } catch let error as CatalogError {
            guard case .sqlite = error else { throw error }
            return nil
        }
    }

    package func folderPaths() async throws -> (videos: [String], photos: [String]) {
        try await (backgroundVideos.folders().map(\.path), backgroundPhotos.folderPaths())
    }

    public func page(_ query: CollectionQuery, after cursor: CollectionCursor? = nil) async throws -> CollectionPage {
        let table = query.filters.hideUnavailable ? mounts() : nil
        let request = try await request(for: query, mounts: table)
        let cursor = cursor ?? CollectionCursor()
        let videoRequest = request.at(cursor.video)
        async let videoPage = query.filters.supportsVideos
            ? videos.page(query.media.includesVideos ? videoRequest : videoRequest.countingOnly())
            : SourcePage()

        var photoPage = SourcePage()
        if query.filters.supportsPhotos, let prepared = try await photoRequest(from: request, mounts: table) {
            let photoRequest = prepared.at(cursor.photo)
            photoPage = try await reading(photos) {
                try await $0.page(query.media.includesPhotos ? photoRequest : photoRequest.countingOnly())
            } ?? SourcePage()
        }
        return Self.assemble(query, sort: request.sort, cursor: cursor, videoPage: try await videoPage, photoPage: photoPage)
    }

    public func identifiers(matching query: CollectionQuery) async throws -> [MediaID] {
        let table = query.filters.hideUnavailable ? mounts() : nil
        let request = try await request(for: query, mounts: table)
        async let videoFingerprints = query.media.includesVideos && query.filters.supportsVideos
            ? backgroundVideos.fingerprints(matching: request)
            : []
        var photoFingerprints: [String] = []
        if query.media.includesPhotos, query.filters.supportsPhotos,
           let photoRequest = try await photoRequest(from: request, mounts: table) {
            photoFingerprints = try await reading(backgroundPhotos) { try await $0.fingerprints(matching: photoRequest) } ?? []
        }
        return try await videoFingerprints.map { MediaID(media: .video, fingerprint: $0) }
            + photoFingerprints.map { MediaID(media: .photo, fingerprint: $0) }
    }

    private func request(for query: CollectionQuery, mounts table: MountTable?) async throws -> SourceRequest {
        let sort = query.resolvedSort
        guard sort != .relevance || query.text != nil else { throw CatalogError.relevanceRequiresQuery }
        let excludedFolderIDs = if let table, query.filters.supportsVideos {
            Self.offlineFolderIDs(in: try await backgroundVideos.folders(), mounts: table)
        } else {
            [String]()
        }
        return SourceRequest(
            search: try query.text.map(ParsedSearch.init),
            broad: query.broad,
            filters: query.filters,
            excludedFolderIDs: excludedFolderIDs,
            sort: sort,
            limit: query.limit
        )
    }

    private func photoRequest(from request: SourceRequest, mounts table: MountTable?) async throws -> SourceRequest? {
        var request = request
        let people = request.filters.people
        request.filters = try await photoFilters(request.filters)
        if let table {
            guard let folders = try await reading(backgroundPhotos, { try await $0.folders() }) else { return nil }
            request.excludedFolderIDs = Self.offlineFolderIDs(in: folders, mounts: table)
        }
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

    private static func offlineFolderIDs(in folders: [FolderReference], mounts table: MountTable) -> [String] {
        folders.filter { table.state(ofPath: $0.path) == .offline }.map(\.folderID).sorted()
    }

    public func count(_ query: CollectionQuery) async throws -> Int {
        var query = query
        query.limit = 0
        return try await page(query).total
    }

    public func facets() async throws -> LibraryFacets {
        async let prepared: Void = backgroundVideos.prepareFacets()
        let photoFacets = try await reading(backgroundPhotos) { try await $0.facets() }
        try await prepared
        return try await backgroundVideos.facets(photos: photoFacets)
    }

    public func detail(_ id: MediaID) async throws -> MediaDetail? {
        guard id.media == .photo else { return try await videos.detail(id.fingerprint) }
        guard var detail = try await reading(photos, { try await $0.detail(id.fingerprint) }).flatMap(\.self) else {
            return nil
        }
        detail.people = try await videos.people(inFile: id.fingerprint)
        return detail
    }

    public func people() async throws -> [PersonSummary] {
        let hiddenPhotos = try await reading(backgroundPhotos) { try await $0.hiddenFingerprints() } ?? []
        return try await backgroundVideos.people(hiddenPhotos: hiddenPhotos).map { person in
            var person = person
            person.coverCropPath = person.coverCropPath.map(home.reanchored)
            return person
        }
    }

    public func mapSnapshot(in viewport: MapViewport) async throws -> MapSnapshot {
        let bounds = viewport.visibleBounds
        async let videoPoints = backgroundVideos.points(in: bounds)
        async let photoPoints = reading(backgroundPhotos) { try await $0.points(in: bounds) }
        return MapClustering.cluster(try await videoPoints + (try await photoPoints ?? []), in: viewport)
    }

    public func mapFiles(in bounds: MapBounds) async throws -> [MapFile] {
        async let videoFiles = backgroundVideos.files(in: bounds)
        async let photoFiles = reading(backgroundPhotos) { try await $0.files(in: bounds) }
        return (try await videoFiles + (try await photoFiles ?? [])).sorted(by: MapFile.newestFirst)
    }

    public func totals(of ids: some Collection<MediaID> & Sendable) async throws -> FileTotals {
        async let videoTotals = backgroundVideos.totals(of: Self.fingerprints(ids, .video))
        let photoFingerprints = Self.fingerprints(ids, .photo)
        async let photoTotals = reading(backgroundPhotos) { try await $0.totals(of: photoFingerprints) }
        return try await videoTotals + (try await photoTotals ?? FileTotals())
    }

    public func originals(of ids: some Collection<MediaID> & Sendable) async throws -> [OriginalFile] {
        async let videoFiles = backgroundVideos.originals(of: Self.fingerprints(ids, .video))
        let photoFingerprints = Self.fingerprints(ids, .photo)
        async let photoFiles = reading(backgroundPhotos) { try await $0.originals(of: photoFingerprints) }
        return try await videoFiles + (try await photoFiles ?? [])
    }

    private static func fingerprints(_ ids: some Collection<MediaID>, _ media: MediaKind) -> [String] {
        ids.filter { $0.media == media }.map(\.fingerprint)
    }

    public func mapPoints() async throws -> [MapPoint] {
        try await backgroundVideos.points() + (try await reading(backgroundPhotos) { try await $0.points() } ?? [])
    }

    public func mapTotals() async throws -> MapTotals {
        let points = try await mapPoints()
        let locatedFiles = points.count { $0.id.media == .video }
        return MapTotals(
            totalFiles: try await backgroundVideos.total(),
            locatedFiles: locatedFiles,
            totalPhotos: try await reading(backgroundPhotos) { try await $0.total() } ?? 0,
            locatedPhotos: points.count - locatedFiles,
            bounds: MapBounds.enclosing(points.map(\.coordinate))
        )
    }

    public func dropCachedResults() async {
        await videos.dropCachedResults()
        await backgroundVideos.dropCachedResults()
        await photos.dropCachedResults()
        await backgroundPhotos.dropCachedResults()
    }
}
