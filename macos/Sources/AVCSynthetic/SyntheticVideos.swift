import AVCCore
import Foundation

extension SyntheticCatalog {
    static func seedVideos(at path: String, _ profile: SyntheticProfile) throws {
        let writer = try SQLiteWriter(path: path)
        try writer.execute(try schema("catalog-schema"))
        var text = SyntheticText(random: SplitMix64(state: 20_260_102))
        try writer.transaction {
            try insertConfigs(writer, table: "analysis_configs", profile)
            try insertTags(writer, tags: "tags", aliases: "tag_aliases")
            for index in 0..<profile.folders {
                let folder = videoFolder(index)
                try writer.insert(into: "folders", [
                    "folder_id": .text(folder.id), "current_path": .text(folder.path), "display_name": .text(folder.name),
                    "first_seen_at": .text(timestamp(index, profile)), "last_seen_at": .text(timestamp(index, profile)),
                    "default_config_id": index % 3 == 1 ? .text(secondaryConfig) : .null,
                ])
            }
            for index in 0..<profile.videos { try insertVideo(index, writer, &text, profile) }
            try insertPeople(writer, &text, profile)
            try writer.execute("INSERT INTO search_documents_fts(search_documents_fts) VALUES ('rebuild')")
        }
    }

    private static func videoFingerprint(_ index: Int) -> String { "vid_" + padded(index, 7) }

    private static func insertVideo(
        _ index: Int, _ writer: SQLiteWriter, _ text: inout SyntheticText, _ profile: SyntheticProfile
    ) throws {
        let fingerprint = videoFingerprint(index)
        let location = index % 3 == 0 ? SyntheticText.locations[index / 3 % SyntheticText.locations.count] : nil
        let fileName = switch index % 10 {
        case 4: "clip.mp4"
        case 5: "Łódź \(index).mov"
        case 6: "CLIP-\(index).MOV"
        default: "clip-\(text.sentence(1))-\(index).mp4"
        }
        let isDated = index % 9 != 8
        try writer.insert(into: "files", [
            "fingerprint": .text(fingerprint),
            "folder_id": .text(videoFolder(index % profile.folders).id),
            "file_name": .text(fileName),
            "size": .optional(20_000_000 + index),
            "duration_s": .real(45),
            "processed_at": .text(timestamp(index, profile)),
            "analyzer": "synthetic",
            "model": "synthetic-1",
            "gps_lat": .optional(location.map { $0.latitude + text.random.unit() - 0.5 }),
            "gps_lon": .optional(location.map { $0.longitude + text.random.unit() - 0.5 }),
            "missing_at": index % 13 == 12 ? 1 : .null,
            "selected_config_id": index % 7 == 0 ? .text(primaryConfig) : .null,
            "captured_at": isDated ? .text(timestamp(index / 2, profile)) : .null,
            "captured_at_source": isDated ? "container" : .null,
            "gps_source": location == nil ? .null : "camera",
            "place_name": .optional(location?.name),
            "place_region": .optional(location?.region),
            "place_country": .optional(location?.country),
            "place_country_code": .optional(location?.code),
            "place_distance_m": location == nil ? .null : 100,
            "place_dataset": location == nil ? .null : "synthetic",
            "width": 1920,
            "height": 1080,
            "hidden_at": index % 17 == 16 ? 1 : .null,
        ])

        let configs = index % 5 == 0 ? [primaryConfig, secondaryConfig] : [primaryConfig]
        let selected = index % 7 == 0 || index % profile.folders % 3 != 1 && index % 5 != 0 ? primaryConfig : configs.last
        for (order, config) in configs.enumerated() {
            let finalName = index % 6 == 5 ? "" : text.sentence(3).replacingOccurrences(of: " ", with: "-") + ".mp4"
            var description = text.sentence(profile.descriptionWords)
            if index % 10 == 5 { description += " Łódź nocą" }
            let transcript = index % 8 == 7 ? "" : text.sentence(profile.transcriptWords)
            let tags = text.tagIndexes(6)
            try writer.insert(into: "analyses", [
                "fingerprint": .text(fingerprint), "config_id": .text(config), "final_name": .text(finalName),
                "description": .text(description), "transcript": .text(transcript), "language": "pl",
                "analyzer": "synthetic", "model": .text("synthetic-\(order + 1)"),
                "created_at": .text(timestamp(index + order, profile)),
            ])
            for tag in tags {
                try writer.insert(into: "file_tags", [
                    "fingerprint": .text(fingerprint), "config_id": .text(config), "tag_id": .optional(tag + 1),
                ])
            }
            guard config == selected else { continue }
            try writer.insert(into: "search_documents", [
                "docid": .optional(index + 1), "fingerprint": .text(fingerprint), "file_name": .text(fileName),
                "final_name": .text(finalName), "description": .text(description), "transcript": .text(transcript),
                "tags_text": .text(tags.map { SyntheticText.tags[$0] }.joined(separator: "\n")),
                "place": .text(location.map { [$0.name, $0.region, $0.country].joined(separator: "\n") } ?? ""),
            ])
        }
    }

    private static func insertPeople(
        _ writer: SQLiteWriter, _ text: inout SyntheticText, _ profile: SyntheticProfile
    ) throws {
        let embedding = [UInt8](repeating: 1, count: 2048)
        let names = ["zoe", "Adam", "Élodie", "Bella"]
        for index in 0..<profile.people {
            let name = index % 4 == 3 ? nil : index < names.count ? names[index] : "Subject \(index)"
            try writer.insert(into: "people", [
                "person_id": .text("person_" + padded(index, 6)), "display_name": .optional(name),
                "created_at": .text(timestamp(index, profile)), "centroid": .blob(embedding), "exemplar_count": 3,
            ])
        }
        for index in 0..<profile.faceObservations {
            let isPhoto = index % 2 == 1
            let position = text.random.index(below: isPhoto ? profile.photos : profile.videos)
            try writer.insert(into: "face_observations", [
                "obs_id": .text("obs_" + padded(index, 7)),
                "fingerprint": .text(isPhoto ? photoFingerprint(position) : videoFingerprint(position)),
                "frame_ts_s": .real(1.5),
                "bbox_json": #"{"x":10,"y":10,"width":80,"height":80}"#,
                "embedding": .blob(embedding),
                "quality": .real(text.random.unit()),
                "person_id": .text("person_" + padded(index / 2 % profile.people, 6)),
                "crop_path": .text("/synthetic/previous-home/.ai-video-cataloger/faces/crops/\(index).jpg"),
                "media": isPhoto ? "photo" : "video",
            ])
        }
    }
}
