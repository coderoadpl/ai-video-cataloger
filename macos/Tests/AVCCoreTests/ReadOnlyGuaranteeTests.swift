@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing

@Suite("The catalog is never written")
struct ReadOnlyGuaranteeTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    private func exercise(_ library: CatalogLibrary) async throws {
        var search = CollectionQuery()
        search.text = "sunset"
        let page = try await library.page(search)
        _ = try await library.detail(try #require(page.items.first).id)
        _ = try await library.facets()
        _ = try await library.people()
        _ = try await library.mapSnapshot(in: MapViewport(width: 800, height: 600))
        _ = try await library.mapFiles(in: MapBounds(south: -90, west: -180, north: 90, east: 180))
        let everything = try await library.identifiers(matching: CollectionQuery())
        _ = try await library.totals(of: everything)
        _ = try await library.originals(of: everything)
        await library.refresh(immediately: true)
    }

    @Test func closedCatalogKeepsItsFilesAndBytes() async throws {
        let before = try fixture.footprint()
        try await exercise(fixture.library())
        #expect(before.keys.sorted() == [".", "catalog.db", "photos.db"])
        #expect(try fixture.footprint() == before)
    }

    @Test func openCatalogKeepsItsDatabaseLogAndSharedMemory() async throws {
        let catalog = try CatalogWriter(path: fixture.home.catalogDatabase)
        try catalog.execute("UPDATE files SET size = size + 1")
        let photos = try CatalogWriter(path: fixture.home.photosDatabase)
        try photos.execute("CREATE TABLE marker (id INTEGER)")
        let before = try fixture.footprint()
        #expect(before.keys.sorted() == [
            ".", "catalog.db", "catalog.db-shm", "catalog.db-wal", "photos.db", "photos.db-shm", "photos.db-wal",
        ])
        try await exercise(fixture.library())
        #expect(try fixture.footprint() == before)
    }

    @Test func rebuiltAndRefusedSnapshotsLeaveTheCatalogUntouched() async throws {
        let library = try await fixture.library()
        let writers = try [fixture.home.catalogDatabase, fixture.home.photosDatabase].map(CatalogWriter.init)
        func refreshInBackground() async throws -> CatalogStatus {
            let before = try fixture.footprint()
            await library.refresh()
            let status = await library.refresh()
            #expect(try fixture.footprint() == before)
            return status
        }
        let opened = library.status.revision
        for writer in writers { try writer.execute("CREATE TABLE marker (id INTEGER)") }
        let rebuilt = try await refreshInBackground()
        #expect(rebuilt.revision == opened.map { $0 + 1 })

        for writer in writers { try writer.execute("UPDATE schema_meta SET version = version + 1") }
        let refused = try await refreshInBackground()
        #expect(refused.revision == rebuilt.revision)
        #expect(refused.catalogFailure != nil && refused.photosFailure != nil)
    }

    @Test func logWithoutSharedMemoryIsReadWithoutCreatingIt() async throws {
        let live = try SyntheticHome()
        let writer = try CatalogWriter(path: live.home.catalogDatabase)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET hidden_at = 'x'")
        try FileManager.default.removeItem(atPath: fixture.home.catalogDatabase)
        for suffix in ["", "-wal"] {
            try FileManager.default.copyItem(
                atPath: live.home.catalogDatabase + suffix, toPath: fixture.home.catalogDatabase + suffix
            )
        }
        let before = try fixture.footprint()
        #expect(before.keys.sorted() == [".", "catalog.db", "catalog.db-wal", "photos.db"])
        #expect(try await fixture.library().page(CollectionQuery()).videoTotal == 0)
        #expect(try fixture.footprint() == before)
    }

    @Test func symlinkedCatalogKeepsItsTargetUntouched() async throws {
        let live = try SyntheticHome()
        let writer = try CatalogWriter(path: live.home.catalogDatabase)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET hidden_at = 'x'")
        try FileManager.default.removeItem(atPath: fixture.home.catalogDatabase)
        try FileManager.default.createSymbolicLink(
            atPath: fixture.home.catalogDatabase, withDestinationPath: live.home.catalogDatabase
        )
        let before = try live.footprint()
        #expect(try await fixture.library().page(CollectionQuery()).videoTotal == 0)
        #expect(try live.footprint() == before)
    }

    @Test(arguments: [
        "UPDATE files SET hidden_at = 'x'", "DELETE FROM tags", "INSERT INTO tags (name) VALUES ('x')",
        "DROP TABLE files", "CREATE TABLE extra (id INTEGER)", "VACUUM",
    ])
    func writesAreRejectedBeforeTheyRun(_ sql: String) throws {
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("SELECT COUNT(*) FROM files")
        let reader = try SQLiteReader(path: fixture.home.catalogDatabase)
        #expect(throws: CatalogError.writeRejected(sql: sql)) { _ = try reader.count(sql) }
    }

    @Test func openingAClosedCatalogDirectlyFailsCleanly() {
        for _ in 0..<200 {
            #expect(throws: CatalogError.self) { _ = try SQLiteReader(path: fixture.home.catalogDatabase) }
        }
    }

    @Test func readOnlyDirectoryIsReadable() async throws {
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: fixture.home.root)
        let page = try await fixture.library().page(CollectionQuery())
        #expect(page.total == Golden.shared.collections[0].pages[0].total)
    }
}

