import Foundation

struct SelectionQueries {
    private static let selected = "fingerprint IN (SELECT value FROM json_each($fingerprints))"

    let database: CatalogDatabase
    let media: MediaKind

    func totals(of fingerprints: [String]) throws -> FileTotals {
        let (table, duration) = media == .video ? ("files", "duration_s") : ("photos", "NULL")
        return try database.reader.first(
            """
            SELECT COUNT(*), COALESCE(SUM(size), 0), COALESCE(SUM(\(duration)), 0), COUNT(\(duration))
            FROM \(table) WHERE \(Self.selected)
            """,
            ["$fingerprints": try .jsonList(fingerprints)]
        ) {
            FileTotals(files: $0.int(0), bytes: $0.int(1), durationSeconds: $0.double(2), filesWithDuration: $0.int(3))
        } ?? FileTotals()
    }

    func originals(of fingerprints: [String]) throws -> [OriginalFile] {
        let source = media == .video
            ? "fo.current_path || '/' || f.file_name, f.missing_at FROM files f JOIN folders fo ON fo.folder_id = f.folder_id"
            : "current_path, missing_at FROM photos"
        return try database.reader.query(
            "SELECT \(source) WHERE \(Self.selected) ORDER BY 1", ["$fingerprints": try .jsonList(fingerprints)]
        ) { OriginalFile(path: $0.string(0).precomposedStringWithCanonicalMapping, isMissing: !$0.isNull(1)) }
    }
}
