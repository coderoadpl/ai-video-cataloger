import Foundation

struct SplitMix64: RandomNumberGenerator {
    var state: UInt64

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var mixed = state
        mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
        mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
        return mixed ^ (mixed >> 31)
    }

    mutating func index(below bound: Int) -> Int { Int(next() % UInt64(bound)) }

    mutating func unit() -> Double { Double(next() >> 11) / Double(1 << 53) }
}

struct SyntheticText {
    struct Location {
        let name: String
        let region: String
        let country: String
        let code: String
        let latitude: Double
        let longitude: Double
    }

    static let words = [
        "wakacje", "wakacyjny", "wachlarz", "wagon", "walizka", "waniliowy", "warsztat", "wataha",
        "beach", "birthday", "boat", "bridge", "camp", "canyon", "city", "coast",
        "dinner", "evening", "family", "forest", "garden", "harbour", "hiking", "holiday",
        "island", "kitchen", "lake", "market", "morning", "mountain", "museum", "night",
        "party", "picnic", "portrait", "river", "road", "sailing", "skiing", "snow",
        "street", "sunset", "terrace", "train", "travel", "valley", "village", "winter",
    ]

    static let tags = [
        "beach", "boat", "camp", "city", "family", "forest", "garden", "hiking", "holiday", "lake", "market",
        "mountain", "museum", "night", "party", "picnic", "portrait", "river", "sailing", "skiing", "snow",
        "street", "sunset", "train", "travel", "valley", "village", "wakacje", "wakacje-letnie", "walizka",
        "warsztat", "winter",
    ]

    static let aliases = ["seaside": "beach", "sea shore": "beach", "hills": "mountain"]

    static let locations = [
        Location(name: "Northport", region: "North Shore", country: "Exampleland", code: "EX", latitude: 54.4, longitude: 18.6),
        Location(name: "Southbay", region: "South Shore", country: "Exampleland", code: "EX", latitude: 43.7, longitude: 7.3),
        Location(name: "Eastfield", region: "Plains", country: "Samplestan", code: "SX", latitude: 35.7, longitude: 139.7),
        Location(name: "Westhill", region: "Highlands", country: "Samplestan", code: "SX", latitude: 40.7, longitude: -74),
        Location(name: "Lakeside", region: "Lowlands", country: "Testonia", code: "TX", latitude: -33.9, longitude: 151.2),
        Location(name: "Riverton", region: "Delta", country: "Testonia", code: "TX", latitude: -22.9, longitude: -43.2),
    ]

    var random: SplitMix64

    mutating func sentence(_ count: Int) -> String {
        (0..<count).map { _ in Self.words[random.index(below: Self.words.count)] }.joined(separator: " ")
    }

    mutating func tagIndexes(_ count: Int) -> [Int] {
        var picked: [Int] = []
        while picked.count < count {
            let candidate = random.index(below: Self.tags.count)
            if !picked.contains(candidate) { picked.append(candidate) }
        }
        return picked
    }
}
