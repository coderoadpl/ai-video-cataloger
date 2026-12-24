import Foundation

struct SourceDialect {
    struct Weight {
        let column: Int32
        let points: Int
    }

    let table: String
    let alias: String
    let searchDocuments: String
    let searchIndex: String
    let joins: String
    let displayName: String
    let columns: String
    let requiredClause: String?
    let rankingColumns: String
    let weights: [Weight]
    let precedes: @Sendable (RankedMatch, RankedMatch) -> Bool

    var matchedFrom: String {
        """
        FROM \(searchIndex)
        CROSS JOIN \(searchDocuments) sd ON sd.docid = \(searchIndex).docid
        CROSS JOIN \(table) \(alias) ON \(alias).fingerprint = sd.fingerprint
        \(joins)
        """
    }

    var snippet: String { "snippet(\(searchIndex), '<mark>', '</mark>', ' ... ', -1, 12)" }
}

struct SourcePager {
    static let sortedInMemoryLimit = 2000

    let database: CatalogDatabase
    let dialect: SourceDialect
    let item: (borrowing SQLiteRow) -> CollectionItem

    private var reader: SQLiteReader { database.reader }

    func page(_ request: SourceRequest, conditions: SQLConditions, match: String?) throws -> SourcePage {
        guard let match else { return try unmatchedPage(request, conditions) }
        if request.sort == .relevance {
            return try rankedPage(request, conditions, match: match)
        }
        return try orderedMatchPage(request, conditions, match: match)
    }

    func fingerprints(_ conditions: SQLConditions, match: String?) throws -> [String] {
        let select = "SELECT \(dialect.alias).fingerprint"
        let required = [dialect.requiredClause].compactMap(\.self)
        guard let match else {
            return try reader.query(
                "\(select) FROM \(dialect.table) \(dialect.alias) \(dialect.joins) \(conditions.whereClause(prefixedBy: required))",
                conditions.parameters
            ) { $0.string(0) }
        }
        return try reader.query(
            "\(select) \(dialect.matchedFrom) \(conditions.whereClause(prefixedBy: ["\(dialect.searchIndex) MATCH $match"] + required))",
            conditions.parameters(adding: ["$match": .text(match)])
        ) { $0.string(0) }
    }

    private func unmatchedPage(_ request: SourceRequest, _ conditions: SQLConditions) throws -> SourcePage {
        let leading = [dialect.requiredClause].compactMap(\.self)
        let needsDocument = request.sort == .nameAscending && dialect.displayName.contains("sd.")
        let scan = (source: "FROM \(dialect.table) \(dialect.alias) \(dialect.joins)", conditions: conditions)
        let lookup = conditions.drivenByFirstSet().map { driver in
            (
                source: """
                FROM (\(driver.select)) matching
                CROSS JOIN \(dialect.table) \(dialect.alias) ON \(dialect.alias).fingerprint = matching.fingerprint
                \(dialect.joins)
                """,
                conditions: driver.remaining
            )
        }
        let counted = lookup ?? scan
        let total = try database.cachedCount(
            "SELECT COUNT(*) \(counted.source) \(counted.conditions.whereClause(prefixedBy: leading))",
            conditions.parameters
        )
        guard request.limit > 0, total > 0 else { return SourcePage(total: total) }

        let (source, listed) = total <= Self.sortedInMemoryLimit ? counted : scan
        let window = window(for: request, listed)
        let document = "LEFT JOIN \(dialect.searchDocuments) sd ON sd.fingerprint = \(dialect.alias).fingerprint"
        let fingerprints = try reader.query(
            """
            SELECT \(dialect.alias).fingerprint \(source) \(needsDocument ? document : "")
            \(window.conditions.whereClause(prefixedBy: leading))
            ORDER BY \(orderBy(request.sort)) LIMIT $limit OFFSET $offset
            """,
            window.parameters
        ) { $0.string(0) }

        let items = try reader.query(
            """
            SELECT \(dialect.columns), '' AS snippet
            FROM json_each($page) page
            CROSS JOIN \(dialect.table) \(dialect.alias) ON \(dialect.alias).fingerprint = page.value
            \(dialect.joins) \(document)
            ORDER BY page.key
            """,
            ["$page": try .jsonList(fingerprints)],
            item
        )
        return SourcePage(total: total, items: items)
    }

