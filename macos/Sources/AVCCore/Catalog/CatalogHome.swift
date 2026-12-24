import Foundation

public struct CatalogHome: Sendable, Hashable {
    public static let environmentKey = "AVC_HOME_DIRECTORY"
    static let directoryName = ".ai-video-cataloger"

    public let homeDirectory: String

    public init(homeDirectory: String) {
        self.homeDirectory = homeDirectory
    }

    public static func resolve(
        arguments: [String] = CommandLine.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> CatalogHome {
        if let flag = arguments.firstIndex(of: "--home"), arguments.indices.contains(flag + 1) {
            return CatalogHome(homeDirectory: arguments[flag + 1])
        }
        if let override = environment[environmentKey], !override.isEmpty {
            return CatalogHome(homeDirectory: override)
        }
        return CatalogHome(homeDirectory: NSHomeDirectory())
    }

    func reanchored(_ stored: String) -> String {
        guard !stored.hasPrefix(root), let marker = stored.range(of: "/\(Self.directoryName)/") else { return stored }
        return root + "/" + stored[marker.upperBound...]
    }

    public var root: String { homeDirectory + "/" + Self.directoryName }
    public var catalogDatabase: String { root + "/catalog.db" }
    public var photosDatabase: String { root + "/photos.db" }
    public var photoProxies: String { root + "/photo-artifacts/proxies" }
    public var photoThumbnails: String { root + "/photo-artifacts/thumbs" }
    public var readOnlyFolderMirrors: String { root + "/read-only-folders" }
}
