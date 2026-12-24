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

    func digests() throws -> [String: String] {
        let names = try FileManager.default.contentsOfDirectory(atPath: home.root)
        return try Dictionary(uniqueKeysWithValues: names.map { name in
            let data = try Data(contentsOf: URL(fileURLWithPath: home.root + "/" + name))
            return (name, SHA256.hash(data: data).description)
        })
    }
}

final class CatalogWriter {
    private let handle: OpaquePointer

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
