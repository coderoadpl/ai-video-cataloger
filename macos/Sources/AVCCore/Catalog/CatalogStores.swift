import Foundation

actor VideoStore {
    private let queue: DispatchSerialQueue
    private let connection: CatalogConnection

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var queries: VideoQueries { get throws { VideoQueries(database: try connection.current()) } }
    private var locations: LocationQueries {
        get throws { LocationQueries(database: try connection.current(), media: .video) }
    }
    private var selected: SelectionQueries {
        get throws { SelectionQueries(database: try connection.current(), media: .video) }
    }

    init(source: CatalogSource, label: String) {
        queue = DispatchSerialQueue(label: "avc.catalog.\(label)", qos: .userInitiated)
        connection = CatalogConnection(source: source)
    }

    private func read<Value>(_ body: (VideoQueries) throws -> Value) throws -> Value {
        let queries = try queries
        return try queries.database.reader.snapshot { try body(queries) }
    }

    func page(_ request: SourceRequest) throws -> SourcePage { try read { try $0.collectionPage(request) } }
    func fingerprints(matching request: SourceRequest) throws -> [String] { try read { try $0.fingerprints(matching: request) } }
    func facets(photos: PhotoFacets?) throws -> LibraryFacets { try read { try $0.facets(photos: photos) } }
    func prepareFacets() throws { _ = try read { try $0.videoFacets() } }
    func detail(_ fingerprint: String) throws -> MediaDetail? { try read { try $0.detail(fingerprint) } }
    func people(hiddenPhotos: [String]) throws -> [PersonSummary] { try queries.people(hiddenPhotos: hiddenPhotos) }
    func people(inFile fingerprint: String) throws -> [FilePerson] { try queries.people(inFile: fingerprint) }
    func folders() throws -> [FolderReference] { try queries.folders() }
    func folderPath(for folderID: String) throws -> String? { try queries.folderPath(for: folderID) }
    func photoFingerprints(forPeople people: [String]) throws -> [String] { try queries.photoFingerprints(forPeople: people) }
    func points() throws -> [MapPoint] { try locations.points() }
    func points(in bounds: MapBounds) throws -> [MapPoint] { try locations.points(in: bounds) }
    func files(in bounds: MapBounds) throws -> [MapFile] { try locations.videos(in: bounds) }
    func totals(of fingerprints: [String]) throws -> FileTotals { try selected.totals(of: fingerprints) }
    func originals(of fingerprints: [String]) throws -> [OriginalFile] { try selected.originals(of: fingerprints) }
    func total() throws -> Int { try locations.total() }
    func dropCachedResults() { connection.dropCachedResults() }
}

actor PhotoStore {
    private let queue: DispatchSerialQueue
    private let connection: CatalogConnection

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    init(source: CatalogSource, label: String) {
        queue = DispatchSerialQueue(label: "avc.photos.\(label)", qos: .userInitiated)
        connection = CatalogConnection(source: source)
    }

    private func read<Value>(_ query: String = #function, _ body: (PhotoQueries) throws -> Value) throws -> Value {
        try connection.recording(query) { database in
            try database.reader.snapshot { try body(PhotoQueries(database: database)) }
        }
    }

    private func locate<Value>(_ query: String = #function, _ body: (LocationQueries) throws -> Value) throws -> Value {
        try connection.recording(query) { try body(LocationQueries(database: $0, media: .photo)) }
    }

    private func select<Value>(_ query: String = #function, _ body: (SelectionQueries) throws -> Value) throws -> Value {
        try connection.recording(query) { try body(SelectionQueries(database: $0, media: .photo)) }
    }

    func page(_ request: SourceRequest) throws -> SourcePage { try read { try $0.collectionPage(request) } }
    func fingerprints(matching request: SourceRequest) throws -> [String] { try read { try $0.fingerprints(matching: request) } }
    func hiddenFingerprints() throws -> [String] { try read { try $0.hiddenFingerprints() } }
    func folders() throws -> [FolderReference] { try read { try $0.folders() } }
    func folderPaths() throws -> [String] { try read { try $0.folderPaths() } }
    func facets() throws -> PhotoFacets { try read { try $0.facets() } }
    func detail(_ fingerprint: String) throws -> MediaDetail? { try read { try $0.detail(fingerprint) } }
    func points() throws -> [MapPoint] { try locate { try $0.points() } }
    func points(in bounds: MapBounds) throws -> [MapPoint] { try locate { try $0.points(in: bounds) } }
    func files(in bounds: MapBounds) throws -> [MapFile] { try locate { try $0.photos(in: bounds) } }
    func totals(of fingerprints: [String]) throws -> FileTotals { try select { try $0.totals(of: fingerprints) } }
    func originals(of fingerprints: [String]) throws -> [OriginalFile] { try select { try $0.originals(of: fingerprints) } }
    func total() throws -> Int { try locate { try $0.total() } }
    func dropCachedResults() { connection.dropCachedResults() }
}
