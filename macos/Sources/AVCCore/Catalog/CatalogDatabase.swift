import Foundation
import SQLite3

public enum CatalogSchema {
    public static let catalogVersion = 19
    public static let photosVersion = 7
}

final class CatalogDatabase {
    let reader: SQLiteReader
    private let path: String
    private let clone: PrivateClone?
    private let source: SourceSignature?
    private var cache: [String: Int] = [:]
    private var cacheVersion: Int?

    private init(reader: SQLiteReader, path: String, source: SourceSignature?, clone: PrivateClone?) {
        self.reader = reader
        self.path = path
        self.source = source
        self.clone = clone
    }

    var isStale: Bool {
        guard let current = SourceSignature(path: path) else { return false }
        return clone == nil ? current.identity != source?.identity : current != source
    }

    static func open(path: String, supportedVersion: Int) throws -> CatalogDatabase {
        let name = (path as NSString).lastPathComponent
        guard FileManager.default.fileExists(atPath: path) else {
            throw CatalogError.databaseMissing(database: name)
        }
        let database = try openDirectly(path: path) ?? openPrivateClone(path: path)
        let found = try database.schemaVersion()
        if found < supportedVersion {
            throw CatalogError.migrationRequired(database: name, found: found, supported: supportedVersion)
        }
        if found > supportedVersion {
            throw CatalogError.snapshotIncompatible(database: name, found: found, supported: supportedVersion)
        }
        return database
    }

    func cachedCount(_ sql: String, _ parameters: [String: SQLiteValue]) throws -> Int {
        let version = try reader.dataVersion()
        if version != cacheVersion {
            cache.removeAll(keepingCapacity: true)
            cacheVersion = version
        }
        let key = sql + parameters.sorted { $0.key < $1.key }.map { "\u{0}\($0.key)=\($0.value)" }.joined()
        if let cached = cache[key] { return cached }
        let count = try reader.count(sql, parameters)
        cache[key] = count
        return count
    }

    func dropCachedCounts() {
        cache.removeAll(keepingCapacity: true)
    }

    private func schemaVersion() throws -> Int {
        let hasMetadata = try reader.count("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
        guard hasMetadata > 0 else { return 0 }
        return try reader.count("SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1")
    }

    private static func openDirectly(path: String) throws -> CatalogDatabase? {
        let source = SourceSignature(path: path)
        do {
            let reader = try SQLiteReader(path: path)
            _ = try reader.count("SELECT COUNT(*) FROM sqlite_master")
            return CatalogDatabase(reader: reader, path: path, source: source, clone: nil)
        } catch CatalogError.sqlite(let code, _) where [SQLITE_CANTOPEN, SQLITE_READONLY].contains(code & 0xFF) {
            return nil
        }
    }

    // SQLite deletes the -wal file when the last writer closes, and a read-only connection cannot
    // recreate it. Opening with immutable=1 would skip committed frames of a -wal that appears later,
    // so a closed catalog is read from a private clone until its signature changes.
    private static func openPrivateClone(path: String) throws -> CatalogDatabase {
        let source = SourceSignature(path: path)
        let clone = try PrivateClone(of: path)
        return CatalogDatabase(reader: try SQLiteReader(path: clone.database), path: path, source: source, clone: clone)
    }
}

private struct SourceSignature: Equatable {
    struct File: Equatable {
        let inode: UInt64
        let size: Int64
        let modifiedSeconds: Int
        let modifiedNanoseconds: Int

        init?(path: String) {
            var info = stat()
            guard stat(path, &info) == 0 else { return nil }
            inode = info.st_ino
            size = info.st_size
            modifiedSeconds = info.st_mtimespec.tv_sec
            modifiedNanoseconds = info.st_mtimespec.tv_nsec
        }
    }

    private let database: File
    private let log: File?

    var identity: UInt64 { database.inode }

    init?(path: String) {
        guard let database = File(path: path) else { return nil }
        self.database = database
        log = File(path: path + "-wal")
    }
}

final class CatalogConnection {
    private let path: String
    private let supportedVersion: Int
    private var database: CatalogDatabase
    private var generation = 0

    init(path: String, supportedVersion: Int) throws {
        self.path = path
        self.supportedVersion = supportedVersion
        database = try CatalogDatabase.open(path: path, supportedVersion: supportedVersion)
    }

    func current() throws -> CatalogDatabase {
        if database.isStale {
            database = try CatalogDatabase.open(path: path, supportedVersion: supportedVersion)
            generation += 1
        }
        return database
    }

    func revision() throws -> [Int] {
        let version = try current().reader.dataVersion()
        return [generation, version]
    }

    func dropCachedCounts() {
        database.dropCachedCounts()
    }
}
