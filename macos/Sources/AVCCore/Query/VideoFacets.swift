import Foundation

extension VideoQueries {
    static let hiddenFingerprints = """
    hidden_fps(fp) AS MATERIALIZED (
      SELECT value FROM json_each($hiddenPhotos)
      UNION
      SELECT fingerprint FROM files WHERE hidden_at IS NOT NULL
    )
    """

    func facets(photos: PhotoFacets?) throws -> LibraryFacets {
        if let merged = database.facets.merged, merged.photos == photos { return merged.library }
        var library = try videoFacets()
        library.people = try personFacets(hiddenPhotos: photos?.hiddenFingerprints ?? [])
        if let photos {
            library.counts.hidden += photos.hiddenFingerprints.count
            library.folders = FolderFacetMerge.merge(library.folders, with: photos)
            library.ratings = photos.ratings
        }
        library.folders = FolderFacetMerge.sorted(library.folders)
        database.facets.merged = (photos, library)
        return library
    }

    func videoFacets() throws -> LibraryFacets {
        try database.cached(\.videoFacets) {
            LibraryFacets(
                tags: try tagFacets(),
                people: [],
                places: try placeFacets(),
                years: try yearFacets(),
                folders: try folderFacets(),
                counts: try counts()
            )
        }
    }

    private func tagFacets() throws -> [TagFacet] {
        try database.reader.query(
            """
            WITH selected_files AS (
              SELECT f.fingerprint, \(Self.selectedConfig) AS config_id
              FROM files f JOIN folders fo ON fo.folder_id = f.folder_id WHERE f.hidden_at IS NULL
            )
            SELECT t.name, tallies.files FROM (
              SELECT ft.tag_id, COUNT(*) AS files FROM selected_files sf
              CROSS JOIN file_tags ft ON ft.fingerprint = sf.fingerprint AND ft.config_id = sf.config_id
              GROUP BY ft.tag_id
            ) tallies JOIN tags t ON t.tag_id = tallies.tag_id
            ORDER BY tallies.files DESC, t.name
            """
        ) { TagFacet(name: $0.string(0), count: $0.int(1)) }
    }

    private func personFacets(hiddenPhotos: [String]) throws -> [PersonFacet] {
        let facets = try database.reader.query(
            """
            WITH ordered_people AS (
              SELECT person_id, display_name, ROW_NUMBER() OVER (ORDER BY rowid) - 1 AS fallback_index FROM people WHERE kind = 'face'
            ),
            \(Self.hiddenFingerprints)
            SELECT p.person_id, p.display_name, COUNT(DISTINCT o.fingerprint), p.fallback_index
            FROM ordered_people p JOIN face_observations o ON o.person_id = p.person_id
            WHERE NOT EXISTS (SELECT 1 FROM hidden_fps h WHERE h.fp = o.fingerprint)
            GROUP BY p.person_id
            """,
            ["$hiddenPhotos": try .jsonList(hiddenPhotos)]
        ) {
            PersonFacet(
                personId: $0.string(0), displayName: $0.optionalString(1), count: $0.int(2), fallbackIndex: $0.int(3)
            )
        }
        return facets.sorted { left, right in
            switch (left.displayName, right.displayName) {
            case (let leftName?, let rightName?):
                let order = leftName.localeOrder(relativeTo: rightName)
                return order == .orderedSame ? left.fallbackIndex < right.fallbackIndex : order == .orderedAscending
            case (_?, nil): return true
            case (nil, _?): return false
            case (nil, nil): return left.fallbackIndex < right.fallbackIndex
            }
        }
    }

    private func placeFacets() throws -> [PlaceFacet] {
        try database.reader.query(
            """
            SELECT place_name, place_country, place_country_code, COUNT(*) FROM files
            WHERE hidden_at IS NULL AND place_name IS NOT NULL
            GROUP BY place_name, place_country, place_country_code ORDER BY place_name
            """
        ) {
            PlaceFacet(
                name: $0.string(0), country: $0.optionalString(1), countryCode: $0.optionalString(2), count: $0.int(3)
            )
        }
    }

    private func yearFacets() throws -> [YearFacet] {
        try database.reader.query(
            """
            SELECT strftime('%Y', captured_at) AS year, COUNT(*) FROM files
            WHERE hidden_at IS NULL AND captured_at IS NOT NULL GROUP BY year ORDER BY year DESC
            """
        ) { YearFacet(year: $0.string(0), count: $0.int(1)) }
    }

    private func folderFacets() throws -> [FolderFacet] {
        try database.reader.query(
            """
            SELECT fo.folder_id, fo.display_name, fo.current_path, COUNT(f.fingerprint)
            FROM folders fo LEFT JOIN files f ON f.folder_id = fo.folder_id AND f.hidden_at IS NULL
            GROUP BY fo.folder_id ORDER BY fo.display_name
            """
        ) {
            FolderFacet(
                folderId: $0.string(0), displayName: $0.string(1), currentPath: $0.string(2), count: $0.int(3), media: .video
            )
        }
    }

    private func counts() throws -> LibraryCounts {
        try database.reader.first(
            """
            SELECT COUNT(*), COALESCE(SUM(gps_lat IS NOT NULL AND gps_lon IS NOT NULL), 0),
              COALESCE(SUM(captured_at IS NULL), 0), COALESCE(SUM(missing_at IS NOT NULL), 0),
              (SELECT COUNT(*) FROM files WHERE hidden_at IS NOT NULL)
            FROM files WHERE hidden_at IS NULL
            """
        ) {
            LibraryCounts(
                total: $0.int(0), withGps: $0.int(1), withoutCaptureDate: $0.int(2), missing: $0.int(3), hidden: $0.int(4)
            )
        } ?? LibraryCounts(total: 0, withGps: 0, withoutCaptureDate: 0, missing: 0, hidden: 0)
    }
}
