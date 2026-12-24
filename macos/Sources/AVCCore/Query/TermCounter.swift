import Foundation

struct TermCounter {
    private struct Needle {
        let bytes: [UInt8]
        let firstUppercase: UInt8
    }

    private let needles: [Needle]

    init(terms: [String]) {
        needles = terms.map { Array($0.lowercased().utf8) }.filter { !$0.isEmpty }
            .map { Needle(bytes: $0, firstUppercase: Self.uppercased($0[0])) }
    }

    func occurrences(in haystack: UnsafeBufferPointer<UInt8>) -> Int {
        guard !haystack.isEmpty, !needles.isEmpty else { return 0 }
        if Self.isASCII(haystack) {
            return needles.reduce(0) { $0 + Self.countASCII($1, in: haystack) }
        }
        var lowered = String(decoding: haystack, as: UTF8.self).lowercased()
        return lowered.withUTF8 { buffer in
            needles.reduce(0) { $0 + Self.countExact($1.bytes, in: buffer) }
        }
    }

    private static func uppercased(_ byte: UInt8) -> UInt8 {
        (0x61...0x7A).contains(byte) ? byte - 0x20 : byte
    }

    private static func lowercased(_ byte: UInt8) -> UInt8 {
        (0x41...0x5A).contains(byte) ? byte + 0x20 : byte
    }

    private static func isASCII(_ buffer: UnsafeBufferPointer<UInt8>) -> Bool {
        let raw = UnsafeRawBufferPointer(buffer)
        var offset = 0
        while offset + 8 <= raw.count {
            if raw.loadUnaligned(fromByteOffset: offset, as: UInt64.self) & 0x8080_8080_8080_8080 != 0 { return false }
            offset += 8
        }
        while offset < raw.count {
            if raw[offset] >= 0x80 { return false }
            offset += 1
        }
        return true
    }

    private static func countASCII(_ needle: Needle, in haystack: UnsafeBufferPointer<UInt8>) -> Int {
        let length = needle.bytes.count
        guard haystack.count >= length else { return 0 }
        var count = 0
        var index = 0
        let last = haystack.count - length
        needle.bytes.withUnsafeBufferPointer { bytes in
            while index <= last {
                let candidate = haystack[index]
                guard candidate == bytes[0] || candidate == needle.firstUppercase else {
                    index += 1
                    continue
                }
                var matched = 1
                while matched < length, lowercased(haystack[index + matched]) == bytes[matched] { matched += 1 }
                if matched == length {
                    count += 1
                    index += length
                } else {
                    index += 1
                }
            }
        }
        return count
    }

    private static func countExact(_ needle: [UInt8], in haystack: UnsafeBufferPointer<UInt8>) -> Int {
        guard var cursor = haystack.baseAddress else { return 0 }
        let end = cursor + haystack.count
        var count = 0
        while cursor < end, let match = memmem(cursor, end - cursor, needle, needle.count) {
            count += 1
            cursor = UnsafePointer(match.assumingMemoryBound(to: UInt8.self)) + needle.count
        }
        return count
    }
}
