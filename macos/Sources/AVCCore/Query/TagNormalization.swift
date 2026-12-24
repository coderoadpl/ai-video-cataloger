import Foundation

enum TagNormalization {
    private static let maximumLength = 40
    private static let transliterations: [Unicode.Scalar: String] = [
        "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ø": "o", "Ø": "O",
        "æ": "ae", "Æ": "AE", "ß": "ss", "ẞ": "SS",
    ]

    static func normalize(_ value: String) -> String {
        var ascii = ""
        for scalar in value.decomposedStringWithCanonicalMapping.unicodeScalars where !scalar.isMark {
            ascii += transliterations[scalar] ?? String(scalar)
        }
        let words = ascii.lowercased().unicodeScalars
            .map { $0.isASCII && ($0.properties.isAlphabetic || $0.properties.numericType != nil) ? Character($0) : "-" }
            .split(separator: "-")
            .map { String($0) }
        let joined = words.joined(separator: "-").prefix(maximumLength)
        return joined.hasSuffix("-") ? String(joined.dropLast()) : String(joined)
    }

    static func lookupCandidates(for term: String) -> [String] {
        [term, term.lowercased(), normalize(term)].filter { !$0.isEmpty }.uniqued()
    }
}

private extension Unicode.Scalar {
    var isMark: Bool {
        switch properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: true
        default: false
        }
    }
}
