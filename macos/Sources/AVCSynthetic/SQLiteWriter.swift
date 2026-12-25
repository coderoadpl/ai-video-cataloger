import AVCCore
import Foundation
import SQLite3

struct SyntheticCatalogError: Error, CustomStringConvertible {
    let description: String
}

final class SQLiteWriter {
    private let handle: OpaquePointer
    private var statements: [String: OpaquePointer] = [:]

    init(path: String) throws {
        var opened: OpaquePointer?
        guard sqlite3_open_v2(path, &opened, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK, let opened else {
            sqlite3_close_v2(opened)
            throw SyntheticCatalogError(description: "cannot create \((path as NSString).lastPathComponent)")
        }
        handle = opened
        try execute("PRAGMA journal_mode = WAL")
        try execute("PRAGMA synchronous = OFF")
        try execute("PRAGMA cache_size = -262144")
    }

    // Apple's SQLite keeps the -wal file after the last close; the Node builds used by the Electron app delete it.
    deinit {
        var persistsLog: Int32 = 0
        sqlite3_file_control(handle, "main", SQLITE_FCNTL_PERSIST_WAL, &persistsLog)
        for statement in statements.values { sqlite3_finalize(statement) }
        sqlite3_close_v2(handle)
    }

    var changedRows: Int { Int(sqlite3_changes(handle)) }

    func execute(_ sql: String) throws {
        guard sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK else { throw failure(sql) }
    }

    func transaction(_ body: () throws -> Void) throws {
        try execute("BEGIN IMMEDIATE")
        try body()
        try execute("COMMIT")
    }

    func insert(into table: String, _ values: KeyValuePairs<String, SQLiteValue>) throws {
        let columns = values.map(\.key)
        let sql = """
        INSERT INTO \(table) (\(columns.joined(separator: ", ")))
        VALUES (\(columns.map { _ in "?" }.joined(separator: ", ")))
        """
        let statement = try prepared(sql)
        defer { sqlite3_reset(statement) }
        for (index, value) in values.enumerated() {
            guard SQLiteReader.bind(value.value, at: Int32(index + 1), of: statement) == SQLITE_OK else { throw failure(sql) }
        }
        guard sqlite3_step(statement) == SQLITE_DONE else { throw failure(sql) }
    }

    private func prepared(_ sql: String) throws -> OpaquePointer {
        if let cached = statements[sql] { return cached }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK, let statement else { throw failure(sql) }
        statements[sql] = statement
        return statement
    }

    private func failure(_ sql: String) -> SyntheticCatalogError {
        SyntheticCatalogError(description: "\(String(cString: sqlite3_errmsg(handle))) in \(sql.prefix(120))")
    }
}
