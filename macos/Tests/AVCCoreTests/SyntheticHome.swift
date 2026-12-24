import AVCCore
import AVCSynthetic
import CryptoKit
import Foundation
import SQLite3
import Testing

final class SyntheticHome: Sendable {
    let home: CatalogHome

    init(profile: SyntheticProfile = .small) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("avc-tests-\(UUID().uuidString)")
        home = CatalogHome(homeDirectory: directory.path)
        try SyntheticCatalog.create(in: home, profile: profile)
    }

    deinit {
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: home.root)
        try? FileManager.default.removeItem(atPath: home.homeDirectory)
    }

    func library() async throws -> CatalogLibrary {
        try await CatalogLibrary(home: home)
    }

    func footprint() throws -> [String: FileState] {
        let names = try FileManager.default.contentsOfDirectory(atPath: home.root)
        var states = try Dictionary(uniqueKeysWithValues: names.map { ($0, try FileState(path: home.root + "/" + $0)) })
        states["."] = try FileState(path: home.root)
        return states
    }
}

struct FileState: Equatable {
    let inode: UInt64
    let size: Int64
    let modifiedSeconds: Int
    let modifiedNanoseconds: Int
    let digest: String?

    init(path: String) throws {
        var info = stat()
        try #require(stat(path, &info) == 0)
        inode = info.st_ino
        size = info.st_size
        modifiedSeconds = info.st_mtimespec.tv_sec
        modifiedNanoseconds = info.st_mtimespec.tv_nsec
        let isDirectory = info.st_mode & S_IFMT == S_IFDIR
        digest = isDirectory ? nil : SHA256.hash(data: try Data(contentsOf: URL(fileURLWithPath: path))).description
    }
}

final class CatalogWriter: Sendable {
    nonisolated(unsafe) private let handle: OpaquePointer

    init(path: String) throws {
        var opened: OpaquePointer?
        try #require(sqlite3_open_v2(path, &opened, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK)
        handle = try #require(opened)
    }

    deinit { sqlite3_close_v2(handle) }

    func execute(_ sql: String) throws {
        try #require(sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK, "\(String(cString: sqlite3_errmsg(handle)))")
    }
}
