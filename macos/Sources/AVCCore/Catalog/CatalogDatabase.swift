import Foundation
import Synchronization

public enum CatalogSchema {
    public static let catalogVersion = 20
    public static let photosVersion = 8
}

struct FacetCache {
    var photoFacets: PhotoFacets?
    var videoFacets: LibraryFacets?
    var merged: (photos: PhotoFacets?, library: LibraryFacets)?
}

final class CatalogDatabase {
    private static let cachedCountLimit = 512

    let reader: SQLiteReader
    var facets = FacetCache()
    private let clone: PrivateClone
    private var counts: [String: Int] = [:]
    var cachedCountEntries: Int { counts.count }

    init(clone: PrivateClone, name: String, supportedVersion: Int) throws {
        self.clone = clone
        reader = try SQLiteReader(path: clone.database)
        let found = try schemaVersion()
        if found < supportedVersion {
            throw CatalogError.migrationRequired(database: name, found: found, supported: supportedVersion)
        }
        if found > supportedVersion {
            throw CatalogError.snapshotIncompatible(database: name, found: found, supported: supportedVersion)
        }
    }

    func reads(_ clone: PrivateClone) -> Bool { self.clone === clone }

    func cachedCount(_ sql: String, _ parameters: [String: SQLiteValue]) throws -> Int {
        let key = sql + parameters.sorted { $0.key < $1.key }.map { "\u{0}\($0.key)=\($0.value)" }.joined()
        if let cached = counts[key] { return cached }
        let count = try reader.count(sql, parameters)
        if counts.count >= Self.cachedCountLimit { counts.removeAll(keepingCapacity: true) }
        counts[key] = count
        return count
    }

    func cached<Value>(_ slot: WritableKeyPath<FacetCache, Value?>, _ compute: () throws -> Value) rethrows -> Value {
        if let cached = facets[keyPath: slot] { return cached }
        let value = try compute()
        facets[keyPath: slot] = value
        return value
    }

    func dropCachedResults() {
        counts.removeAll(keepingCapacity: true)
        facets = FacetCache()
    }

    private func schemaVersion() throws -> Int {
        let hasMetadata = try reader.count("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
        guard hasMetadata > 0 else { return 0 }
        return try reader.count("SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1")
    }
}
