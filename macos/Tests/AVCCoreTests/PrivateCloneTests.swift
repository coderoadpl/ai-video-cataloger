@testable import AVCCore
import AVCSynthetic
import Foundation
import SQLite3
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

    private func primaryCode(_ body: () throws -> Void) throws -> Int32? {
        do {
            try body()
        } catch CatalogError.sqlite(let code, _) {
            return code & 0xFF
        }
        return nil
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

    @Test func checkpointWithEqualFileMetadataIsRetried() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE); UPDATE files SET size = size + 1")
        let coarseDate = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: coarseDate], ofItemAtPath: path)
        try FileManager.default.setAttributes([.modificationDate: coarseDate], ofItemAtPath: path + "-wal")
        let dbDate = try FileManager.default.attributesOfItem(atPath: path)[.modificationDate] as? Date
        let walDate = try FileManager.default.attributesOfItem(atPath: path + "-wal")[.modificationDate] as? Date
        let walSize = try FileManager.default.attributesOfItem(atPath: path + "-wal")[.size] as? Int
        let clone = try PrivateClone(of: path) { source, destination in
            try log.copy(source, destination)
            guard log.databases.count == 1, !destination.hasSuffix("-wal") else { return }
            try writer.execute("PRAGMA wal_checkpoint(TRUNCATE); UPDATE files SET size = size + 1")
            #expect(try FileManager.default.attributesOfItem(atPath: path + "-wal")[.size] as? Int == walSize)
            if let dbDate { try FileManager.default.setAttributes([.modificationDate: dbDate], ofItemAtPath: path) }
            if let walDate { try FileManager.default.setAttributes([.modificationDate: walDate], ofItemAtPath: path + "-wal") }
        }
        #expect(log.databases.count == 2)
        let sourceSum = try SQLiteReader(path: path).count("SELECT SUM(size) FROM files")
        #expect(try SQLiteReader(path: clone.database).count("SELECT SUM(size) FROM files") == sourceSum)
        #expect(try SQLiteReader(path: clone.database).query("PRAGMA quick_check") { $0.string(0) } == ["ok"])
    }

    @Test func emptyWalCheckpointWithUnchangedHeaderAndMetadataIsRetried() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; CREATE TABLE markers (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO markers VALUES (1, printf('%04000d', 1)), (2, printf('%04000d', 1)); PRAGMA wal_checkpoint(TRUNCATE)")
        let coarse = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: coarse], ofItemAtPath: path)
        try FileManager.default.setAttributes([.modificationDate: coarse], ofItemAtPath: path + "-wal")
        let old = try Data(contentsOf: URL(fileURLWithPath: path))
        let before = try #require(SourceSignature(path: path))
        let date = try FileManager.default.attributesOfItem(atPath: path)[.modificationDate] as? Date
        let logDate = try FileManager.default.attributesOfItem(atPath: path + "-wal")[.modificationDate] as? Date
        let clone = try PrivateClone(of: path) { source, destination in
            try log.copy(source, destination)
            guard log.databases.count == 1, !destination.hasSuffix("-wal") else { return }
            try writer.execute("UPDATE markers SET value = printf('%04000d', 2); PRAGMA wal_checkpoint(TRUNCATE)")
            let after = try Data(contentsOf: URL(fileURLWithPath: path))
            #expect(old.prefix(100) == after.prefix(100))
            if let date { try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: path) }
            if let logDate { try FileManager.default.setAttributes([.modificationDate: logDate], ofItemAtPath: path + "-wal") }
            #expect(SourceSignature(path: path) == before)
            // A non-atomic copier has old pages before the checkpoint and new pages after it.
            var mixed = old
            let pageSize = 4096
            let changed = stride(from: pageSize, to: old.count, by: pageSize).filter {
                old[$0..<min($0 + pageSize, old.count)] != after[$0..<min($0 + pageSize, after.count)]
            }
            #expect(changed.count >= 2)
            if let page = changed.last {
                let end = min(page + pageSize, mixed.count)
                mixed.replaceSubrange(page..<end, with: after[page..<end])
            }
            try mixed.write(to: URL(fileURLWithPath: destination))
        }
        #expect(log.databases.count == 2)
        #expect(try SQLiteReader(path: clone.database).count("SELECT COUNT(DISTINCT value) FROM markers") == 1)
        #expect(try SQLiteReader(path: clone.database).first("SELECT value FROM markers LIMIT 1") { $0.string(0) } == String(format: "%04000d", 2))
    }

    @Test func atomicCloneRemainsAvailableDuringSteadyWritesToALargeDatabase() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; CREATE TABLE padding (value BLOB); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n LIMIT 65000) INSERT INTO padding SELECT zeroblob(4000) FROM n; PRAGMA wal_checkpoint(TRUNCATE)")
        let stopped = Mutex(false)
        let errors = Mutex<[String]>([])
        let done = DispatchSemaphore(value: 0)
        Thread.detachNewThread {
            defer { done.signal() }
            while !stopped.withLock({ $0 }) {
                do { try writer.execute("UPDATE files SET size = size + 1") }
                catch { errors.withLock { $0.append(String(describing: error)) }; return }
                Thread.sleep(forTimeInterval: 0.05)
            }
        }
        defer { stopped.withLock { $0 = true }; done.wait() }
        let clone = try PrivateClone(of: path)
        #expect(try visibleFiles(clone) > 0)
        #expect(errors.withLock { $0.isEmpty })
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

    @Test(arguments: [false, true])
    func unreadableSourceKeepsItsPermissionError(logIsUnreadable: Bool) throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET size = size + 1")
        let unreadable = path + (logIsUnreadable ? "-wal" : "")
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: unreadable)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: unreadable) }
        #expect(throws: CocoaError.self) { _ = try PrivateClone(of: path, copyFile: log.copy) }
        #expect(log.databases.isEmpty)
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

    @Test(arguments: [
        (SQLITE_NOTADB, UInt64(0), Data(repeating: 0xFF, count: 16)),
        (SQLITE_CORRUPT, UInt64(100), Data(repeating: 0xFF, count: 8)),
    ])
    func copyThatSQLiteCannotReadIsReportedAsDamaged(code: Int32, offset: UInt64, garbage: Data) throws {
        let damage: PrivateClone.CopyFile = { [log] source, destination in
            try log.copy(source, destination)
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: destination))
            defer { try? handle.close() }
            try handle.seek(toOffset: offset)
            try handle.write(contentsOf: garbage)
        }
        let probe = fixture.home.root + "/probe.db"
        try damage(path, probe)
        try Data().write(to: URL(fileURLWithPath: probe + "-wal"))
        #expect(try primaryCode { _ = try SQLiteReader(path: probe).count("PRAGMA quick_check(1)") } == code)

        let error = #expect(throws: CatalogError.self) { _ = try PrivateClone(of: path, copyFile: damage) }
        guard case .snapshotDamaged(database: "catalog.db", _) = error else {
            Issue.record("unexpected error: \(String(describing: error))")
            return
        }
        #expect(log.databases.count == 2)
        #expect(log.leftovers == [fixture.home.root])
    }

    @Test func copyThatCannotBeOpenedIsNotReportedAsDamaged() throws {
        try Data().write(to: URL(fileURLWithPath: path + "-wal"))
        let code = try primaryCode {
            _ = try PrivateClone(of: path) { source, destination in
                guard destination.hasSuffix("-wal") else { return try log.copy(source, destination) }
                try FileManager.default.createDirectory(atPath: destination, withIntermediateDirectories: false)
            }
        }
        #expect(code == SQLITE_CANTOPEN)
        #expect(log.leftovers.isEmpty)
    }

    @Test func cancelledBeforeTheCopyCopiesNothing() async {
        let clone = Task { [path, log] in
            withUnsafeCurrentTask { $0?.cancel() }
            _ = try PrivateClone(of: path, copyFile: log.copy)
        }
        await #expect(throws: CancellationError.self) { try await clone.value }
        #expect(log.databases.isEmpty)
    }

    @Test func cancelledDuringTheCopyLeavesNothingBehind() async {
        let clone = Task { [path, log] in
            _ = try PrivateClone(of: path) { source, destination in
                try log.copy(source, destination)
                withUnsafeCurrentTask { $0?.cancel() }
            }
        }
        await #expect(throws: CancellationError.self) { try await clone.value }
        #expect(log.databases.count == 1)
        #expect(log.leftovers.isEmpty)
    }

    @Test func cancelledCheckIsNotReportedAsDamaged() async throws {
        try CatalogWriter(path: path).execute("""
            CREATE TABLE filler AS
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 200000) SELECT i FROM n
            """)
        let clone = try PrivateClone(of: path)
        let check = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            _ = try CloneCheck.run(on: clone.database)
        }
        await #expect(throws: CancellationError.self) { try await check.value }
    }

    @Test func symlinkedLogIsCopiedAsARegularFile() throws {
        let writer = try CatalogWriter(path: path)
        try writer.execute("PRAGMA wal_autocheckpoint=0; UPDATE files SET hidden_at = 'x'")
        let live = try SyntheticHome()
        let (linked, target) = (live.home.catalogDatabase, live.home.root + "/moved.log")
        try FileManager.default.removeItem(atPath: linked)
        try FileManager.default.copyItem(atPath: path, toPath: linked)
        try FileManager.default.copyItem(atPath: path + "-wal", toPath: target)
        try FileManager.default.createSymbolicLink(atPath: linked + "-wal", withDestinationPath: target)
        let before = try live.footprint()

        let clone = try PrivateClone(of: linked, copyFile: log.copy)
        for file in [clone.database, clone.database + "-wal"] {
            #expect(try FileManager.default.attributesOfItem(atPath: file)[.type] as? FileAttributeType == .typeRegular)
        }
        #expect(try visibleFiles(clone) == 0)
        #expect(try live.footprint() == before)

        try touch(target)
        #expect(SourceSignature(path: linked) != clone.source)
    }

    @Test(arguments: ["missing.log", "."])
    func logLinkedToAnythingButAFileIsRefused(_ target: String) throws {
        try FileManager.default.createSymbolicLink(atPath: path + "-wal", withDestinationPath: target)
        #expect(throws: CatalogError.sourceKeepsChanging(database: "catalog.db")) {
            _ = try PrivateClone(of: path, copyFile: log.copy)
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

    @Test func connectionsToOneSourceShareItsClone() async throws {
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion, copyFile: log.copy)
        try await source.open()
        let connections = [CatalogConnection(source: source), CatalogConnection(source: source)]
        for connection in connections { _ = try connection.current() }
        #expect(log.databases.count == 1)
        try CatalogWriter(path: path).execute("UPDATE files SET hidden_at = 'x'")
        await source.refresh(immediately: true)
        for connection in connections {
            #expect(try connection.current().reader.count("SELECT COUNT(*) FROM files WHERE hidden_at IS NULL") == 0)
        }
        #expect(log.databases.count == 2)
        #expect(log.leftovers.count == 1)
    }
}
