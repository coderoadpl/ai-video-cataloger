import Foundation
import Synchronization

public enum CatalogSchema {
    public static let catalogVersion = 19
    public static let photosVersion = 7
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

    func isStale(comparedTo current: SourceSignature?) -> Bool {
        current.map { $0 != clone.source } ?? false
    }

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

final class CatalogSource: Sendable {
    private struct Latest {
        weak var clone: PrivateClone?
    }

    private let path: String
    private let supportedVersion: Int
    private let copyFile: PrivateClone.CopyFile
    private let latest = Mutex(Latest())

    var signature: SourceSignature? { SourceSignature(path: path) }

    init(path: String, supportedVersion: Int, copyFile: @escaping PrivateClone.CopyFile = PrivateClone.copyOnWrite) {
        self.path = path
        self.supportedVersion = supportedVersion
        self.copyFile = copyFile
    }

    func open() throws -> CatalogDatabase {
        let name = (path as NSString).lastPathComponent
        guard FileManager.default.fileExists(atPath: path) else {
            throw CatalogError.databaseMissing(database: name)
        }
        return try CatalogDatabase(clone: currentClone(), name: name, supportedVersion: supportedVersion)
    }

    private func currentClone() throws -> PrivateClone {
        try latest.withLock { latest in
            if let clone = latest.clone, clone.source == signature { return clone }
            let clone = try PrivateClone(of: path, copyFile: copyFile)
            latest.clone = clone
            return clone
        }
    }
}

final class CatalogConnection {
    private let source: CatalogSource
    private var database: CatalogDatabase
    private var generation = 0

    init(source: CatalogSource) throws {
        self.source = source
        database = try source.open()
    }

    func current() throws -> CatalogDatabase {
        guard database.isStale(comparedTo: source.signature) else { return database }
        do {
            database = try source.open()
            generation += 1
        } catch CatalogError.sourceKeepsChanging {
            return database
        }
        return database
    }

    func revision() throws -> [Int] {
        _ = try current()
        return [generation]
    }

    func dropCachedResults() {
        database.dropCachedResults()
    }
}
