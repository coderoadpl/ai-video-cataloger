import Foundation

struct PhotoFolder: Sendable {
    let folderID: String
    let path: String
    let count: Int
}

struct PhotoFacets: Sendable {
    let hiddenFingerprints: [String]
    let folders: [PhotoFolder]
    let roots: [String]
}

struct PhotoQueries {
    private static let selectedConfig = """
    COALESCE(
      (SELECT pa.config_id FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint AND pa.config_id = p.selected_config_id),
      (SELECT pa.config_id FROM photo_analyses pa JOIN photo_folders pf ON pf.folder_id = p.folder_id
        WHERE pa.fingerprint = p.fingerprint AND pa.config_id = pf.default_config_id),
      (SELECT pa.config_id FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint
        ORDER BY pa.created_at DESC, pa.config_id ASC LIMIT 1))
    """

    private static let analysed = "EXISTS (SELECT 1 FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint)"

    static let dialect = SourceDialect(
        table: "photos",
        alias: "p",
        searchDocuments: "photo_search_documents",
        searchIndex: "photo_search_documents_fts",
        joins: "",
        displayName: "p.file_name",
        columns: """
        p.fingerprint, p.file_name, p.current_path, p.captured_at, NULLIF(sd.description, ''), sd.tags_text,
        (SELECT COUNT(*) FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint),
        p.thumb_state = 'done', p.proxy_state = 'done', p.missing_at
        """,
        requiredClause: analysed,
        rankingColumns: "sd.place, sd.tags_text, sd.description",
        weights: [
            .init(column: 2, points: 80), .init(column: 3, points: 55),
            .init(column: 4, points: 45), .init(column: 5, points: 30),
        ],
        precedes: RankedMatch.photoPrecedes
    )

    let database: CatalogDatabase

    private var reader: SQLiteReader { database.reader }

    private var tagExpansion: TagExpansion {
        TagExpansion(
            reader: reader, tagsTable: "photo_tags", aliasesTable: "photo_tag_aliases",
            candidates: TagNormalization.lookupCandidates
        )
    }

    func collectionPage(_ request: SourceRequest) throws -> SourcePage {
        let match = try request.search.map { search in
            search.matchExpression(
                equivalents: try tagExpansion.equivalents(for: search.rankingTerms), broad: request.broad
            )
        }
        return try SourcePager(database: database, dialect: Self.dialect, item: Self.item)
            .page(request, conditions: conditions(for: request), match: match)
    }

    private func conditions(for request: SourceRequest) throws -> SQLConditions {
        let filters = request.filters
        var conditions = SQLConditions()
        for (index, terms) in try tagExpansion.termSets(for: filters.tags).enumerated() {
            let name = "$tags\(index)"
            conditions.add(
                """
                EXISTS (
                  SELECT 1 FROM photo_tags pt JOIN photo_file_tags pft ON pft.tag_id = pt.tag_id
                  WHERE pt.name IN (SELECT value FROM json_each(\(name)))
                    AND pft.fingerprint = p.fingerprint AND pft.config_id = \(Self.selectedConfig))
                """,
                [name: try .jsonList(terms.flatMap(TagNormalization.lookupCandidates).uniqued())]
            )
        }
        if let from = filters.capturedFrom { conditions.add("p.captured_at >= $capturedFrom", ["$capturedFrom": .text(from)]) }
        if let to = filters.capturedTo { conditions.add("p.captured_at <= $capturedTo", ["$capturedTo": .text(to)]) }
        if let folderID = filters.folderID {
            conditions.add(
                """
                p.folder_id = $folder OR EXISTS (
                  SELECT 1 FROM photo_paths pp WHERE pp.fingerprint = p.fingerprint AND pp.folder_id = $folder)
                """,
                ["$folder": .text(folderID)]
            )
        }
        if let fingerprints = request.photoFingerprints {
            conditions.add(
                "p.fingerprint IN (SELECT value FROM json_each($fingerprints))",
                ["$fingerprints": try .jsonList(fingerprints)]
            )
        }
        if filters.hideUnavailable { conditions.add("p.missing_at IS NULL") }
        if let hidden = filters.hidden.clause(alias: "p") { conditions.add(hidden) }
        return conditions
    }

    private static func item(_ row: borrowing SQLiteRow) -> CollectionItem {
        let fingerprint = row.string(0)
        let fileName = row.string(1)
        let description = row.optionalString(4)
        let snippet = row.string(10)
        return CollectionItem(
            id: MediaID(media: .photo, fingerprint: fingerprint),
            fileName: fileName,
            finalName: nil,
            description: description,
            snippet: snippet.isEmpty ? description ?? fileName : snippet,
            tags: splitTags(row.string(5)),
            variantCount: row.int(6),
            capturedAt: row.optionalString(3),
            isMissing: !row.isNull(9),
            artwork: .photo(
                fingerprint: fingerprint,
                originalPath: row.string(2).precomposedStringWithCanonicalMapping,
                hasThumbnail: row.int(7) == 1,
                hasProxy: row.int(8) == 1
            )
        )
    }

    func hiddenFingerprints() throws -> [String] {
        try reader.query("SELECT fingerprint FROM photos WHERE hidden_at IS NOT NULL ORDER BY fingerprint") { $0.string(0) }
    }

