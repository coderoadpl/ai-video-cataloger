import AVCCore
import Testing

@Suite("Moving between map points")
struct MapNavigationTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    private func map(width: Double = 900) async throws -> (viewport: MapViewport, clusters: [MapCluster]) {
        let viewport = MapViewport(width: width, height: 900)
        let clusters = try await fixture.library().mapSnapshot(in: viewport).clusters
        try #require(clusters.count > 3)
        return (viewport, clusters)
    }

    @Test func nextAndPreviousReachEveryVisiblePoint() async throws {
        let (viewport, clusters) = try await map()
        for (step, order) in [(MapStep.next, clusters), (.previous, clusters.reversed())] {
            var current = try #require(order.first)
            for expected in order.dropFirst() {
                current = try #require(viewport.step(step, from: current.id, in: clusters))
                #expect(current == expected)
            }
            #expect(viewport.step(step, from: current.id, in: clusters) == current)
        }
    }

    @Test func upAndDownMoveTowardsThatEdgeAndStopThere() async throws {
        let (viewport, clusters) = try await map()
        for start in clusters {
            let above = try #require(viewport.step(.up, from: start.id, in: clusters))
            let below = try #require(viewport.step(.down, from: start.id, in: clusters))
            #expect(above == start || above.center.y < start.center.y)
            #expect(below == start || below.center.y > start.center.y)
        }
        #expect(viewport.step(.up, from: clusters.first?.id, in: clusters) == clusters.first)
        #expect(viewport.step(.down, from: clusters.last?.id, in: clusters) == clusters.last)
    }

    @Test(arguments: MapStep.allCases)
    func withoutACurrentPointTheOneNearestTheCentreComesFirst(_ step: MapStep) async throws {
        let (viewport, clusters) = try await map()
        let target = try #require(clusters.last)
        let centred = MapViewport(center: target.center, width: viewport.width, height: viewport.height)
        #expect(centred.step(step, from: nil, in: clusters) == target)
        #expect(centred.step(step, from: nil, in: []) == nil)
    }

    @Test func pointsOutsideTheWindowAreSkipped() async throws {
        let (viewport, clusters) = try await map()
        let first = try #require(clusters.first)
        let close = MapViewport(center: first.center, scale: 64, width: viewport.width, height: viewport.height)
        #expect(close.visible(clusters) == [first])
        #expect(close.step(.next, from: first.id, in: clusters) == first)
        #expect(close.step(.next, from: clusters.last?.id, in: clusters) == first)
    }
}
