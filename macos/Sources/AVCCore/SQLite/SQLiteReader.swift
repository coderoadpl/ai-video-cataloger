import Foundation
import SQLite3
import Synchronization

final class CancellationSignal: Sendable {
    private let raised = Atomic(false)

    var isRaised: Bool { Task.isCancelled || raised.load(ordering: .relaxed) }

    func raise() { raised.store(true, ordering: .relaxed) }
}

public final class SQLiteReader {
    private static let busyTimeoutMilliseconds: Int32 = 2000
    private static let statementCacheLimit = 64
    private static let instructionsBetweenCancellationChecks: Int32 = 20_000

    private let handle: OpaquePointer
    private let cancellation: CancellationSignal
    private var statements: [String: OpaquePointer] = [:]
    var cachedStatementCount: Int { statements.count }

    init(path: String, cancellation: CancellationSignal = CancellationSignal()) throws {
        self.cancellation = cancellation
        var opened: OpaquePointer?
        let code = sqlite3_open_v2(path, &opened, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil)
        guard code == SQLITE_OK, let opened else {
            let message = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "cannot open database"
            sqlite3_close_v2(opened)
            throw CatalogError.sqlite(code: code, message: message)
        }
        handle = opened
        sqlite3_busy_timeout(handle, Self.busyTimeoutMilliseconds)
        for pragma in ["query_only=ON", "temp_store=MEMORY", "cache_size=-32768", "mmap_size=268435456"] {
            let result = sqlite3_exec(handle, "PRAGMA \(pragma)", nil, nil, nil)
            guard result == SQLITE_OK else { throw lastError(result) }
        }
        sqlite3_progress_handler(
            handle, Self.instructionsBetweenCancellationChecks,
            { Unmanaged<CancellationSignal>.fromOpaque($0!).takeUnretainedValue().isRaised ? 1 : 0 },
            Unmanaged.passUnretained(cancellation).toOpaque()
        )
    }

    deinit {
        for statement in statements.values { sqlite3_finalize(statement) }
        sqlite3_close_v2(handle)
    }

    public func forEach(
        _ sql: String,
        _ parameters: [String: SQLiteValue] = [:],
        _ body: (borrowing SQLiteRow) throws -> Void
    ) throws {
        let statement = try prepared(sql)
        defer {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
        }
        try bind(parameters, to: statement)
        let row = SQLiteRow(statement: statement)
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: try body(row)
            case SQLITE_DONE: return
            case let code: throw lastError(code)
            }
        }
    }

    public func query<Element>(
        _ sql: String,
        _ parameters: [String: SQLiteValue] = [:],
        _ transform: (borrowing SQLiteRow) throws -> Element
    ) throws -> [Element] {
        var elements: [Element] = []
        try forEach(sql, parameters) { elements.append(try transform($0)) }
        return elements
    }

    public func first<Element>(
        _ sql: String,
        _ parameters: [String: SQLiteValue] = [:],
        _ transform: (borrowing SQLiteRow) throws -> Element
    ) throws -> Element? {
        try query(sql, parameters, transform).first
    }

    public func count(_ sql: String, _ parameters: [String: SQLiteValue] = [:]) throws -> Int {
        try first(sql, parameters) { $0.int(0) } ?? 0
    }

    public func snapshot<Result>(_ body: () throws -> Result) throws -> Result {
        try control("BEGIN DEFERRED")
        do {
            let result = try body()
            try control("COMMIT")
            return result
        } catch {
            sqlite3_exec(handle, "ROLLBACK", nil, nil, nil)
            throw error
        }
    }

    func dropVirtualTableModules() {
        sqlite3_drop_modules(handle, nil)
    }

    private func control(_ sql: String) throws {
        let code = sqlite3_exec(handle, sql, nil, nil, nil)
        guard code == SQLITE_OK else { throw lastError(code) }
    }

    private func prepared(_ sql: String) throws -> OpaquePointer {
        if let cached = statements[sql] { return cached }
        var statement: OpaquePointer?
        let code = sqlite3_prepare_v3(handle, sql, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, nil)
        guard code == SQLITE_OK, let statement else { throw lastError(code) }
        guard sqlite3_stmt_readonly(statement) != 0 else {
            sqlite3_finalize(statement)
            throw CatalogError.writeRejected(sql: sql)
        }
        if statements.count >= Self.statementCacheLimit {
            for (key, idle) in statements where sqlite3_stmt_busy(idle) == 0 {
                sqlite3_finalize(idle)
                statements[key] = nil
            }
        }
        statements[sql] = statement
        return statement
    }

    private func bind(_ parameters: [String: SQLiteValue], to statement: OpaquePointer) throws {
        let total = sqlite3_bind_parameter_count(statement)
        guard total > 0 else { return }
        for index in 1...total {
            guard let rawName = sqlite3_bind_parameter_name(statement, index) else {
                throw CatalogError.unboundParameter(name: "#\(index)")
            }
            let name = String(cString: rawName)
            guard let value = parameters[name] else { throw CatalogError.unboundParameter(name: name) }
            let code = Self.bind(value, at: index, of: statement)
            guard code == SQLITE_OK else { throw lastError(code) }
        }
    }

    package static func bind(_ value: SQLiteValue, at index: Int32, of statement: OpaquePointer) -> Int32 {
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        switch value {
        case .null: return sqlite3_bind_null(statement, index)
        case .integer(let integer): return sqlite3_bind_int64(statement, index, integer)
        case .real(let real): return sqlite3_bind_double(statement, index, real)
        case .text(let text):
            return sqlite3_bind_text(statement, index, text, Int32(text.utf8.count), transient)
        case .blob(let bytes):
            return sqlite3_bind_blob(statement, index, bytes, Int32(bytes.count), transient)
        }
    }

    private func lastError(_ code: Int32) -> any Error {
        if code & 0xFF == SQLITE_INTERRUPT, cancellation.isRaised { return CancellationError() }
        return CatalogError.sqlite(code: code, message: String(cString: sqlite3_errmsg(handle)))
    }
}
