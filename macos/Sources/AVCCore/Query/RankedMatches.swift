import Foundation

struct RankedMatch {
    let docID: Int
    let score: Int
    let fileName: String
    let fingerprint: String
    let order: Int

    static func videoPrecedes(_ left: RankedMatch, _ right: RankedMatch) -> Bool {
        if left.score != right.score { return left.score > right.score }
        switch left.fileName.localeOrder(relativeTo: right.fileName) {
        case .orderedAscending: return true
        case .orderedDescending: return false
        case .orderedSame: return left.order < right.order
        }
    }

    static func photoPrecedes(_ left: RankedMatch, _ right: RankedMatch) -> Bool {
        if left.score != right.score { return left.score > right.score }
        let names = left.fileName.byteOrder(relativeTo: right.fileName)
        if names != .orderedSame { return names == .orderedAscending }
        return left.fingerprint.byteOrder(relativeTo: right.fingerprint) == .orderedAscending
    }
}

struct TopRankedMatches {
    private let limit: Int
    private let precedes: (RankedMatch, RankedMatch) -> Bool
    private var heap: [RankedMatch] = []

    init(limit: Int, precedes: @escaping (RankedMatch, RankedMatch) -> Bool) {
        self.limit = limit
        self.precedes = precedes
    }

    var lowestAcceptedScore: Int? { heap.count < limit ? nil : heap.first?.score }

    mutating func insert(_ match: RankedMatch) {
        guard limit > 0 else { return }
        if heap.count < limit {
            heap.append(match)
            siftUp(from: heap.count - 1)
        } else if precedes(match, heap[0]) {
            heap[0] = match
            siftDown()
        }
    }

    func sorted() -> [RankedMatch] { heap.sorted(by: precedes) }

    private mutating func siftUp(from start: Int) {
        var index = start
        while index > 0 {
            let parent = (index - 1) / 2
            guard precedes(heap[parent], heap[index]) else { return }
            heap.swapAt(parent, index)
            index = parent
        }
    }

    private mutating func siftDown() {
        var index = 0
        while true {
            var worst = index
            for child in [2 * index + 1, 2 * index + 2] where child < heap.count && precedes(heap[worst], heap[child]) {
                worst = child
            }
            guard worst != index else { return }
            heap.swapAt(worst, index)
            index = worst
        }
    }
}

extension String {
    private static let collationLocale = Locale(identifier: "en_US")

    func localeOrder(relativeTo other: String) -> ComparisonResult {
        if let decided = firstAlphanumericDifference(from: other) { return decided }
        return compare(other, options: [], range: nil, locale: Self.collationLocale)
    }

    private func firstAlphanumericDifference(from other: String) -> ComparisonResult? {
        for (left, right) in zip(utf8, other.utf8) where left != right {
            guard let left = left.caseFoldedAlphanumeric, let right = right.caseFoldedAlphanumeric, left != right else {
                return nil
            }
            return left < right ? .orderedAscending : .orderedDescending
        }
        return nil
    }

    // Swift's own ordering normalises to NFC first; SQLite and the TypeScript merge compare raw UTF-8 bytes.
    func byteOrder(relativeTo other: String) -> ComparisonResult {
        if utf8.elementsEqual(other.utf8) { return .orderedSame }
        return utf8.lexicographicallyPrecedes(other.utf8) ? .orderedAscending : .orderedDescending
    }
}

private extension UInt8 {
    var caseFoldedAlphanumeric: UInt8? {
        switch self {
        case 0x30...0x39, 0x61...0x7A: self
        case 0x41...0x5A: self + 0x20
        default: nil
        }
    }
}
