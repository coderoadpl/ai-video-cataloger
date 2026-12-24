import Foundation

struct TagExpansion {
    let reader: SQLiteReader
    let tagsTable: String
    let aliasesTable: String
    let candidates: (String) -> [String]

    func equivalents(for terms: [String]) throws -> [String: [String]] {
        let terms = terms.uniqued()
        guard !terms.isEmpty else { return [:] }
        let rows = try reader.query(
            """
            SELECT t.name, a.alias FROM \(tagsTable) t
            LEFT JOIN \(aliasesTable) a ON a.tag_id = t.tag_id
            WHERE t.tag_id IN (
              SELECT tag_id FROM \(tagsTable) WHERE name IN (SELECT value FROM json_each($names))
              UNION
              SELECT tag_id FROM \(aliasesTable) WHERE alias IN (SELECT value FROM json_each($names))
            )
            """,
            ["$names": try .jsonList(terms.flatMap(candidates).uniqued())]
        ) { ($0.string(0), $0.optionalString(1)) }

        var groups: [String: Set<String>] = [:]
        for (canonical, alias) in rows {
            groups[canonical, default: [canonical]].formUnion(alias.map { [$0] } ?? [])
        }
        var memberships: [String: Set<String>] = [:]
        for group in groups.values {
            for member in group { memberships[member] = group }
        }
        return Dictionary(uniqueKeysWithValues: terms.compactMap { term in
            guard let group = candidates(term).lazy.compactMap({ memberships[$0] }).first else { return nil }
            let others = group.subtracting([term]).sorted { $0.localeOrder(relativeTo: $1) == .orderedAscending }
            return (term, others)
        })
    }

    func termSets(for tags: [String]) throws -> [[String]] {
        let equivalents = try equivalents(for: tags)
        return tags.map { [$0] + (equivalents[$0] ?? []) }
    }
}
