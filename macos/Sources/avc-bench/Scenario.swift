import AVCCore
import Foundation

struct Scenario: Sendable {
    let name: String
    let dropsCachedCounts: Bool
    let run: @Sendable (CatalogLibrary) async throws -> Int

    init(
        _ name: String, dropsCachedCounts: Bool = true, run: @escaping @Sendable (CatalogLibrary) async throws -> Int
    ) {
        self.name = name
        self.dropsCachedCounts = dropsCachedCounts
        self.run = run
    }

    static let all: [Scenario] = [
        collection("Collection page 1, newest first"),
        collection("Collection page 1, counts cached", dropsCachedCounts: false),
        collection("Collection page 1, by name") { $0.sort = .nameAscending },
        collection("Collection page 1, photos only") { $0.media = .photo },
        collection("Collection filtered by tag") { $0.filters.tags = ["beach"] },
        collection("Collection filtered by person") { $0.filters.people = ["person_000001"] },
        Scenario("Collection page 20 (keyset)", dropsCachedCounts: false) { library in
            var page = try await library.page(CollectionQuery())
            for _ in 1..<20 { page = try await library.page(CollectionQuery(), after: page.nextCursor) }
            return page.items.count
        },
        Scenario("Library facets") { try await $0.facets().tags.count },
        collection("Search, selective term") { $0.text = "12345" },
        collection("Search, medium term") { $0.text = "łódź" },
        collection("Search, prefix while typing") { $0.text = "123*" },
        collection("Search, every file matches, ranked") { $0.text = "sunset" },
        collection("Search, every file matches, newest") { $0.text = "sunset"; $0.sort = .capturedDescending },
        Scenario("Map, whole world") { library in
            try await library.mapSnapshot(in: MapViewport(width: 1200, height: 800)).pointsInView
        },
        Scenario("Map, one city") { library in
            let center = WebMercator.project(Coordinate(latitude: 54.4, longitude: 18.6))
            return try await library.mapSnapshot(in: MapViewport(center: center, scale: 256, width: 1200, height: 800)).pointsInView
        },
        Scenario("People list") { try await $0.people().count },
        Scenario("File detail") { library in
            try await library.detail(MediaID(media: .video, fingerprint: "vid_0000100"))?.variants.count ?? 0
        },
    ]

    private static func collection(
        _ name: String, dropsCachedCounts: Bool = true, configure: @Sendable (inout CollectionQuery) -> Void = { _ in }
    ) -> Scenario {
        var query = CollectionQuery()
        configure(&query)
        return Scenario(name, dropsCachedCounts: dropsCachedCounts) { [query] in try await $0.page(query).total }
    }
}