    func facets() throws -> PhotoFacets {
        PhotoFacets(
            hiddenFingerprints: try hiddenFingerprints(),
            folders: try reader.query(
                """
                WITH visible_photos AS MATERIALIZED (
                  SELECT p.fingerprint, p.folder_id FROM photos p WHERE p.hidden_at IS NULL AND \(Self.analysed)
                ),
                folder_photos AS (
                  SELECT folder_id, fingerprint FROM visible_photos
                  UNION
                  SELECT pp.folder_id, pp.fingerprint FROM photo_paths pp
                  JOIN visible_photos vp ON vp.fingerprint = pp.fingerprint
                )
                SELECT pf.folder_id, pf.current_path, COUNT(*)
                FROM photo_folders pf JOIN folder_photos fp ON fp.folder_id = pf.folder_id
                GROUP BY pf.folder_id ORDER BY pf.current_path ASC
                """
            ) {
                PhotoFolder(
                    folderID: $0.string(0), path: $0.string(1).precomposedStringWithCanonicalMapping, count: $0.int(2)
                )
            },
            roots: try roots()
        )
    }

    func roots() throws -> [String] {
        try reader.query("SELECT DISTINCT root FROM photo_runs") { $0.string(0) }
    }

    func detail(_ fingerprint: String) throws -> MediaDetail? {
        let parameters: [String: SQLiteValue] = ["$fingerprint": .text(fingerprint)]
        let variants = try variants(parameters)
        let sightings = try reader.query(
            """
            SELECT current_path FROM photo_paths WHERE fingerprint = $fingerprint
            ORDER BY last_seen_at DESC, current_path ASC
            """,
            parameters
        ) { $0.string(0).precomposedStringWithCanonicalMapping }
        let analysisError = try reader.first(
            """
            SELECT error_code, error_message FROM photo_analysis_errors WHERE fingerprint = $fingerprint
            ORDER BY created_at DESC LIMIT 1
            """,
            parameters
        ) { "\($0.string(0)): \($0.string(1))" }
        return try reader.first(
            """
            SELECT file_name, current_path, size, width, height, captured_at, gps_lat, gps_lon,
              place_name, place_region, place_country, place_country_code, missing_at, hidden_at,
              camera_make, camera_model, lens, iso, f_number, exposure_time, exif_rating,
              thumb_state = 'done', proxy_state = 'done'
            FROM photos WHERE fingerprint = $fingerprint
            """,
            parameters
        ) { row in
            let path = row.string(1).precomposedStringWithCanonicalMapping
            return MediaDetail(
                id: MediaID(media: .photo, fingerprint: fingerprint),
                fileName: row.string(0),
                paths: sightings.isEmpty ? [path] : sightings,
                size: row.int(2),
                width: row.optionalInt(3),
                height: row.optionalInt(4),
                durationSeconds: nil,
                capturedAt: row.optionalString(5),
                coordinate: row.coordinate(latitude: 6, longitude: 7),
                place: row.place(from: 8),
                camera: CameraMetadata(
                    make: row.optionalString(14), model: row.optionalString(15), lens: row.optionalString(16),
                    iso: row.optionalInt(17), fNumber: row.optionalDouble(18), exposureTime: row.optionalDouble(19),
                    rating: row.optionalInt(20)
                ),
                isMissing: !row.isNull(12),
                isHidden: !row.isNull(13),
                analysisError: analysisError,
                variants: variants,
                people: [],
                artwork: .photo(
                    fingerprint: fingerprint, originalPath: path, hasThumbnail: row.int(21) == 1, hasProxy: row.int(22) == 1
                )
            )
        }
    }

    private func variants(_ parameters: [String: SQLiteValue]) throws -> [MediaVariant] {
        let tags = try reader.query(
            """
            SELECT pft.config_id, pt.name FROM photo_file_tags pft JOIN photo_tags pt ON pt.tag_id = pft.tag_id
            WHERE pft.fingerprint = $fingerprint ORDER BY pt.name
            """,
            parameters
        ) { ($0.string(0), $0.string(1)) }
        let tagsByConfig = Dictionary(grouping: tags, by: \.0).mapValues { $0.map(\.1) }
        return try reader.query(
            """
            SELECT a.config_id, COALESCE(c.label, a.config_id), a.description, a.scene, a.quality, a.language,
              a.analyzer, a.model, a.created_at, a.config_id = \(Self.selectedConfig)
            FROM photos p CROSS JOIN photo_analyses a ON a.fingerprint = p.fingerprint
            LEFT JOIN photo_analysis_configs c ON c.config_id = a.config_id
            WHERE p.fingerprint = $fingerprint ORDER BY a.created_at DESC, a.config_id ASC
            """,
            parameters
        ) { row in
            let configID = row.string(0)
            return MediaVariant(
                configID: configID,
                label: row.string(1),
                finalName: nil,
                description: row.string(2),
                transcript: nil,
                scene: row.optionalString(3),
                quality: row.optionalString(4),
                language: row.optionalString(5),
                analyzer: row.optionalString(6),
                model: row.optionalString(7),
                createdAt: row.string(8),
                tags: tagsByConfig[configID] ?? [],
                isSelected: row.int(9) == 1
            )
        }
    }
}
