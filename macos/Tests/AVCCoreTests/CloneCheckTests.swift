@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing

@Suite("The split integrity check accepts and refuses what one quick_check does")
struct CloneCheckTests {
    enum Damage: CaseIterable {
        case none, staleSearchIndex, brokenTablePage
    }

    private let fixture: SyntheticHome
    private var path: String { fixture.home.catalogDatabase }

    init() throws { fixture = try SyntheticHome() }

    private func inflict(_ damage: Damage) throws {
        switch damage {
        case .none:
            break
        case .staleSearchIndex:
            try CatalogWriter(path: path).execute("UPDATE search_documents SET description = 'never indexed' WHERE docid = 1")
        case .brokenTablePage:
            let reader = try SQLiteReader(path: path)
            let page = try reader.count("SELECT rootpage FROM sqlite_master WHERE name = 'file_tags'")
            let pageSize = try reader.count("PRAGMA page_size")
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
            defer { try? handle.close() }
            try handle.seek(toOffset: UInt64((page - 1) * pageSize + pageSize / 2))
            try handle.write(contentsOf: Data(repeating: 0xFF, count: pageSize / 2))
        }
    }

    private func accepts(_ check: () throws -> [String]) -> Bool {
        (try? check().allSatisfy { $0 == "ok" }) ?? false
    }

    @Test(arguments: Damage.allCases)
    func verdictMatchesTheSinglePragma(_ damage: Damage) throws {
        let keepsLogPresent = try CatalogWriter(path: path)
        try keepsLogPresent.execute("PRAGMA user_version = 0; PRAGMA wal_checkpoint(TRUNCATE)")
        try inflict(damage)
        let single = accepts { try SQLiteReader(path: path).query("PRAGMA quick_check(1)") { $0.string(0) } }
        #expect(single == (damage == .none))
        #expect(accepts { try CloneCheck.run(on: path) } == single)
        withExtendedLifetime(keepsLogPresent) {}
    }

    @Test func staleSearchIndexKeepsTheCatalogClosed() async throws {
        try CatalogWriter(path: fixture.home.photosDatabase)
            .execute("UPDATE photo_search_documents SET description = 'never indexed' WHERE docid = 1")
        let error = await #expect(throws: CatalogError.self) { _ = try await fixture.library() }
        guard case .snapshotDamaged(database: "photos.db", _) = error else {
            Issue.record("unexpected error: \(String(describing: error))")
            return
        }
    }
}
