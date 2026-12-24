import Foundation

public struct MapViewport: Sendable, Hashable {
    public static let scaleRange = 1.0...4096.0
    static let cellSize = 56.0
    static let overscan = 64.0

    public var center: WorldPoint
    public private(set) var scale: Double
    public var width: Double
    public var height: Double

    public init(center: WorldPoint = WorldPoint(x: 0.5, y: 0.5), scale: Double = 1, width: Double, height: Double) {
        self.center = center
        self.scale = min(max(scale, Self.scaleRange.lowerBound), Self.scaleRange.upperBound)
        self.width = width
        self.height = height
    }

    public var worldSize: Double { scale * min(width, height) }

    public func screenPoint(_ point: WorldPoint) -> (x: Double, y: Double) {
        ((point.x - center.x) * worldSize + width / 2, (point.y - center.y) * worldSize + height / 2)
    }

    public mutating func pan(x: Double, y: Double) {
        center.x = min(max(center.x - x / worldSize, 0), 1)
        center.y = min(max(center.y - y / worldSize, 0), 1)
    }

    public mutating func zoom(by factor: Double, x: Double, y: Double) {
        let anchor = WorldPoint(
            x: center.x + (x - width / 2) / worldSize,
            y: center.y + (y - height / 2) / worldSize
        )
        scale = min(max(scale * factor, Self.scaleRange.lowerBound), Self.scaleRange.upperBound)
        center = WorldPoint(
            x: min(max(anchor.x - (x - width / 2) / worldSize, 0), 1),
            y: min(max(anchor.y - (y - height / 2) / worldSize, 0), 1)
        )
    }

    public mutating func fit(_ bounds: MapBounds, maximumScale: Double = 64) {
        let northWest = WebMercator.project(Coordinate(latitude: bounds.north, longitude: bounds.west))
        let southEast = WebMercator.project(Coordinate(latitude: bounds.south, longitude: bounds.east))
        center = WorldPoint(x: (northWest.x + southEast.x) / 2, y: (northWest.y + southEast.y) / 2)
        let span = max((southEast.x - northWest.x) / width, (southEast.y - northWest.y) / height) * min(width, height)
        let fitted = span > 0 ? 0.8 / span : maximumScale
        scale = min(max(fitted, Self.scaleRange.lowerBound), maximumScale)
    }

    public func canSplit(_ cluster: MapCluster) -> Bool {
        guard cluster.count > 1, scale < Self.scaleRange.upperBound else { return false }
        let closest = Self.scaleRange.upperBound * min(width, height)
        let corners = [
            Coordinate(latitude: cluster.bounds.north, longitude: cluster.bounds.west),
            Coordinate(latitude: cluster.bounds.south, longitude: cluster.bounds.east),
        ]
        return Set(corners.map { MapCluster.Cell(containing: WebMercator.project($0), worldSize: closest) }).count > 1
    }

    struct CellRange {
        let x: ClosedRange<Int>
        let y: ClosedRange<Int>
    }

    var visibleCells: CellRange {
        CellRange(
            x: Self.cells(center: center.x, length: width, world: worldSize),
            y: Self.cells(center: center.y, length: height, world: worldSize)
        )
    }

    var visibleBounds: MapBounds {
        let cells = visibleCells
        func world(_ cell: Int) -> Double { min(max(Double(cell) * Self.cellSize / worldSize, 0), 1) }
        let northWest = WorldPoint(x: world(cells.x.lowerBound), y: world(cells.y.lowerBound))
        let southEast = WorldPoint(x: world(cells.x.upperBound + 1), y: world(cells.y.upperBound + 1))
        return MapBounds(
            south: southEast.y >= 1 ? -90 : WebMercator.unproject(southEast).latitude,
            west: WebMercator.unproject(northWest).longitude,
            north: northWest.y <= 0 ? 90 : WebMercator.unproject(northWest).latitude,
            east: WebMercator.unproject(southEast).longitude
        )
    }

    private static func cells(center: Double, length: Double, world: Double) -> ClosedRange<Int> {
        let start = center * world - length / 2 - overscan
        let end = center * world + length / 2 + overscan
        return Int((start / cellSize).rounded(.down))...Int((end / cellSize).rounded(.down))
    }
}

public struct MapBounds: Sendable, Hashable {
    public let south: Double
    public let west: Double
    public let north: Double
    public let east: Double

    public init(south: Double, west: Double, north: Double, east: Double) {
        self.south = south
        self.west = west
        self.north = north
        self.east = east
    }

    static func enclosing(_ coordinates: [Coordinate]) -> MapBounds? {
        guard let first = coordinates.first else { return nil }
        var (south, north) = (first.latitude, first.latitude)
        var (west, east) = (first.longitude, first.longitude)
        for coordinate in coordinates {
            south = min(south, coordinate.latitude)
            north = max(north, coordinate.latitude)
            west = min(west, coordinate.longitude)
            east = max(east, coordinate.longitude)
        }
        return MapBounds(south: south, west: west, north: north, east: east)
    }
}