@Suite("Changes made by the Electron app show up")
struct LiveCatalogTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    @Test func committedWalFramesAreVisibleInTheSameLibrary() async throws {
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET size = size + 1")
        let library = try await fixture.library()
        let (before, revision) = (try await library.page(CollectionQuery()), library.status.revision)
        try writer.execute("UPDATE files SET hidden_at = '2024-01-01T00:00:00.000Z' WHERE hidden_at IS NULL")
        #expect(await library.refresh(immediately: true).revision != revision)
        #expect(before.videoTotal > 0)
        #expect(try await library.page(CollectionQuery()).videoTotal == 0)
    }

    @Test func catalogOpenedWhileElectronWasClosedFollowsLaterWrites() async throws {
        let library = try await fixture.library()
        let (before, revision) = (try await library.page(CollectionQuery()), library.status.revision)
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("UPDATE files SET hidden_at = '2024-01-01T00:00:00.000Z' WHERE hidden_at IS NULL")
        #expect(await library.refresh(immediately: true).revision != revision)
        #expect(before.videoTotal > 0)
        #expect(try await library.page(CollectionQuery()).videoTotal == 0)
    }

    @Test func catalogReplacedByRestoreIsReopened() async throws {
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("UPDATE files SET size = size + 1")
        let library = try await fixture.library()
        #expect(try await library.page(CollectionQuery()).videoTotal > 0)

        let replacement = try SyntheticHome()
        let other = try CatalogWriter(path: replacement.home.catalogDatabase)
        try other.execute("UPDATE files SET hidden_at = 'x'; PRAGMA wal_checkpoint(TRUNCATE)")
        for suffix in ["-wal", "-shm"] { try FileManager.default.removeItem(atPath: fixture.home.catalogDatabase + suffix) }
        _ = try FileManager.default.replaceItemAt(
            URL(fileURLWithPath: fixture.home.catalogDatabase), withItemAt: URL(fileURLWithPath: replacement.home.catalogDatabase)
        )
        await library.refresh(immediately: true)
        #expect(try await library.page(CollectionQuery()).videoTotal == 0)
    }
}

@Suite("Incompatible catalogs are refused with a clear reason")
struct CatalogCompatibilityTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    @Test(arguments: [CatalogSchema.catalogVersion - 1, CatalogSchema.catalogVersion + 1])
    func otherSchemaVersions(_ version: Int) async throws {
        try CatalogWriter(path: fixture.home.catalogDatabase).execute("UPDATE schema_meta SET version = \(version)")
        let expected: CatalogError = version < CatalogSchema.catalogVersion
            ? .migrationRequired(database: "catalog.db", found: version, supported: CatalogSchema.catalogVersion)
            : .snapshotIncompatible(database: "catalog.db", found: version, supported: CatalogSchema.catalogVersion)
        await #expect(throws: expected) { _ = try await fixture.library() }
    }

    @Test func missingCatalog() async throws {
        try FileManager.default.removeItem(atPath: fixture.home.catalogDatabase)
        await #expect(throws: CatalogError.databaseMissing(database: "catalog.db")) { _ = try await fixture.library() }
    }

    @Test func videoOnlyCatalogOpens() async throws {
        try FileManager.default.removeItem(atPath: fixture.home.photosDatabase)
        let library = try await fixture.library()
        let page = try await library.page(CollectionQuery())
        #expect(page.videoTotal > 0)
        #expect(page.photoTotal == 0)
        #expect(try await library.facets().tags.isEmpty == false)
    }
}
