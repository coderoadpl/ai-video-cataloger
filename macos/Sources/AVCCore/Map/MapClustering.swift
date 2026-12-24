import Foundation

public struct MapPoint: Sendable, Hashable {
    public let id: MediaID
    public let coordinate: Coordinate
}

public struct MapCluster: Sendable, Hashable, Identifiable {
    public struct Cell: Sendable, Hashable {
        let x: Int
        let y: Int

        init(containing point: WorldPoint, worldSize: Double) {
            x = Int((point.x * worldSize / MapViewport.cellSize).rounded(.down))
            y = Int((point.y * worldSize / MapViewport.cellSize).rounded(.down))
        }
    }

    public let id: Cell
    public let center: WorldPoint
    public let bounds: MapBounds
    public let count: Int
    public let sample: MediaID
}

public struct MapSnapshot: Sendable {
    public let clusters: [MapCluster]
    public let pointsInView: Int
}

public struct MapFile: Sendable, Hashable, Identifiable {
    public let id: MediaID
    public let displayName: String
    public let capturedAt: String?
    public let isMissing: Bool
    public let artwork: ArtworkReference

    static func newestFirst(_ left: MapFile, _ right: MapFile) -> Bool {
        switch (left.capturedAt, right.capturedAt) {
        case (nil, _?): false
        case (_?, nil): true
        case (let leftDate, let rightDate) where leftDate != rightDate: (leftDate ?? "") > (rightDate ?? "")
        default: (left.displayName, left.id.fingerprint) < (right.displayName, right.id.fingerprint)
        }
    }
}

public struct MapTotals: Sendable, Hashable {
    public let totalFiles: Int
    public let locatedFiles: Int
    public let totalPhotos: Int
    public let locatedPhotos: Int
    public let bounds: MapBounds?
}

enum MapClustering {
    private struct Accumulator {
        var sumX = 0.0
        var sumY = 0.0
        var south: Double
        var north: Double
        var west: Double
        var east: Double
        var count = 0
        let sample: MediaID
    }

    static func cluster(_ points: [MapPoint], in viewport: MapViewport) -> MapSnapshot {
        let world = viewport.worldSize
        let cells = viewport.visibleCells
        var groups: [MapCluster.Cell: Accumulator] = [:]
        var inView = 0
        for point in points {
            let projected = WebMercator.project(point.coordinate)
            let cell = MapCluster.Cell(containing: projected, worldSize: world)
            guard cells.x.contains(cell.x), cells.y.contains(cell.y) else { continue }
            inView += 1
            let (latitude, longitude) = (point.coordinate.latitude, point.coordinate.longitude)
            var group = groups[cell] ?? Accumulator(
                south: latitude, north: latitude, west: longitude, east: longitude, sample: point.id
            )
            group.sumX += projected.x
            group.sumY += projected.y
            group.south = min(group.south, latitude)
            group.north = max(group.north, latitude)
            group.west = min(group.west, longitude)
            group.east = max(group.east, longitude)
            group.count += 1
            groups[cell] = group
        }
        let clusters = groups.map { cell, group in
            MapCluster(
                id: cell,
                center: WorldPoint(x: group.sumX / Double(group.count), y: group.sumY / Double(group.count)),
                bounds: MapBounds(south: group.south, west: group.west, north: group.north, east: group.east),
                count: group.count,
                sample: group.sample
            )
        }
        .sorted { ($0.id.y, $0.id.x) < ($1.id.y, $1.id.x) }
        return MapSnapshot(clusters: clusters, pointsInView: inView)
    }
}

struct LocationQueries {
    private static let located = """
    hidden_at IS NULL AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
      AND NOT (ABS(gps_lat) < 0.000001 AND ABS(gps_lon) < 0.000001)
    """
    private static let inside = "\(located) AND gps_lat BETWEEN $south AND $north AND gps_lon BETWEEN $west AND $east"

    let database: CatalogDatabase
    let media: MediaKind

    private var table: String { media == .video ? "files" : "photos" }
    private var order: String { media == .video ? "file_name" : "fingerprint" }

    func points() throws -> [MapPoint] {
        try database.reader.query(
            "SELECT fingerprint, gps_lat, gps_lon FROM \(table) WHERE \(Self.located) ORDER BY \(order)", [:], point
        )
    }

    func points(in bounds: MapBounds) throws -> [MapPoint] {
        try database.reader.query(
            "SELECT fingerprint, gps_lat, gps_lon FROM \(table) WHERE \(Self.inside)", Self.parameters(bounds), point
        )
    }

    func videos(in bounds: MapBounds) throws -> [MapFile] {
        try database.reader.query(
            """
            SELECT f.fingerprint, f.file_name, NULLIF(sd.final_name, ''), f.captured_at, f.missing_at,
              fo.folder_id, fo.current_path, fo.display_name
            FROM files f JOIN folders fo ON fo.folder_id = f.folder_id
            LEFT JOIN search_documents sd ON sd.fingerprint = f.fingerprint
            WHERE \(Self.inside)
            """,
            Self.parameters(bounds)
        ) { row in
            let (fileName, finalName) = (row.string(1), row.optionalString(2))
            return MapFile(
                id: MediaID(media: .video, fingerprint: row.string(0)),
                displayName: finalName ?? fileName,
                capturedAt: row.optionalString(3),
                isMissing: !row.isNull(4),
                artwork: .video(folder: VideoQueries.folder(row, from: 5), fileName: fileName, finalName: finalName)
            )
        }
    }

    func photos(in bounds: MapBounds) throws -> [MapFile] {
        try database.reader.query(
            """
            SELECT fingerprint, file_name, current_path, captured_at, missing_at, thumb_state = 'done', proxy_state = 'done'
            FROM photos WHERE \(Self.inside)
            """,
            Self.parameters(bounds)
        ) { row in
            let fingerprint = row.string(0)
            return MapFile(
                id: MediaID(media: .photo, fingerprint: fingerprint),
                displayName: row.string(1),
                capturedAt: row.optionalString(3),
                isMissing: !row.isNull(4),
                artwork: .photo(
                    fingerprint: fingerprint,
                    originalPath: row.string(2).precomposedStringWithCanonicalMapping,
                    hasThumbnail: row.int(5) == 1,
                    hasProxy: row.int(6) == 1
                )
            )
        }
    }

    private static func parameters(_ bounds: MapBounds) -> [String: SQLiteValue] {
        [
            "$south": .real(bounds.south), "$north": .real(bounds.north),
            "$west": .real(bounds.west), "$east": .real(bounds.east),
        ]
    }

    func total() throws -> Int {
        try database.cachedCount("SELECT COUNT(*) FROM \(table) WHERE hidden_at IS NULL", [:])
    }

    private func point(_ row: borrowing SQLiteRow) -> MapPoint {
        MapPoint(
            id: MediaID(media: media, fingerprint: row.string(0)),
            coordinate: Coordinate(latitude: row.double(1), longitude: row.double(2))
        )
    }
}
