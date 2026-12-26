import Foundation

struct VideoQueries {
    static let selectedConfig = """
    COALESCE(
      (SELECT MIN(config_id) FROM analyses WHERE fingerprint = f.fingerprint HAVING COUNT(*) = 1),
      (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint AND config_id = f.selected_config_id),
      (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint AND config_id = fo.default_config_id),
      (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint ORDER BY created_at DESC, config_id ASC LIMIT 1))
    """

    static let dialect = SourceDialect(
        table: "files",
        alias: "f",
        searchDocuments: "search_documents",
        searchIndex: "search_documents_fts",
        joins: "CROSS JOIN folders fo ON fo.folder_id = f.folder_id",
        displayName: "COALESCE(NULLIF(sd.final_name, ''), f.file_name)",
        columns: """
        f.fingerprint, f.file_name, NULLIF(sd.final_name, ''), NULLIF(sd.description, ''), sd.tags_text,
        (SELECT COUNT(*) FROM analyses av WHERE av.fingerprint = f.fingerprint),
        f.captured_at, f.missing_at, fo.folder_id, fo.current_path, fo.display_name
        """,
        requiredClause: nil,
        rankingColumns: "sd.final_name, sd.place, sd.tags_text, sd.description, sd.transcript",
        weights: [
            .init(column: 2, points: 80), .init(column: 3, points: 70), .init(column: 4, points: 55),
            .init(column: 5, points: 45), .init(column: 6, points: 30), .init(column: 7, points: 5),
        ],
        precedes: RankedMatch.videoPrecedes
    )

    let database: CatalogDatabase

    private var reader: SQLiteReader { database.reader }

    private var tagExpansion: TagExpansion {
        TagExpansion(reader: reader, tagsTable: "tags", aliasesTable: "tag_aliases") { [$0] }
    }

    private var pager: SourcePager { SourcePager(database: database, dialect: Self.dialect, item: Self.item) }

    func collectionPage(_ request: SourceRequest) throws -> SourcePage {
        try pager.page(request, conditions: conditions(for: request), match: match(for: request))
    }

    func fingerprints(matching request: SourceRequest) throws -> [String] {
        try pager.fingerprints(conditions(for: request), match: match(for: request))
    }

    private func match(for request: SourceRequest) throws -> String? {
        try request.search.map { search in
            search.matchExpression(
                equivalents: try tagExpansion.equivalents(for: search.rankingTerms), broad: request.broad
            )
        }
    }

    private func conditions(for request: SourceRequest) throws -> SQLConditions {
        let filters = request.filters
        var conditions = SQLConditions(alias: Self.dialect.alias)
        if let folderID = filters.folderID {
            conditions.restrict(
                to: "SELECT fingerprint FROM files WHERE folder_id = $folder", ["$folder": .text(folderID)]
            )
        }
        if !filters.people.isEmpty {
            conditions.restrict(
                to: """
                SELECT DISTINCT fingerprint FROM face_observations
                WHERE person_id IN (SELECT value FROM json_each($people))
                """,
                ["$people": try .jsonList(filters.people)]
            )
        }
        for (index, terms) in try tagExpansion.termSets(for: filters.tags).enumerated() {
            let name = "$tags\(index)"
            let tagIDs = """
            SELECT tag_id FROM tags WHERE name IN (SELECT value FROM json_each(\(name)))
            UNION SELECT tag_id FROM tag_aliases WHERE alias IN (SELECT value FROM json_each(\(name)))
            """
            conditions.restrict(
                to: "SELECT DISTINCT fingerprint FROM file_tags WHERE tag_id IN (\(tagIDs))", coverage: .superset
            )
            conditions.add(
                """
                EXISTS (
                  SELECT 1 FROM file_tags ft
                  WHERE ft.fingerprint = f.fingerprint AND ft.config_id = \(Self.selectedConfig)
                    AND ft.tag_id IN (\(tagIDs)))
                """,
                [name: try .jsonList(terms)]
            )
        }
        if let place = filters.place {
            conditions.add(
                """
                f.place_name LIKE $place COLLATE NOCASE OR f.place_region LIKE $place COLLATE NOCASE
                  OR f.place_country LIKE $place COLLATE NOCASE
                """,
                ["$place": .text("%\(place)%")]
            )
        }
        if let from = filters.capturedFrom {
            conditions.add("f.captured_at IS NOT NULL AND f.captured_at >= $capturedFrom", ["$capturedFrom": .text(from)])
        }
        if let to = filters.capturedTo {
            conditions.add("f.captured_at IS NOT NULL AND f.captured_at <= $capturedTo", ["$capturedTo": .text(to)])
        }
        switch filters.hasGps {
        case true?: conditions.add("f.gps_lat IS NOT NULL AND f.gps_lon IS NOT NULL")
        case false?: conditions.add("f.gps_lat IS NULL")
        case nil: break
        }
        if !request.excludedFolderIDs.isEmpty {
            conditions.add(
                "fo.folder_id NOT IN (SELECT value FROM json_each($excludedFolders))",
                ["$excludedFolders": try .jsonList(request.excludedFolderIDs)]
            )
        }
        if filters.hideUnavailable { conditions.add("f.missing_at IS NULL") }
        if let hidden = filters.hidden.clause(alias: "f") { conditions.add(hidden) }
        return conditions
    }

