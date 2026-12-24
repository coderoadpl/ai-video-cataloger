@testable import AVCCore
import AVCSynthetic
import Foundation
import Synchronization
import Testing

private final class CopyLog: Sendable {
    private let destinations = Mutex<[String]>([])

    var databases: [String] { destinations.withLock { $0.filter { !$0.hasSuffix("-wal") } } }
    var leftovers: [String] {
        databases.map { ($0 as NSString).deletingLastPathComponent }.filter(FileManager.default.fileExists)
    }

    func copy(_ source: String, _ destination: String) throws {
        destinations.withLock { $0.append(destination) }
        try PrivateClone.copyOnWrite(source, destination)
    }
}

@Suite("Private clones are consistent or refused")
struct PrivateCloneTests {
    private let fixture: SyntheticHome
    private let log = CopyLog()
    private var path: String { fixture.home.catalogDatabase }

    init() throws { fixture = try SyntheticHome() }

    private func visibleFiles(_ clone: PrivateClone) throws -> Int {
        try SQLiteReader(path: clone.database).count("SELECT COUNT(*) FROM files WHERE hidden_at IS NULL")
    }

    private func touch(_ path: String) throws {
        let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data([0]))
    }

    @Test func unchangedSourceIsCopiedOnceAndPassesItsCheck() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET hidden_at = 'x'")
        let clone = try PrivateClone(of: path, copyFile: log.copy)
        #expect(log.databases == [clone.database])
        #expect(clone.source == SourceSignature(path: path))
        #expect(try visibleFiles(clone) == 0)
        let report = try SQLiteReader(path: clone.database).query("PRAGMA quick_check") { $0.string(0) }
        #expect(report == ["ok"])
    }

    @Test func checkpointBetweenDatabaseAndLogIsRetried() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET size = size + 1")
        let clone = try PrivateClone(of: path) { source, destination in
            try log.copy(source, destination)
            guard log.databases.count == 1, !destination.hasSuffix("-wal") else { return }
            try writer.execute("UPDATE files SET hidden_at = 'x'; PRAGMA wal_checkpoint(TRUNCATE)")
        }
        #expect(log.databases.count == 2)
        #expect(log.databases.last == clone.database)
        #expect(log.leftovers == [(clone.database as NSString).deletingLastPathComponent])
        #expect(try visibleFiles(clone) == 0)
    }

    @Test func logRemovedDuringTheCopyIsRetried() throws {
        try Data().write(to: URL(fileURLWithPath: path + "-wal"))
        let clone = try PrivateClone(of: path) { source, destination in
            try log.copy(source, destination)
            if log.databases.count == 1 { try FileManager.default.removeItem(atPath: source + "-wal") }
        }
        #expect(log.databases.count == 2)
        #expect(try visibleFiles(clone) > 0)
    }

    @Test func sourceThatNeverSettlesIsRefusedWithoutLeftovers() throws {
        #expect(throws: CatalogError.sourceKeepsChanging(database: "catalog.db")) {
            _ = try PrivateClone(of: path) { source, destination in
                try log.copy(source, destination)
                try touch(source)
            }
        }
        #expect(log.databases.count == PrivateClone.maximumAttempts)
        #expect(log.leftovers.isEmpty)
    }

    @Test func failedCopyOfAnUnchangedSourceIsReportedWithoutLeftovers() {
        #expect(throws: CocoaError.self) {
            _ = try PrivateClone(of: path) { source, destination in
                try log.copy(source, destination)
                throw CocoaError(.fileWriteOutOfSpace)
            }
        }
        #expect(log.databases.count == 1)
        #expect(log.leftovers.isEmpty)
    }

    @Test func damagedCopyIsRefusedWithoutLeftovers() throws {
        let error = #expect(throws: CatalogError.self) {
            _ = try PrivateClone(of: path) { source, destination in
                try log.copy(source, destination)
                let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: destination))
                defer { try? handle.close() }
                let size = try handle.seekToEnd()
                try handle.seek(toOffset: size / 2)
                try handle.write(contentsOf: Data(repeating: 0xFF, count: Int(size / 4)))
            }
        }
        guard case .snapshotDamaged(database: "catalog.db", _) = error else {
            Issue.record("unexpected error: \(String(describing: error))")
            return
        }
        #expect(log.leftovers.isEmpty)
    }

    @Test func releasedCloneIsRemoved() throws {
        var clone: PrivateClone? = try PrivateClone(of: path, copyFile: log.copy)
        #expect(log.leftovers.count == 1)
        withExtendedLifetime(clone) {}
        clone = nil
        #expect(log.leftovers.isEmpty)
    }

    @Test func cloneLeftByACrashIsRemovedByTheNextProcess() throws {
        let finished = try Process.run(URL(fileURLWithPath: "/usr/bin/true"), arguments: [])
        finished.waitUntilExit()
        let abandoned = FileManager.default.temporaryDirectory
            .appendingPathComponent("avc-native-\(finished.processIdentifier)-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: abandoned, withIntermediateDirectories: false)
        CloneDirectory.removeAbandoned()
        #expect(!FileManager.default.fileExists(atPath: abandoned.path))
    }

    @Test func connectionsToOneSourceShareItsClone() throws {
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion, copyFile: log.copy)
        let connections = try [CatalogConnection(source: source), CatalogConnection(source: source)]
        #expect(log.databases.count == 1)
        try CatalogWriter(path: path).execute("UPDATE files SET hidden_at = 'x'")
        for connection in connections {
            #expect(try connection.current().reader.count("SELECT COUNT(*) FROM files WHERE hidden_at IS NULL") == 0)
        }
        #expect(log.databases.count == 2)
        #expect(log.leftovers.count == 1)
    }

    @Test func connectionKeepsItsSnapshotWhileTheSourceIsBusy() throws {
        let isBusy = Mutex(false)
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion) { [log] source, destination in
            try log.copy(source, destination)
            if isBusy.withLock({ $0 }) { try touch(source) }
        }
        let connection = try CatalogConnection(source: source)
        let revision = try connection.revision()
        isBusy.withLock { $0 = true }
        try touch(path)
        #expect(try connection.revision() == revision)
        #expect(try connection.current().reader.count("SELECT COUNT(*) FROM files") > 0)
        isBusy.withLock { $0 = false }
        #expect(try connection.revision() != revision)
    }
}
