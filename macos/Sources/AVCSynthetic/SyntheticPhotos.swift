import AVCCore
import Foundation

extension SyntheticCatalog {
    static func photoFingerprint(_ index: Int) -> String { "pho_" + padded(index, 7) }

    static func seedPhotos(at path: String, _ profile: SyntheticProfile) throws {
        let writer = try SQLiteWriter(path: path)
        try writer.execute(try schema("photos-schema"))
        var text = SyntheticText(random: SplitMix64(state: 20_260_607))
        try writer.transaction {
            try insertConfigs(writer, table: "photo_analysis_configs", profile)
            try insertTags(writer, tags: "photo_tags", aliases: "photo_tag_aliases")
            for index in 0..<profile.folders {
                let path = photoFolderPath(index)
                try writer.insert(into: "photo_folders", [
                    "folder_id": .text(FolderIdentity.derivedID(forPath: path)), "current_path": .text(path),
                    "display_name": .text((path as NSString).lastPathComponent),
                    "first_seen_at": .text(timestamp(index, profile)), "last_seen_at": .text(timestamp(index, profile)),
                    "default_config_id": index % 3 == 1 ? .text(secondaryConfig) : .null,
                ])
            }
            try writer.insert(into: "photo_runs", [
                "run_id": "run-0001", "root": .text("\(libraryRoot)/photos"), "stage": "scan",
                "started_at": .text(timestamp(0, profile)), "files_total": .optional(profile.photos),
                "files_done": .optional(profile.photos), "files_skipped": 0, "files_failed": 0,
                "last_activity_at": .text(timestamp(1, profile)),
            ])
            for index in 0..<profile.photos { try insertPhoto(index, writer, &text, profile) }
            try writer.execute("INSERT INTO photo_search_documents_fts(photo_search_documents_fts) VALUES ('rebuild')")
        }
    }

    private static func insertPhoto(
        _ index: Int, _ writer: SQLiteWriter, _ text: inout SyntheticText, _ profile: SyntheticProfile
    ) throws {
        let fingerprint = photoFingerprint(index)
        let folderPath = photoFolderPath(index % profile.folders)
        let folderID = FolderIdentity.derivedID(forPath: folderPath)
        let location = index % 4 == 0 ? SyntheticText.locations[index / 4 % SyntheticText.locations.count] : nil
        let fileName = index % 10 == 4 ? "IMG_0001.jpg" : "IMG_\(padded(index, 5)).jpg"
        let currentPath = "\(folderPath)/\(fileName)"
        try writer.insert(into: "photos", [
            "fingerprint": .text(fingerprint), "folder_id": .text(folderID), "file_name": .text(fileName),
            "current_path": .text(currentPath), "ext": "jpg", "size": .optional(4_000_000 + index),
            "width": 6000, "height": 4000, "orientation": 1,
            "camera_make": "Example", "camera_model": "E-1", "lens": "35mm", "iso": 200, "f_number": .real(2.8),
            "exposure_time": .real(0.004), "exif_rating": index % 5 == 0 ? .optional(index / 5 % 6) : .null,
            "captured_at": index % 11 == 10 ? .null : .text(timestamp(index / 2, profile)),
            "gps_lat": .optional(location.map { $0.latitude + text.random.unit() - 0.5 }),
            "gps_lon": .optional(location.map { $0.longitude + text.random.unit() - 0.5 }),
            "place_name": .optional(location?.name),
            "place_region": .optional(location?.region),
            "place_country": .optional(location?.country),
            "place_country_code": .optional(location?.code),
            "place_distance_m": location == nil ? .null : 100,
            "place_dataset": location == nil ? .null : "synthetic",
            "discovered_at": .text(timestamp(index, profile)),
            "proxy_state": index % 12 == 11 ? "pending" : "done",
            "thumb_state": index % 12 == 11 ? "pending" : "done",
            "missing_at": index % 19 == 18 ? 1 : .null,
            "hidden_at": index % 23 == 22 ? 1 : .null,
        ])
        try insertSighting(fingerprint, path: currentPath, folderID: folderID, index, writer, profile)
        if index % 15 == 14 {
            let otherFolder = photoFolderPath((index + 1) % profile.folders)
            try insertSighting(
                fingerprint, path: "\(otherFolder)/copy-\(fileName)",
                folderID: FolderIdentity.derivedID(forPath: otherFolder), index, writer, profile
            )
        }
        let isAnalysed = index % 14 != 13
        let description = isAnalysed ? text.sentence(profile.descriptionWords) : ""
        let tags = isAnalysed ? text.tagIndexes(6) : []
        if isAnalysed {
            try writer.insert(into: "photo_analyses", [
                "fingerprint": .text(fingerprint), "config_id": .text(primaryConfig), "description": .text(description),
                "scene": "outdoor", "quality": "sharp", "language": "en", "analyzer": "synthetic",
                "model": "synthetic-1", "created_at": .text(timestamp(index, profile)),
            ])
        }
        for tag in tags {
            try writer.insert(into: "photo_file_tags", [
                "fingerprint": .text(fingerprint), "config_id": .text(primaryConfig), "tag_id": .optional(tag + 1),
            ])
        }
        try writer.insert(into: "photo_search_documents", [
            "docid": .optional(index + 1), "fingerprint": .text(fingerprint), "file_name": .text(fileName),
            "description": .text(description),
            "tags_text": .text(tags.map { SyntheticText.tags[$0] }.joined(separator: "\n")),
            "place": .text(location.map { [$0.name, $0.region, $0.country].joined(separator: "\n") } ?? ""),
        ])
    }

    private static func insertSighting(
        _ fingerprint: String, path: String, folderID: String, _ index: Int, _ writer: SQLiteWriter, _ profile: SyntheticProfile
    ) throws {
        try writer.insert(into: "photo_paths", [
            "fingerprint": .text(fingerprint), "current_path": .text(path), "folder_id": .text(folderID),
            "size": .optional(4_000_000 + index), "mtime_ms": 0, "last_seen_at": .text(timestamp(index, profile)),
        ])
    }
}
