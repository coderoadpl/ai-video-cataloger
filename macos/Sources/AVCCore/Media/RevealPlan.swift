import Foundation

public struct OriginalFile: Sendable, Hashable {
    public let path: String
    public let isMissing: Bool

    public init(path: String, isMissing: Bool) {
        self.path = path
        self.isMissing = isMissing
    }
}

public struct RevealPlan: Sendable, Hashable {
    public private(set) var paths: [String] = []
    public private(set) var offline = 0
    public private(set) var missing = 0

    public var folderCount: Int { Set(paths.map { ($0 as NSString).deletingLastPathComponent }).count }

    public init(files: [OriginalFile], artwork: ArtworkResolver) {
        for file in files {
            switch artwork.original(atPath: file.path) {
            case .volumeOffline: offline += 1
            case .available(let path) where !file.isMissing: paths.append(path)
            case .available, .missing: missing += 1
            }
        }
    }
}
