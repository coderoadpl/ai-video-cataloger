import Foundation

struct ParsedSearch: Sendable, Hashable {
    enum Part: Sendable, Hashable {
        case phrase([String])
        case term(String, isPrefix: Bool)
    }

    let parts: [Part]
    let rankingTerms: [String]

    init(_ query: String) throws {
        var parts: [Part] = []
        var terms: [String] = []
        for (index, segment) in query.split(separator: "\"", omittingEmptySubsequences: false).enumerated() {
            let isQuoted = index % 2 == 1
            if isQuoted {
                let tokens = Self.tokens(in: String(segment)).map(\.text)
                guard !tokens.isEmpty else { continue }
                terms += tokens
                parts.append(.phrase(tokens))
            } else {
                for token in Self.tokens(in: String(segment)) {
                    terms.append(token.text)
                    parts.append(.term(token.text, isPrefix: token.isPrefix))
                }
            }
        }
        guard !parts.isEmpty else { throw CatalogError.emptySearchQuery }
        self.parts = parts
        rankingTerms = terms.uniqued()
    }

    func matchExpression(equivalents: [String: [String]], broad: Bool) -> String {
        parts.map { part in
            switch part {
            case .phrase(let tokens):
                return "\"\(tokens.joined(separator: " "))\""
            case .term(let token, let isPrefix):
                let term = broad || isPrefix ? token + "*" : token
                let alternatives = (equivalents[token] ?? []).compactMap(Self.renderEquivalent)
                return alternatives.isEmpty ? term : "(\(([term] + alternatives).joined(separator: " OR ")))"
            }
        }
        .joined(separator: " AND ")
    }

    private static func renderEquivalent(_ equivalent: String) -> String? {
        let tokens = tokens(in: equivalent).map(\.text)
        switch tokens.count {
        case 0: return nil
        case 1: return tokens[0]
        default: return "\"\(tokens.joined(separator: " "))\""
        }
    }

    private static func tokens(in text: String) -> [(text: String, isPrefix: Bool)] {
        var tokens: [(text: String, isPrefix: Bool)] = []
        var current = String.UnicodeScalarView()
        func flush(isPrefix: Bool) {
            guard !current.isEmpty else { return }
            tokens.append((String(current), isPrefix))
            current = String.UnicodeScalarView()
        }
        for scalar in text.lowercased().unicodeScalars {
            if scalar.isLetterOrNumber {
                current.append(scalar)
            } else {
                flush(isPrefix: scalar == "*")
            }
        }
        flush(isPrefix: false)
        return tokens
    }
}

private extension Unicode.Scalar {
    var isLetterOrNumber: Bool {
        switch properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
            true
        default:
            false
        }
    }
}

extension Sequence where Element: Hashable {
    func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
