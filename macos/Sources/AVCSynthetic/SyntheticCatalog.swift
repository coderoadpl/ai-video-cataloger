import AVCCore
import Foundation

public enum SyntheticCatalog {
    static let libraryRoot = "/synthetic/library"
    static let primaryConfig = "cfg_000000000001"
    static let secondaryConfig = "cfg_000000000002"

    public static func create(in home: CatalogHome, profile: SyntheticProfile) throws {
        try FileManager.default.createDirectory(atPath: home.root, withIntermediateDirectories: true)
        try seedVideos(at: home.catalogDatabase, profile)
        try seedPhotos(at: home.photosDatabase, profile)
    }

    public static func requireSynthetic(_ home: CatalogHome) async throws {
        let folders = try await CatalogLibrary(home: home).folderPaths()
        guard !folders.videos.isEmpty,
              (folders.videos + folders.photos).allSatisfy({ $0.hasPrefix(libraryRoot + "/") }) else {
            throw SyntheticCatalogError(description: "refusing to write: the catalog is not a synthetic one")
        }
    }

    static func timestamp(_ index: Int, _ profile: SyntheticProfile) -> String {
        let start = Date(timeIntervalSince1970: 1_704_067_200)
        return start.addingTimeInterval(Double(index * profile.minutesBetweenFiles * 60))
            .formatted(.iso8601.year().month().day().time(includingFractionalSeconds: true))
    }

    static func videoFolder(_ index: Int) -> (id: String, path: String, name: String) {
        let name = "album-" + padded(index, 4)
        return ("folder-" + padded(index, 4), "\(libraryRoot)/\(2015 + index % 10)/\(name)", name)
    }

    static func photoFolderPath(_ index: Int) -> String {
        index % 4 == 0 ? videoFolder(index).path : "\(libraryRoot)/photos/roll-\(padded(index, 4))"
    }

    static func padded(_ value: Int, _ width: Int) -> String {
        let digits = String(value)
        return String(repeating: "0", count: max(0, width - digits.count)) + digits
    }

    static func schema(_ name: String) throws -> String {
        guard let url = Bundle.module.url(forResource: name, withExtension: "sql") else {
            throw SyntheticCatalogError(description: "missing schema resource \(name)")
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    static func insertConfigs(_ writer: SQLiteWriter, table: String, _ profile: SyntheticProfile) throws {
        for (id, label) in [(primaryConfig, "Balanced"), (secondaryConfig, "Detailed")] {
            try writer.insert(into: table, [
                "config_id": .text(id), "label": .text(label),
                "first_seen_at": .text(timestamp(0, profile)), "last_used_at": .text(timestamp(0, profile)),
            ])
        }
    }

    static func insertTags(_ writer: SQLiteWriter, tags: String, aliases: String) throws {
        for (index, name) in SyntheticText.tags.enumerated() {
            try writer.insert(into: tags, ["tag_id": .optional(index + 1), "name": .text(name)])
        }
        for (alias, name) in SyntheticText.aliases.sorted(by: { $0.key < $1.key }) {
            guard let index = SyntheticText.tags.firstIndex(of: name) else { continue }
            try writer.insert(into: aliases, ["alias": .text(alias), "tag_id": .optional(index + 1)])
        }
    }
}
