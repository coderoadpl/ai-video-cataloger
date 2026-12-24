import Foundation

public struct MapPoint: Sendable, Hashable {
    public let id: MediaID
    public let coordinate: Coordinate
}

public struct MapCluster: Sendable, Hashable, Identifiable {
    public struct Cell: Sendable, Hashable {
        let x: Int
        let y: Int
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
            let cell = MapCluster.Cell(
                x: Int((projected.x * world / MapViewport.cellSize).rounded(.down)),
                y: Int((projected.y * world / MapViewport.cellSize).rounded(.down))
            )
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
            """
            SELECT fingerprint, gps_lat, gps_lon FROM \(table)
            WHERE \(Self.located) AND gps_lat BETWEEN $south AND $north AND gps_lon BETWEEN $west AND $east
            """,
            ["$south": .real(bounds.south), "$north": .real(bounds.north), "$west": .real(bounds.west), "$east": .real(bounds.east)],
            point
        )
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
