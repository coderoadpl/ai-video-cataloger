import Foundation

actor VideoStore {
    private let queue: DispatchSerialQueue
    private let connection: CatalogConnection

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var queries: VideoQueries { get throws { VideoQueries(database: try connection.current()) } }
    private var locations: LocationQueries {
        get throws { LocationQueries(database: try connection.current(), media: .video) }
    }

    init(path: String, label: String) throws {
        queue = DispatchSerialQueue(label: "avc.catalog.\(label)", qos: .userInitiated)
        connection = try CatalogConnection(path: path, supportedVersion: CatalogSchema.catalogVersion)
    }

    private func read<Value>(_ body: (VideoQueries) throws -> Value) throws -> Value {
        let queries = try queries
        return try queries.database.reader.snapshot { try body(queries) }
    }

    func page(_ request: SourceRequest) throws -> SourcePage { try read { try $0.collectionPage(request) } }
    func facets(hiddenPhotos: [String]) throws -> LibraryFacets { try read { try $0.facets(hiddenPhotos: hiddenPhotos) } }
    func detail(_ fingerprint: String) throws -> MediaDetail? { try read { try $0.detail(fingerprint) } }
    func people(hiddenPhotos: [String]) throws -> [PersonSummary] { try queries.people(hiddenPhotos: hiddenPhotos) }
    func people(inFile fingerprint: String) throws -> [FilePerson] { try queries.people(inFile: fingerprint) }
    func folders() throws -> [FolderReference] { try queries.folders() }
    func folderPath(for folderID: String) throws -> String? { try queries.folderPath(for: folderID) }
    func photoFingerprints(forPeople people: [String]) throws -> [String] { try queries.photoFingerprints(forPeople: people) }
    func points() throws -> [MapPoint] { try locations.points() }
    func points(in bounds: MapBounds) throws -> [MapPoint] { try locations.points(in: bounds) }
    func total() throws -> Int { try locations.total() }
    func dropCachedCounts() { connection.dropCachedCounts() }
    func revision() throws -> [Int] { try connection.revision() }
}

actor PhotoStore {
    private let queue: DispatchSerialQueue
    private let connection: CatalogConnection

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var queries: PhotoQueries { get throws { PhotoQueries(database: try connection.current()) } }
    private var locations: LocationQueries {
        get throws { LocationQueries(database: try connection.current(), media: .photo) }
    }

    init(path: String, label: String) throws {
        queue = DispatchSerialQueue(label: "avc.photos.\(label)", qos: .userInitiated)
        connection = try CatalogConnection(path: path, supportedVersion: CatalogSchema.photosVersion)
    }

    private func read<Value>(_ body: (PhotoQueries) throws -> Value) throws -> Value {
        let queries = try queries
        return try queries.database.reader.snapshot { try body(queries) }
    }

    func page(_ request: SourceRequest) throws -> SourcePage { try read { try $0.collectionPage(request) } }
    func hiddenFingerprints() throws -> [String] { try queries.hiddenFingerprints() }
    func facets() throws -> PhotoFacets { try read { try $0.facets() } }
    func detail(_ fingerprint: String) throws -> MediaDetail? { try read { try $0.detail(fingerprint) } }
    func points() throws -> [MapPoint] { try locations.points() }
    func points(in bounds: MapBounds) throws -> [MapPoint] { try locations.points(in: bounds) }
    func total() throws -> Int { try locations.total() }
    func dropCachedCounts() { connection.dropCachedCounts() }
    func revision() throws -> [Int] { try connection.revision() }
}
