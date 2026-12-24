import AVCCore
import Foundation

struct Scenario: Sendable {
    let name: String
    let run: @Sendable (CatalogLibrary) async throws -> Int

    init(_ name: String, run: @escaping @Sendable (CatalogLibrary) async throws -> Int) {
        self.name = name
        self.run = run
    }

    static let openings: [Scenario] = [
        collection("Open to first page"),
        Scenario("Open to first page and facets") { library in
            async let facets = library.facets()
            async let page = library.page(CollectionQuery())
            return try await page.total + facets.tags.count
        },
    ]

    static let all: [Scenario] = [
        collection("Collection page 1, newest first"),
        collection("Collection page 1, by name") { $0.sort = .nameAscending },
        collection("Collection page 1, photos only") { $0.media = .photo },
        collection("Filter by folder") { $0.filters.folderID = "folder-0004" },
        collection("Filter by tag") { $0.filters.tags = ["beach"] },
        collection("Filter by folder and tag") { $0.filters.folderID = "folder-0004"; $0.filters.tags = ["beach"] },
        collection("Filter by person") { $0.filters.people = ["person_000001"] },
        Scenario("Deep scroll, 100 pages") { library in
            var cursor: CollectionCursor?
            var items = 0
            for _ in 0..<100 {
                let page = try await library.page(CollectionQuery(), after: cursor)
                items += page.items.count
                cursor = page.nextCursor
            }
            return items
        },
        Scenario("Library facets") { try await $0.facets().tags.count },
        collection("Search, selective term") { $0.text = "12345" },
        collection("Search, medium term") { $0.text = "łódź" },
        collection("Search, prefix while typing") { $0.text = "123*" },
        collection("Search, every file matches, ranked") { $0.text = "sunset" },
        collection("Search, every file matches, newest") { $0.text = "sunset"; $0.sort = .capturedDescending },
        Scenario("Map, every pin") { try await $0.mapPoints().count },
        Scenario("Map, whole world clustered") { library in
            try await library.mapSnapshot(in: MapViewport(width: 1200, height: 800)).pointsInView
        },
        Scenario("Map, one city clustered") { library in
            let center = WebMercator.project(Coordinate(latitude: 54.4, longitude: 18.6))
            return try await library.mapSnapshot(in: MapViewport(center: center, scale: 256, width: 1200, height: 800)).pointsInView
        },
        Scenario("People list") { try await $0.people().count },
        Scenario("File detail") { library in
            try await library.detail(MediaID(media: .video, fingerprint: "vid_0000100"))?.variants.count ?? 0
        },
    ]

    private static func collection(
        _ name: String, configure: @Sendable (inout CollectionQuery) -> Void = { _ in }
    ) -> Scenario {
        var query = CollectionQuery()
        configure(&query)
        return Scenario(name) { [query] in try await $0.page(query).total }
    }
}
