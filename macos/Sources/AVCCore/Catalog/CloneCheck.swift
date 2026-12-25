import Foundation
import Synchronization

// Re-tokenising the full-text indexes takes most of `PRAGMA quick_check` and does not depend on the page check.
// Run side by side, the parts cover exactly what the single pragma covers.
enum CloneCheck {
    private static let cancellationPollInterval: DispatchTimeInterval = .milliseconds(20)

    static func run(on database: String, qos: DispatchQoS.QoSClass = .userInitiated) throws -> [String] {
        let pages = try SQLiteReader(path: database)
        let indexes = try pages.query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'"
        ) { $0.string(0) }
        pages.dropVirtualTableModules()

        let cancellation = CancellationSignal()
        let results = Mutex<[Result<[String], any Error>]>([])
        let group = DispatchGroup()
        for index in indexes {
            DispatchQueue.global(qos: qos).async(group: group) {
                let result = Result {
                    try SQLiteReader(path: database, cancellation: cancellation).check(index)
                }
                results.withLock { $0.append(result) }
            }
        }
        let pageResult = Result { try pages.check() }
        if case .failure = pageResult { cancellation.raise() }
        while group.wait(timeout: .now() + cancellationPollInterval) == .timedOut {
            if Task.isCancelled { cancellation.raise() }
        }
        let report = try pageResult.get()
        return try report + results.withLock { $0 }.flatMap { try $0.get() }
    }
}

private extension SQLiteReader {
    func check(_ table: String? = nil) throws -> [String] {
        let argument = table.map { "\"" + $0.replacingOccurrences(of: "\"", with: "\"\"") + "\"" } ?? "1"
        return try query("PRAGMA quick_check(\(argument))") { $0.string(0) }
    }
}
