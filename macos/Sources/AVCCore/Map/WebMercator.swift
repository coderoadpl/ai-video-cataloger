import Foundation

public struct WorldPoint: Sendable, Hashable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public enum WebMercator {
    public static let maximumLatitude = 85.05112878

    public static func project(_ coordinate: Coordinate) -> WorldPoint {
        let latitude = min(max(coordinate.latitude, -maximumLatitude), maximumLatitude) * .pi / 180
        return WorldPoint(
            x: (coordinate.longitude + 180) / 360,
            y: 0.5 - log(tan(.pi / 4 + latitude / 2)) / (2 * .pi)
        )
    }

    public static func unproject(_ point: WorldPoint) -> Coordinate {
        Coordinate(latitude: 180 / .pi * atan(sinh(.pi - 2 * .pi * point.y)), longitude: point.x * 360 - 180)
    }
}