    private func orderedMatchPage(
        _ request: SourceRequest, _ conditions: SQLConditions, match: String
    ) throws -> SourcePage {
        let leading = ["\(dialect.searchIndex) MATCH $match", dialect.requiredClause].compactMap(\.self)
        let total = try database.cachedCount(
            "SELECT COUNT(*) \(dialect.matchedFrom) \(conditions.whereClause(prefixedBy: leading))",
            conditions.parameters(adding: ["$match": .text(match)])
        )
        guard request.limit > 0, total > 0 else { return SourcePage(total: total) }

        let window = window(for: request, conditions)
        let documents = try reader.query(
            """
            SELECT sd.docid \(dialect.matchedFrom) \(window.conditions.whereClause(prefixedBy: leading))
            ORDER BY \(orderBy(request.sort)) LIMIT $limit OFFSET $offset
            """,
            window.parameters.merging(["$match": .text(match)]) { _, new in new }
        ) { $0.int(0) }
        return SourcePage(total: total, items: try hydrate(documents, match: match))
    }

    private func rankedPage(
        _ request: SourceRequest, _ conditions: SQLConditions, match: String
    ) throws -> SourcePage {
        let leading = ["\(dialect.searchIndex) MATCH $match", dialect.requiredClause].compactMap(\.self)
        let parameters = conditions.parameters(adding: ["$match": .text(match)])
        guard request.limit > 0 else {
            let total = try database.cachedCount(
                "SELECT COUNT(*) \(dialect.matchedFrom) \(conditions.whereClause(prefixedBy: leading))", parameters
            )
            return SourcePage(total: total)
        }

        let counter = TermCounter(terms: request.search?.rankingTerms ?? [])
        var top = TopRankedMatches(limit: request.position.offset + request.limit, precedes: dialect.precedes)
        var total = 0
        try reader.forEach(
            """
            SELECT sd.docid, \(dialect.alias).fingerprint, \(dialect.alias).file_name, \(dialect.rankingColumns)
            \(dialect.matchedFrom) \(conditions.whereClause(prefixedBy: leading))
            """,
            parameters
        ) { row in
            total += 1
            var score = 0
            for weight in dialect.weights {
                score += row.withUTF8(weight.column) { counter.occurrences(in: $0) } * weight.points
            }
            if let lowest = top.lowestAcceptedScore, score < lowest { return }
            top.insert(RankedMatch(
                docID: row.int(0), score: score, fileName: row.string(2), fingerprint: row.string(1), order: total
            ))
        }
        let documents = top.sorted().dropFirst(request.position.offset).map(\.docID)
        return SourcePage(total: total, items: try hydrate(Array(documents), match: match))
    }

    private func hydrate(_ documents: [Int], match: String) throws -> [CollectionItem] {
        guard !documents.isEmpty else { return [] }
        let rows = try reader.query(
            """
            SELECT \(dialect.columns), \(dialect.snippet), sd.docid \(dialect.matchedFrom)
            WHERE \(dialect.searchIndex) MATCH $match
              AND \(dialect.searchIndex).docid IN (SELECT value FROM json_each($documents))
            """,
            ["$match": .text(match), "$documents": .jsonList(documents)]
        ) { row in (row.int(row.columnCount - 1), item(row)) }
        let byDocument = Dictionary(rows, uniquingKeysWith: { first, _ in first })
        return documents.compactMap { byDocument[$0] }
    }

    private func orderBy(_ sort: CollectionSort) -> String {
        CollectionOrder.orderBy(sort, alias: dialect.alias, displayName: dialect.displayName)
    }

    private func window(
        for request: SourceRequest, _ conditions: SQLConditions
    ) -> (conditions: SQLConditions, parameters: [String: SQLiteValue]) {
        var windowed = conditions
        if let anchor = request.position.anchor {
            windowed.add(
                CollectionOrder.after(anchor, request.sort, alias: dialect.alias, displayName: dialect.displayName),
                CollectionOrder.parameters(anchor)
            )
        }
        let offset = request.position.anchor == nil ? request.position.offset : 0
        return (windowed, windowed.parameters(adding: [
            "$limit": .optional(request.limit), "$offset": .optional(offset),
        ]))
    }
}
