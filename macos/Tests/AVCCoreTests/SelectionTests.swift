import AVCCore
import Foundation
import Testing

@Suite("Selected files, hidden files and map clusters")
struct SelectionTests {
    private static let world = MapBounds(south: -90, west: -180, north: 90, east: 180)
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    private static func query(_ change: (inout CollectionQuery) -> Void) -> CollectionQuery {
        var query = CollectionQuery()
        query.limit = 500
        change(&query)
        return query
    }

    private static let queries = [
        query { _ in },
        query { $0.media = .photo },
        query { $0.filters.hidden = .only },
        query { $0.filters.tags = ["harbour"] },
        query { $0.filters.minimumRating = 3 },
        query { $0.text = "sunset" },
        query { ($0.text, $0.sort, $0.media) = ("sun", .nameAscending, .video); $0.broad = true },
    ]

    @Test(arguments: queries)
    func identifiersAreExactlyTheListedFiles(_ query: CollectionQuery) async throws {
        let library = try await fixture.library()
        let listed = try await library.page(query)
        let identifiers = try await library.identifiers(matching: query)
        #expect(listed.nextCursor == nil && identifiers.count == listed.total)
        #expect(Set(identifiers) == Set(listed.items.map(\.id)))
    }

    @Test func hiddenFilesAreListedOnlyOnRequest() async throws {
        let library = try await fixture.library()
        let visible = Set(try await library.identifiers(matching: Self.query { _ in }))
        let hidden = Set(try await library.identifiers(matching: Self.query { $0.filters.hidden = .only }))
        #expect(!hidden.isEmpty && visible.isDisjoint(with: hidden))
        for id in hidden { #expect(try await library.detail(id)?.isHidden == true) }
    }

    @Test func totalsAddUpTheSelectedFiles() async throws {
        let library = try await fixture.library()
        let ids = Array(try await library.identifiers(matching: CollectionQuery()).shuffled().prefix(40))
        var expected = FileTotals()
        for id in ids {
            let detail = try #require(try await library.detail(id))
            expected.files += 1
            expected.bytes += detail.size
            expected.durationSeconds += detail.durationSeconds ?? 0
            expected.filesWithDuration += detail.durationSeconds == nil ? 0 : 1
        }
        let totals = try await library.totals(of: ids)
        #expect(totals.files == 40 && totals.bytes == expected.bytes && totals.filesWithDuration == expected.filesWithDuration)
        #expect(abs(totals.durationSeconds - expected.durationSeconds) < 0.001)
        #expect(try await library.totals(of: [MediaID]()) == FileTotals())
    }

    @Test func originalsNameTheFileOfEveryIdentifier() async throws {
        let library = try await fixture.library()
        let page = try await library.page(Self.query { _ in })
        let originals = try await library.originals(of: page.items.map(\.id))
        #expect(originals.map(\.path).sorted() == page.items.map(\.artwork.originalPath).sorted())
        #expect(originals.count(where: \.isMissing) == page.items.count(where: \.isMissing))
    }

    @Test func revealingSkipsOfflineAndMissingFiles() {
        let mounts = MountTable(mounts: [.init(path: "/mnt/archive", isLocal: true), .init(path: "/mnt/share", isLocal: false)])
        let resolver = ArtworkResolver(home: fixture.home, mounts: { mounts }) { $0 == "/mnt/archive/a/one.mov" }
        let plan = RevealPlan(files: [
            OriginalFile(path: "/mnt/archive/a/one.mov", isMissing: false),
            OriginalFile(path: "/mnt/archive/a/deleted.mov", isMissing: false),
            OriginalFile(path: "/mnt/share/b/two.jpg", isMissing: false),
            OriginalFile(path: "/mnt/share/b/gone.jpg", isMissing: true),
            OriginalFile(path: "/mnt/unplugged/three.jpg", isMissing: false),
            OriginalFile(path: "/mnt/unplugged/four.jpg", isMissing: true),
        ], artwork: resolver)
        #expect(plan.paths == ["/mnt/archive/a/one.mov", "/mnt/share/b/two.jpg"])
        #expect(plan.folderCount == 2 && plan.missing == 2 && plan.offline == 2)
    }

    @Test func clusterFilesAreTheFilesCountedOnTheMap() async throws {
        let library = try await fixture.library()
        for scale in [1.0, 64] {
            let point = try #require(try await library.mapPoints().first)
            let viewport = MapViewport(center: WebMercator.project(point.coordinate), scale: scale, width: 900, height: 900)
            for cluster in try await library.mapSnapshot(in: viewport).clusters {
                let files = try await library.mapFiles(in: cluster.bounds)
                #expect(files.count == cluster.count && files.contains { $0.id == cluster.sample })
            }
        }
    }

    @Test func clusterFilesAreNewestFirstAndMatchTheirDetails() async throws {
        let library = try await fixture.library()
        let files = try await library.mapFiles(in: Self.world)
        #expect(files.count == (try await library.mapPoints().count))
        #expect(files.compactMap(\.capturedAt) == files.compactMap(\.capturedAt).sorted(by: >))
        #expect(files.drop { $0.capturedAt != nil }.allSatisfy { $0.capturedAt == nil })
        for file in files.prefix(20) {
            let detail = try #require(try await library.detail(file.id))
            #expect(file.capturedAt == detail.capturedAt && file.artwork == detail.artwork && file.isMissing == detail.isMissing)
            #expect(file.displayName == detail.selectedVariant?.finalName ?? detail.fileName)
        }
    }

    @Test(arguments: [(0.0, false), (0.000001, false), (0.01, true)])
    func onlySeparablePointsCanSplit(distance: Double, canSplit: Bool) async throws {
        for (database, table) in [(fixture.home.catalogDatabase, "files"), (fixture.home.photosDatabase, "photos")] {
            try CatalogWriter(path: database).execute("""
            UPDATE \(table) SET gps_lat = 50 + \(distance) * (rowid % 2), gps_lon = 20 WHERE gps_lat IS NOT NULL
            """)
        }
        let library = try await fixture.library()
        var viewport = MapViewport(width: 900, height: 900)
        let cluster = try #require(try await library.mapSnapshot(in: viewport).clusters.first)
        #expect(cluster.count > 1 && viewport.canSplit(cluster) == canSplit)

        viewport.fit(cluster.bounds, maximumScale: MapViewport.scaleRange.upperBound)
        #expect(try await library.mapSnapshot(in: viewport).clusters.count == (canSplit ? 2 : 1))
        viewport.zoom(by: .infinity, x: 450, y: 450)
        #expect(!viewport.canSplit(cluster))
    }
}
