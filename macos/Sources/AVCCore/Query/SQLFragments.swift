import Foundation

struct FingerprintSet {
    enum Coverage {
        case exact
        case superset
    }

    let select: String
    let coverage: Coverage
}

struct SQLConditions {
    let alias: String
    private(set) var clauses: [String] = []
    private(set) var sets: [FingerprintSet] = []
    private(set) var parameters: [String: SQLiteValue] = [:]

    init(alias: String) { self.alias = alias }

    mutating func add(_ clause: String, _ values: [String: SQLiteValue] = [:]) {
        clauses.append("(\(clause))")
        parameters.merge(values) { _, new in new }
    }

    mutating func restrict(
        to select: String, coverage: FingerprintSet.Coverage = .exact, _ values: [String: SQLiteValue] = [:]
    ) {
        sets.append(FingerprintSet(select: select, coverage: coverage))
        parameters.merge(values) { _, new in new }
    }

    func whereClause(prefixedBy leading: [String] = []) -> String {
        let all = leading + sets.filter { $0.coverage == .exact }.map(membership) + clauses
        return all.isEmpty ? "" : "WHERE " + all.joined(separator: " AND ")
    }

    func drivenByFirstSet() -> (select: String, remaining: SQLConditions)? {
        guard let first = sets.first else { return nil }
        var remaining = self
        remaining.sets.removeFirst()
        return (first.select, remaining)
    }

    private func membership(_ set: FingerprintSet) -> String {
        "\(alias).fingerprint IN (\(set.select))"
    }

    func parameters(adding extra: [String: SQLiteValue]) -> [String: SQLiteValue] {
        parameters.merging(extra) { _, new in new }
    }
}

extension SQLiteValue {
    static func jsonList(_ values: [String]) throws -> SQLiteValue {
        .text(String(decoding: try JSONEncoder().encode(values), as: UTF8.self))
    }

    static func jsonList(_ values: [Int]) -> SQLiteValue {
        .text("[" + values.map(String.init).joined(separator: ",") + "]")
    }
}

extension HiddenScope {
    func clause(alias: String) -> String? {
        switch self {
        case .exclude: "\(alias).hidden_at IS NULL"
        case .only: "\(alias).hidden_at IS NOT NULL"
        case .include: nil
        }
    }
}

enum CollectionOrder {
    static func orderBy(_ sort: CollectionSort, alias: String, displayName: String) -> String {
        let tail = "\(alias).file_name ASC, \(alias).fingerprint ASC"
        return switch sort {
        case .nameAscending where displayName == "\(alias).file_name": tail
        case .nameAscending: "\(displayName) ASC, \(tail)"
        case .capturedAscending: "\(alias).captured_at IS NULL, \(alias).captured_at ASC, \(tail)"
        case .capturedDescending, .relevance: "\(alias).captured_at IS NULL, \(alias).captured_at DESC, \(tail)"
        }
    }

    static func after(_ anchor: RowAnchor, _ sort: CollectionSort, alias: String, displayName: String) -> String {
        let nameTail = "(\(alias).file_name > $afterFileName OR (\(alias).file_name = $afterFileName AND \(alias).fingerprint > $afterFingerprint))"
        if sort == .nameAscending {
            guard displayName != "\(alias).file_name" else { return nameTail }
            return "(\(displayName) > $afterDisplayName OR (\(displayName) = $afterDisplayName AND \(nameTail)))"
        }
        guard anchor.capturedAt != nil else { return "\(alias).captured_at IS NULL AND \(nameTail)" }
        let comparison = sort == .capturedAscending ? ">" : "<"
        return """
        (\(alias).captured_at IS NULL) > 0 OR ((\(alias).captured_at IS NULL) = 0 AND (\(alias).captured_at \(comparison) $afterCaptured
          OR (\(alias).captured_at = $afterCaptured AND \(nameTail))))
        """
    }

    static func parameters(_ anchor: RowAnchor) -> [String: SQLiteValue] {
        [
            "$afterCaptured": .optional(anchor.capturedAt),
            "$afterFileName": .text(anchor.fileName),
            "$afterDisplayName": .text(anchor.displayName),
            "$afterFingerprint": .text(anchor.fingerprint),
        ]
    }
}

func splitTags(_ text: String) -> [String] {
    text.split(separator: "\n").map(String.init)
}
