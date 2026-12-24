import Foundation
import SQLite3

final class PrivateClone: Sendable {
    typealias CopyFile = @Sendable (_ source: String, _ destination: String) throws -> Void

    static let maximumAttempts = 3
    static let copyOnWrite: CopyFile = { try FileManager.default.copyItem(atPath: $0, toPath: $1) }
    private static let retryDelay: TimeInterval = 0.05
    private static let readAheadChunk = 8 << 20
    private static let damageCodes = [SQLITE_CORRUPT, SQLITE_NOTADB, SQLITE_FORMAT]

    let source: SourceSignature
    let database: String
    private let directory: CloneDirectory

    init(of path: String, copyFile: CopyFile = copyOnWrite) throws {
        let name = (path as NSString).lastPathComponent
        (source, directory) = try Self.copyWhileUnchanged(path, name: name, copyFile: copyFile)
        database = directory.url.appendingPathComponent(name).path
        try Self.verify(database, name: name)
    }

    private static func copyWhileUnchanged(
        _ path: String, name: String, copyFile: CopyFile
    ) throws -> (SourceSignature, CloneDirectory) {
        for attempt in 1...maximumAttempts {
            if attempt > 1 { Thread.sleep(forTimeInterval: retryDelay) }
            guard let before = SourceSignature(path: path) else { continue }
            let directory = try CloneDirectory()
            let copy = Result { try copyFiles(of: before, to: directory.url.appendingPathComponent(name).path, copyFile) }
            guard SourceSignature(path: path) == before else { continue }
            try copy.get()
            return (before, directory)
        }
        throw CatalogError.sourceKeepsChanging(database: name)
    }

    private static func copyFiles(of source: SourceSignature, to database: String, _ copyFile: CopyFile) throws {
        try copyFile(source.databasePath, database)
        if let log = source.logPath {
            try copyFile(log, database + "-wal")
        } else {
            try Data().write(to: URL(fileURLWithPath: database + "-wal"))
        }
    }

    private static func verify(_ database: String, name: String) throws {
        try loadIntoPageCache(database)
        let report = try quickCheck(database, name: name)
        guard report == ["ok"] else {
            throw CatalogError.snapshotDamaged(database: name, detail: report.first ?? "")
        }
    }

    private static func quickCheck(_ database: String, name: String) throws -> [String] {
        do {
            return try SQLiteReader(path: database).query("PRAGMA quick_check(1)") { $0.string(0) }
        } catch CatalogError.sqlite(let code, let message) where damageCodes.contains(code & 0xFF) {
            throw CatalogError.snapshotDamaged(database: name, detail: message)
        }
    }

    // quick_check visits pages in tree order. On a fresh clone, which shares no cached pages with
    // its source, reading a large file front to back first makes the check about three times faster.
    private static func loadIntoPageCache(_ path: String) throws {
        let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
        defer { try? handle.close() }
        while try autoreleasepool(invoking: { try handle.read(upToCount: readAheadChunk)?.isEmpty == false }) {}
    }
}