    private static func item(_ row: borrowing SQLiteRow) -> CollectionItem {
        let fileName = row.string(1)
        let finalName = row.optionalString(2)
        let description = row.optionalString(3)
        let snippet = row.string(11)
        return CollectionItem(
            id: MediaID(media: .video, fingerprint: row.string(0)),
            fileName: fileName,
            finalName: finalName,
            description: description,
            snippet: snippet.isEmpty ? description ?? fileName : snippet,
            tags: splitTags(row.string(4)),
            variantCount: row.int(5),
            capturedAt: row.optionalString(6),
            isMissing: !row.isNull(7),
            artwork: .video(folder: folder(row, from: 8), fileName: fileName, finalName: finalName)
        )
    }

    static func folder(_ row: borrowing SQLiteRow, from column: Int32) -> FolderReference {
        FolderReference(
            folderID: row.string(column),
            path: row.string(column + 1).precomposedStringWithCanonicalMapping,
            displayName: row.string(column + 2)
        )
    }

    func folders() throws -> [FolderReference] {
        try reader.query("SELECT folder_id, current_path, display_name FROM folders") { Self.folder($0, from: 0) }
    }

    func folderPath(for folderID: String) throws -> String? {
        try reader.first(
            "SELECT current_path FROM folders WHERE folder_id = $folder", ["$folder": .text(folderID)]
        ) { $0.string(0).precomposedStringWithCanonicalMapping }
    }

    func photoFingerprints(forPeople people: [String]) throws -> [String] {
        try reader.query(
            """
            SELECT DISTINCT fingerprint FROM face_observations
            WHERE media = 'photo' AND person_id IN (SELECT value FROM json_each($people)) ORDER BY fingerprint
            """,
            ["$people": try .jsonList(people)]
        ) { $0.string(0) }
    }

    func people(inFile fingerprint: String) throws -> [FilePerson] {
        try reader.query(
            """
            WITH ordered_people AS (
              SELECT person_id, display_name, ROW_NUMBER() OVER (ORDER BY rowid) - 1 AS fallback_index FROM people WHERE kind = 'face'
            )
            SELECT DISTINCT p.person_id, p.display_name, p.fallback_index
            FROM face_observations o JOIN ordered_people p ON p.person_id = o.person_id
            WHERE o.fingerprint = $fingerprint
            ORDER BY p.display_name IS NULL, p.display_name, p.fallback_index
            """,
            ["$fingerprint": .text(fingerprint)]
        ) { FilePerson(personID: $0.string(0), displayName: $0.optionalString(1), fallbackIndex: $0.int(2)) }
    }

    func people(hiddenPhotos: [String]) throws -> [PersonSummary] {
        try reader.query(
            """
            WITH ordered_people AS (
              SELECT person_id, display_name, ROW_NUMBER() OVER (ORDER BY rowid) - 1 AS fallback_index FROM people WHERE kind = 'face'
            ),
            \(Self.hiddenFingerprints),
            visible_faces AS MATERIALIZED (
              SELECT o.obs_id, o.fingerprint, o.person_id, o.media, o.crop_path, COALESCE(o.quality, 0) AS quality
              FROM face_observations o
              WHERE o.person_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hidden_fps h WHERE h.fp = o.fingerprint)
            ),
            totals AS (
              SELECT person_id, COUNT(*) AS faces,
                COUNT(DISTINCT CASE WHEN media = 'photo' THEN fingerprint END) AS photos,
                COUNT(DISTINCT CASE WHEN media <> 'photo' THEN fingerprint END) AS videos
              FROM visible_faces GROUP BY person_id
            ),
            covers AS (
              SELECT person_id, crop_path, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY quality DESC, obs_id) AS position
              FROM visible_faces WHERE crop_path IS NOT NULL
            )
            SELECT p.person_id, p.display_name, p.fallback_index, t.videos, t.photos, t.faces, c.crop_path
            FROM ordered_people p
            JOIN totals t ON t.person_id = p.person_id
            LEFT JOIN covers c ON c.person_id = p.person_id AND c.position = 1
            ORDER BY t.videos + t.photos DESC, t.faces DESC, p.fallback_index
            """,
            ["$hiddenPhotos": try .jsonList(hiddenPhotos)]
        ) {
            PersonSummary(
                personID: $0.string(0), displayName: $0.optionalString(1), fallbackIndex: $0.int(2),
                videoCount: $0.int(3), photoCount: $0.int(4), faceCount: $0.int(5), coverCropPath: $0.optionalString(6)
            )
        }
    }

