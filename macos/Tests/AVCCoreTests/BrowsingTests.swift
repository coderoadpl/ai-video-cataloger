import AVCCore
import Foundation
import Testing

@Suite("Details, people and map")
struct BrowsingTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    @Test(arguments: MediaKind.allCases)
    func detailAgreesWithTheCollection(_ media: MediaKind) async throws {
        let library = try await fixture.library()
        var query = CollectionQuery()
        query.media = media == .video ? .video : .photo
        query.limit = 200
        for item in try await library.page(query).items {
            let detail = try #require(try await library.detail(item.id))
            #expect(detail.fileName == item.fileName)
            #expect(detail.capturedAt == item.capturedAt)
            #expect(detail.variants.count == item.variantCount)
            #expect(detail.selectedVariant?.tags.sorted() ?? [] == item.tags.sorted())
            #expect(detail.isMissing == item.isMissing)
            #expect(detail.isHidden == false)
        }
    }

    @Test func detailOfUnknownFile() async throws {
        let library = try await fixture.library()
        #expect(try await library.detail(MediaID(media: .video, fingerprint: "nope")) == nil)
        #expect(try await library.detail(MediaID(media: .photo, fingerprint: "nope")) == nil)
    }

    @Test func personFilterFindsFilesThatNameThePerson() async throws {
        let library = try await fixture.library()
        for person in try await library.people() {
            var query = CollectionQuery()
            query.filters.people = [person.personID]
            query.limit = 200
            let files = try await library.page(query)
            #expect((1...person.fileCount).contains(files.total))
            for item in files.items {
                #expect(try await library.detail(item.id)?.people.contains { $0.personID == person.personID } == true)
            }
        }
    }

    @Test func viewportQueryAgreesWithAllPoints() async throws {
        let library = try await fixture.library()
        let points = try await library.mapPoints()
        let world = try await library.mapSnapshot(in: MapViewport(width: 900, height: 900))
        #expect(world.pointsInView == points.count)
        #expect(world.clusters.reduce(0) { $0 + $1.count } == points.count)

        let target = try #require(points.first).coordinate
        let city = MapViewport(center: WebMercator.project(target), scale: 512, width: 900, height: 900)
        let near = try await library.mapSnapshot(in: city)
        let margin = 0.5
        let expectedAtLeast = points.count {
            abs($0.coordinate.latitude - target.latitude) < margin / 10 && abs($0.coordinate.longitude - target.longitude) < margin / 10
        }
        #expect(near.pointsInView >= max(1, expectedAtLeast))
        #expect(near.pointsInView < points.count)
    }

    @Test func zoomKeepsTheAnchorInPlace() {
        var viewport = MapViewport(center: WorldPoint(x: 0.4, y: 0.4), scale: 8, width: 1000, height: 600)
        let anchor = WorldPoint(x: 0.42, y: 0.41)
        let before = viewport.screenPoint(anchor)
        viewport.zoom(by: 2, x: before.x, y: before.y)
        let after = viewport.screenPoint(anchor)
        #expect(viewport.scale == 16)
        #expect(abs(before.x - after.x) < 0.001 && abs(before.y - after.y) < 0.001)
    }

    @Test func fitShowsTheWholeArea() {
        var viewport = MapViewport(width: 1000, height: 600)
        let bounds = MapBounds(south: 35, west: 10, north: 55, east: 140)
        viewport.fit(bounds)
        for (latitude, longitude) in [(35.0, 10.0), (55.0, 140.0)] {
            let point = viewport.screenPoint(WebMercator.project(Coordinate(latitude: latitude, longitude: longitude)))
            #expect((0...1000).contains(point.x) && (0...600).contains(point.y))
        }
    }

    @Test func folderTreeCollapsesSingleChildChains() throws {
        func facet(_ path: String, _ count: Int) -> FolderFacet {
            FolderFacet(folderId: path, displayName: path, currentPath: path, count: count, media: .video)
        }
        let tree = FolderNode.tree(from: [facet("/a/b/one", 2), facet("/a/b/two/deep", 3), facet("/a/b/one/inner", 4)])
        let root = try #require(tree.first)
        #expect(tree.count == 1)
        #expect(root.path == "/a/b")
        #expect(root.facet == nil)
        #expect(root.totalCount == 9)
        #expect(root.children?.map(\.path) == ["/a/b/two/deep", "/a/b/one"])
        #expect(root.children?.last?.totalCount == 6)
    }
}
