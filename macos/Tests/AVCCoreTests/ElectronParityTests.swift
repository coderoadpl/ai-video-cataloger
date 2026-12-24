import AVCCore
import Foundation
import Testing

@Suite("Results match the Electron use-cases on the same catalog")
struct ElectronParityTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    @Test(arguments: Golden.shared.collections)
    func collection(_ expected: Golden.Collection) async throws {
        let library = try await fixture.library()
        var cursor: CollectionCursor?
        for (index, expectedPage) in expected.pages.enumerated() {
            let page = try await library.page(expected.input.collectionQuery, after: cursor)
            let actual = Golden.Page(page)
            #expect(actual.items.map(\.fingerprint) == expectedPage.items.map(\.fingerprint), "page \(index + 1)")
            #expect(actual == expectedPage, "page \(index + 1)")
            cursor = page.nextCursor
        }
    }

    @Test func facets() async throws {
        let actual = try await fixture.library().facets()
        let expected = Golden.shared.facets
        #expect(actual.tags == expected.tags)
        #expect(actual.people == expected.people)
        #expect(actual.places == expected.places)
        #expect(actual.years == expected.years)
        #expect(actual.folders == expected.folders)
        #expect(actual.counts == expected.counts)
    }

    @Test func people() async throws {
        let actual = try await fixture.library().people().map { Golden.Person($0, catalog: fixture.home.root) }
        #expect(actual == Golden.shared.people)
    }

    @Test func locations() async throws {
        let library = try await fixture.library()
        let expected = Golden.shared.locations
        let totals = try await library.mapTotals()
        #expect(totals.totalFiles == expected.totalFiles)
        #expect(totals.locatedFiles == expected.locatedFiles)
        #expect(totals.totalPhotos == expected.totalPhotos)
        #expect(totals.locatedPhotos == expected.locatedPhotos)
        let points = try await library.mapPoints().map { point in
            Golden.Locations.Point(
                media: point.id.media, fingerprint: point.id.fingerprint,
                lat: point.coordinate.latitude, lon: point.coordinate.longitude
            )
        }
        #expect(points == expected.points)
    }
}

@Suite("Schema stays in step with the TypeScript stores")
struct SchemaDriftTests {
    @Test(arguments: [
        ("core/domain/global-catalog.ts", "GLOBAL_CATALOG_SCHEMA_VERSION", CatalogSchema.catalogVersion),
        ("adapters/db/photos-schema.ts", "PHOTOS_SCHEMA_VERSION", CatalogSchema.photosVersion),
    ])
    func version(source: String, constant: String, supported: Int) throws {
        let repository = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let text = try String(contentsOf: repository.appendingPathComponent(source), encoding: .utf8)
        let match = try #require(try Regex("\(constant) = ([0-9]+)").firstMatch(in: text))
        #expect(match.output[1].substring.flatMap { Int($0) } == supported)
    }
}
