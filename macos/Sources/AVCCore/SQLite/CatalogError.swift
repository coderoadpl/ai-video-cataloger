import Foundation

public enum CatalogError: Error, Equatable, Sendable {
    case databaseMissing(database: String)
    case migrationRequired(database: String, found: Int, supported: Int)
    case snapshotIncompatible(database: String, found: Int, supported: Int)
    case writeRejected(sql: String)
    case unboundParameter(name: String)
    case emptySearchQuery
    case relevanceRequiresQuery
    case sqlite(code: Int32, message: String)
}

extension CatalogError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .databaseMissing(let database):
            "No catalog database (\(database)) exists yet. Analyse a folder in AI Video Cataloger first."
        case .migrationRequired(let database, let found, let supported):
            "\(database) uses schema \(found); this reader needs \(supported). Open AI Video Cataloger once so it can migrate the catalog."
        case .snapshotIncompatible(let database, let found, let supported):
            "\(database) uses schema \(found), newer than the supported \(supported). Update this app."
        case .writeRejected:
            "The native reader refused a statement that could modify the catalog."
        case .unboundParameter(let name):
            "SQL parameter \(name) has no value."
        case .emptySearchQuery:
            "Search query must contain at least one searchable term"
        case .relevanceRequiresQuery:
            "Sort 'relevance' requires a query"
        case .sqlite(let code, let message):
            "SQLite error \(code): \(message)"
        }
    }
}
