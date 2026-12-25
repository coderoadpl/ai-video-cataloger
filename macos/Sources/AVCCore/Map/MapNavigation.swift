import Foundation

public enum MapStep: Sendable, CaseIterable {
    case previous, next, up, down
}

extension MapViewport {
    public func cell(containing point: WorldPoint) -> MapCluster.ID {
        MapCluster.Cell(containing: point, worldSize: worldSize)
    }

    public func visible(_ clusters: [MapCluster]) -> [MapCluster] {
        clusters.filter { cluster in
            let point = screenPoint(cluster.center)
            return (0...width).contains(point.x) && (0...height).contains(point.y)
        }
    }

    public func step(_ step: MapStep, from current: MapCluster.ID?, in clusters: [MapCluster]) -> MapCluster? {
        let reachable = visible(clusters)
        guard let index = reachable.firstIndex(where: { $0.id == current }) else {
            return reachable.min { distance(to: $0) < distance(to: $1) }
        }
        let origin = reachable[index]
        switch step {
        case .previous: return reachable[max(index - 1, 0)]
        case .next: return reachable[min(index + 1, reachable.count - 1)]
        case .up:
            let above = reachable.filter { $0.id.y < origin.id.y }
            return Self.closest(to: origin, in: above, row: above.map(\.id.y).max()) ?? origin
        case .down:
            let below = reachable.filter { $0.id.y > origin.id.y }
            return Self.closest(to: origin, in: below, row: below.map(\.id.y).min()) ?? origin
        }
    }

    private func distance(to cluster: MapCluster) -> Double {
        hypot(cluster.center.x - center.x, cluster.center.y - center.y)
    }

    private static func closest(to origin: MapCluster, in clusters: [MapCluster], row: Int?) -> MapCluster? {
        clusters.filter { $0.id.y == row }.min { abs($0.center.x - origin.center.x) < abs($1.center.x - origin.center.x) }
    }
}