    func detail(_ fingerprint: String) throws -> MediaDetail? {
        let variants = try variants(fingerprint)
        let people = try people(inFile: fingerprint)
        return try reader.first(
            """
            SELECT f.file_name, f.size, f.duration_s, f.width, f.height, f.captured_at, f.gps_lat, f.gps_lon,
              f.place_name, f.place_region, f.place_country, f.place_country_code, f.missing_at, f.hidden_at,
              fo.folder_id, fo.current_path, fo.display_name
            FROM files f JOIN folders fo ON fo.folder_id = f.folder_id WHERE f.fingerprint = $fingerprint
            """,
            ["$fingerprint": .text(fingerprint)]
        ) { row in
            let fileName = row.string(0)
            let folder = Self.folder(row, from: 14)
            let finalName = (variants.first(where: \.isSelected) ?? variants.first)?.finalName
            return MediaDetail(
                id: MediaID(media: .video, fingerprint: fingerprint),
                fileName: fileName,
                paths: [folder.path + "/" + fileName],
                size: row.int(1),
                width: row.optionalInt(3),
                height: row.optionalInt(4),
                durationSeconds: row.optionalDouble(2),
                capturedAt: row.optionalString(5),
                coordinate: row.coordinate(latitude: 6, longitude: 7),
                place: row.place(from: 8),
                camera: nil,
                isMissing: !row.isNull(12),
                isHidden: !row.isNull(13),
                analysisError: nil,
                variants: variants,
                people: people,
                artwork: .video(folder: folder, fileName: fileName, finalName: finalName)
            )
        }
    }

    private func variants(_ fingerprint: String) throws -> [MediaVariant] {
        let parameters: [String: SQLiteValue] = ["$fingerprint": .text(fingerprint)]
        let tags = try reader.query(
            """
            SELECT ft.config_id, t.name FROM file_tags ft JOIN tags t ON t.tag_id = ft.tag_id
            WHERE ft.fingerprint = $fingerprint ORDER BY t.name
            """,
            parameters
        ) { ($0.string(0), $0.string(1)) }
        let tagsByConfig = Dictionary(grouping: tags, by: \.0).mapValues { $0.map(\.1) }
        return try reader.query(
            """
            SELECT a.config_id, a.final_name, a.description, a.transcript, a.language, a.analyzer, a.model, a.created_at,
              a.config_id = \(Self.selectedConfig)
            FROM files f CROSS JOIN folders fo ON fo.folder_id = f.folder_id
            CROSS JOIN analyses a ON a.fingerprint = f.fingerprint
            WHERE f.fingerprint = $fingerprint ORDER BY a.created_at DESC, a.config_id ASC
            """,
            parameters
        ) { row in
            let configID = row.string(0)
            let analyzer = row.optionalString(5)
            let model = row.optionalString(6)
            return MediaVariant(
                configID: configID,
                label: Self.variantLabel(configID: configID, analyzer: analyzer, model: model),
                finalName: row.optionalString(1).flatMap { $0.isEmpty ? nil : $0 },
                description: row.string(2),
                transcript: row.optionalString(3),
                scene: nil,
                quality: nil,
                language: row.optionalString(4),
                analyzer: analyzer,
                model: model,
                createdAt: row.string(7),
                tags: tagsByConfig[configID] ?? [],
                isSelected: row.int(8) == 1
            )
        }
    }

    private static func variantLabel(configID: String, analyzer: String?, model: String?) -> String {
        if configID == MediaVariant.legacyConfigID { return "settings partly unknown" }
        let parts = [analyzer, model].compactMap(\.self).filter { !$0.isEmpty }
        return parts.isEmpty ? configID : parts.joined(separator: " / ")
    }
}

extension SQLiteRow {
    func coordinate(latitude: Int32, longitude: Int32) -> Coordinate? {
        guard let latitude = optionalDouble(latitude), let longitude = optionalDouble(longitude) else { return nil }
        return Coordinate(latitude: latitude, longitude: longitude)
    }

    func place(from column: Int32) -> Place? {
        guard let name = optionalString(column) else { return nil }
        return Place(
            name: name, region: optionalString(column + 1), country: optionalString(column + 2),
            countryCode: optionalString(column + 3)
        )
    }
}
