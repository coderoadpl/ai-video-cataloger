import Foundation
import Darwin
import CommonCrypto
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

    init(of path: String, qos: DispatchQoS.QoSClass = .userInitiated, copyFile: CopyFile? = nil) throws {
        let name = (path as NSString).lastPathComponent
        (source, directory) = try Self.copyWhileUnchanged(path, name: name, copyFile: copyFile)
        database = directory.url.appendingPathComponent(name).path
        try Self.verify(database, name: name, qos: qos)
    }

    private static func copyWhileUnchanged(
        _ path: String, name: String, copyFile: CopyFile?
    ) throws -> (SourceSignature, CloneDirectory) {
        for attempt in 1...maximumAttempts {
            try Task.checkCancellation()
            if attempt > 1 { Thread.sleep(forTimeInterval: retryDelay) }
            guard let before = SourceSignature(path: path) else { continue }
            let directory = try CloneDirectory()
            let database = directory.url.appendingPathComponent(name).path
            let copy = Result { () throws -> Bool in
                if copyFile == nil, clonefile(before.databasePath, database, 0) == 0 {
                    try copyLog(of: before, to: database, copyOnWrite)
                    return true
                }
                let content = try fileContents(of: before)
                try copyFiles(of: before, to: database, copyFile ?? copyOnWrite)
                return try fileContents(of: before) == content
            }
            guard SourceSignature(path: path) == before else { continue }
            guard try copy.get() else { continue }
            return (before, directory)
        }
        throw CatalogError.sourceKeepsChanging(database: name)
    }

    private static func fileContents(of source: SourceSignature) throws -> [[UInt8]] {
        try [source.databasePath, source.logPath].compactMap { $0 }.map { path in
            let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
            defer { try? handle.close() }
            var context = CC_SHA256_CTX()
            CC_SHA256_Init(&context)
            while try autoreleasepool(invoking: {
                guard let data = try handle.read(upToCount: readAheadChunk), !data.isEmpty else { return false }
                _ = data.withUnsafeBytes { CC_SHA256_Update(&context, $0.baseAddress, CC_LONG($0.count)) }
                return true
            }) {
                try Task.checkCancellation()
            }
            var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
            CC_SHA256_Final(&digest, &context)
            return digest
        }
    }

    private static func copyFiles(of source: SourceSignature, to database: String, _ copyFile: CopyFile) throws {
        try copyFile(source.databasePath, database)
        try copyLog(of: source, to: database, copyFile)
    }

    private static func copyLog(of source: SourceSignature, to database: String, _ copyFile: CopyFile) throws {
        if let log = source.logPath {
            try copyFile(log, database + "-wal")
        } else {
            try Data().write(to: URL(fileURLWithPath: database + "-wal"))
        }
    }

    private static func verify(_ database: String, name: String, qos: DispatchQoS.QoSClass) throws {
        try loadIntoPageCache(database)
        let reports: [String]
        do {
            reports = try CloneCheck.run(on: database, qos: qos)
        } catch CatalogError.sqlite(let code, let message) where damageCodes.contains(code & 0xFF) {
            throw CatalogError.snapshotDamaged(database: name, detail: message)
        }
        if let damage = reports.first(where: { $0 != "ok" }) {
            throw CatalogError.snapshotDamaged(database: name, detail: damage)
        }
    }

    // quick_check visits pages in tree order. On a fresh clone, which shares no cached pages with
    // its source, reading a large file front to back first makes the check about three times faster.
    private static func loadIntoPageCache(_ path: String) throws {
        let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
        defer { try? handle.close() }
        while try autoreleasepool(invoking: { try handle.read(upToCount: readAheadChunk)?.isEmpty == false }) {
            try Task.checkCancellation()
        }
    }
}
