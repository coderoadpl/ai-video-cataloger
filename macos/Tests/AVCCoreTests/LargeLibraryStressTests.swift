@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing

private struct StressSeed {
    static let root = "/synthetic/library"

    static func largeProfile(videos: Int, photos: Int, folders: Int) -> SyntheticProfile {
        var profile = SyntheticProfile.small
        profile.videos = videos
        profile.photos = photos
        profile.folders = folders
        profile.people = max(8, min(60, folders / 2))
        profile.faceObservations = min(3_000, videos + photos)
        profile.transcriptWords = 8
        profile.descriptionWords = 6
        profile.minutesBetweenFiles = 17
        return profile
    }

    static func applyUnicodeAndEdgeMetadata(in home: CatalogHome) throws {
        let longStem = String(repeating: "longsegment_", count: 16)
        let deepPath = root + "/" + (1...12).map { "level-\($0)" }.joined(separator: "/") + "/SharedLeaf"
        let siblingPath = root + "/alt-branch/SharedLeaf"
        let nfdFolderPath = root + "/\u{0141}o\u{0301}dz\u{0301}_NFD"
        let nfcFolderPath = root + "/Łódź_NFD"
        let cjkFolderPath = root + "/東京動画/2026"
        let emojiFolderPath = root + "/Trips_🎬🏖️/Sub"

        let videoWriter = try CatalogWriter(path: home.catalogDatabase)
        let photoWriter = try CatalogWriter(path: home.photosDatabase)

        let extraVideoFolders: [(id: String, path: String, name: String)] = [
            ("stress-deep", deepPath, "SharedLeaf"),
            ("stress-sibling", siblingPath, "SharedLeaf"),
            ("stress-nfd", nfdFolderPath, "Łódź_NFD"),
            ("stress-cjk", cjkFolderPath, "2026"),
            ("stress-emoji", emojiFolderPath, "Sub"),
        ]
        for folder in extraVideoFolders {
            try videoWriter.execute("""
            INSERT INTO folders (folder_id, current_path, display_name, first_seen_at, last_seen_at)
            VALUES ('\(sqlEscape(folder.id))', '\(sqlEscape(folder.path))', '\(sqlEscape(folder.name))',
                    '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')
            """)
        }

        let extraPhotoFolders = [deepPath, siblingPath, nfcFolderPath, cjkFolderPath, emojiFolderPath, root + "/photo-only-東京"]
        for path in extraPhotoFolders {
            let id = FolderIdentity.derivedID(forPath: path)
            let name = (path as NSString).lastPathComponent
            try photoWriter.execute("""
            INSERT OR IGNORE INTO photo_folders (folder_id, current_path, display_name, first_seen_at, last_seen_at)
            VALUES ('\(sqlEscape(id))', '\(sqlEscape(path))', '\(sqlEscape(name))',
                    '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')
            """)
        }

        let edgeVideos: [(fp: String, folder: String, file: String, final: String, captured: String?, desc: String)] = [
            ("vid_edge_01", "stress-deep", "\(longStem)01.mp4", "\(longStem)final.mp4", "2025-07-01T12:00:00.000Z", "unicode Łódź zażółć gęślą jaźń"),
            ("vid_edge_02", "stress-sibling", "cafe\u{0301}_nfd.mp4", "", "2025-07-01T12:00:00.000Z", "decomposed cafe\u{0301} sunrise"),
            ("vid_edge_03", "stress-nfd", "東京旅行動画.mp4", "東京旅行最終.mp4", "2025-07-01T12:00:00.000Z", "東京 桜 sunset"),
            ("vid_edge_04", "stress-cjk", "🎬🏖️_holiday.mov", "", nil, "emoji film beach"),
            ("vid_edge_05", "stress-emoji", "فيديو_العطلة.mp4", "clip'quote\"(1);--*.mp4", nil, "arabic video punctuation"),
            ("vid_edge_06", "stress-deep", "TIE_NAME.mp4", "TIE_NAME.mp4", "2025-07-01T12:00:00.000Z", "tiebreak alpha"),
            ("vid_edge_07", "stress-sibling", "TIE_NAME.mp4", "TIE_NAME.mp4", "2025-07-01T12:00:00.000Z", "tiebreak beta"),
        ]
        var nextVideoDoc = 900_000
        for row in edgeVideos {
            nextVideoDoc += 1
            let capturedSQL = row.captured.map { "'\(sqlEscape($0))'" } ?? "NULL"
            try videoWriter.execute("""
            INSERT INTO files (fingerprint, folder_id, file_name, size, duration_s, processed_at, analyzer, model, captured_at, width, height)
            VALUES ('\(row.fp)', '\(row.folder)', '\(sqlEscape(row.file))', 1048576, 30.0, '2025-07-01T12:00:00.000Z',
                    'synthetic', 'synthetic-1', \(capturedSQL), 1920, 1080);
            INSERT INTO analyses (fingerprint, config_id, final_name, description, transcript, language, analyzer, model, created_at)
            VALUES ('\(row.fp)', 'cfg_000000000001', '\(sqlEscape(row.final))', '\(sqlEscape(row.desc))', '', 'pl',
                    'synthetic', 'synthetic-1', '2025-07-01T12:00:00.000Z');
            INSERT INTO search_documents (docid, fingerprint, file_name, final_name, description, transcript, tags_text, place)
            VALUES (\(nextVideoDoc), '\(row.fp)', '\(sqlEscape(row.file))', '\(sqlEscape(row.final))',
                    '\(sqlEscape(row.desc))', '', 'beach', '');
            INSERT INTO file_tags (fingerprint, config_id, tag_id)
            SELECT '\(row.fp)', 'cfg_000000000001', tag_id FROM tags WHERE name = 'beach';
            """)
        }
        try videoWriter.execute("INSERT INTO search_documents_fts(search_documents_fts) VALUES ('rebuild')")

        let edgePhotos: [(fp: String, folderPath: String, file: String, captured: String?, desc: String)] = [
            ("pho_edge_01", deepPath, "\(longStem)01.jpg", "2025-07-01T12:00:00.000Z", "unicode Łódź photo"),
            ("pho_edge_02", siblingPath, "caf\u{00E9}_nfc.jpg", "2025-07-01T12:00:00.000Z", "composed café sunrise"),
            ("pho_edge_03", nfcFolderPath, "京都の桜写真.jpg", "2025-07-01T12:00:00.000Z", "京都 桜 sunset"),
            ("pho_edge_04", emojiFolderPath, "🌅📸_beach.jpg", nil, "emoji photo beach"),
            ("pho_edge_05", root + "/photo-only-東京", "תמונה_חוף.jpg", nil, "hebrew photo"),
            ("pho_edge_06", deepPath, "TIE_NAME.mp4", "2025-07-01T12:00:00.000Z", "tiebreak photo"),
        ]
        var nextPhotoDoc = 900_000
        for row in edgePhotos {
            nextPhotoDoc += 1
            let folderID = FolderIdentity.derivedID(forPath: row.folderPath)
            let fullPath = row.folderPath + "/" + row.file
            let capturedSQL = row.captured.map { "'\(sqlEscape($0))'" } ?? "NULL"
            try photoWriter.execute("""
            INSERT INTO photos (fingerprint, folder_id, file_name, current_path, ext, size, width, height, orientation,
                                exif_rating, captured_at, discovered_at, proxy_state, thumb_state)
            VALUES ('\(row.fp)', '\(sqlEscape(folderID))', '\(sqlEscape(row.file))', '\(sqlEscape(fullPath))', 'jpg',
                    524288, 4000, 3000, 1, 5, \(capturedSQL), '2025-07-01T12:00:00.000Z', 'done', 'done');
            INSERT INTO photo_paths (fingerprint, current_path, folder_id, size, mtime_ms, last_seen_at)
            VALUES ('\(row.fp)', '\(sqlEscape(fullPath))', '\(sqlEscape(folderID))', 524288, 0, '2025-07-01T12:00:00.000Z');
            INSERT INTO photo_analyses (fingerprint, config_id, description, scene, quality, language, analyzer, model, created_at)
            VALUES ('\(row.fp)', 'cfg_000000000001', '\(sqlEscape(row.desc))', 'outdoor', 'sharp', 'en',
                    'synthetic', 'synthetic-1', '2025-07-01T12:00:00.000Z');
            INSERT INTO photo_search_documents (docid, fingerprint, file_name, description, tags_text, place)
            VALUES (\(nextPhotoDoc), '\(row.fp)', '\(sqlEscape(row.file))', '\(sqlEscape(row.desc))', 'beach', '');
            INSERT INTO photo_file_tags (fingerprint, config_id, tag_id)
            SELECT '\(row.fp)', 'cfg_000000000001', tag_id FROM photo_tags WHERE name = 'beach';
            """)
        }
        try photoWriter.execute("INSERT INTO photo_search_documents_fts(photo_search_documents_fts) VALUES ('rebuild')")
    }

    private static func sqlEscape(_ text: String) -> String {
        text.replacingOccurrences(of: "'", with: "''")
    }
}

@Suite("Large libraries, Unicode, deep folders and keyset scroll invariants")
struct LargeLibraryStressTests {
    private static func allPages(_ library: CatalogLibrary, _ query: CollectionQuery) async throws -> (items: [CollectionItem], pages: Int, reportedTotal: Int) {
        var collected: [CollectionItem] = []
        var cursor: CollectionCursor?
        var pages = 0
        var reportedTotal = 0
        repeat {
            let page = try await library.page(query, after: cursor)
            if pages == 0 { reportedTotal = page.total }
            #expect(page.total == reportedTotal)
            collected += page.items
            cursor = page.nextCursor
            pages += 1
            try #require(pages <= reportedTotal + 4, "pagination must terminate cleanly")
        } while cursor != nil
        return (collected, pages, reportedTotal)
    }

    private static func isOrdered(_ left: CollectionItem, before right: CollectionItem, by sort: CollectionSort) -> Bool {
        let primary: ComparisonResult = switch sort {
        case .nameAscending:
            left.displayName.byteOrder(relativeTo: right.displayName)
        case .capturedAscending:
            captureCompare(left.capturedAt, right.capturedAt, newestFirst: false)
        case .capturedDescending, .relevance:
            captureCompare(left.capturedAt, right.capturedAt, newestFirst: true)
        }
        if primary != .orderedSame { return primary == .orderedAscending }
        let fileOrder = left.fileName.byteOrder(relativeTo: right.fileName)
        if fileOrder != .orderedSame { return fileOrder == .orderedAscending }
        if left.media != right.media { return left.media == .video }
        return left.fingerprint.byteOrder(relativeTo: right.fingerprint) == .orderedAscending
    }

    private static func captureCompare(_ left: String?, _ right: String?, newestFirst: Bool) -> ComparisonResult {
        switch (left, right) {
        case (nil, nil): .orderedSame
        case (nil, _): .orderedDescending
        case (_, nil): .orderedAscending
        case (let l?, let r?): newestFirst ? r.byteOrder(relativeTo: l) : l.byteOrder(relativeTo: r)
        }
    }

    @Test(arguments: [CollectionSort.capturedDescending, .capturedAscending, .nameAscending])
    func oneThousandItemUnicodeCatalogPaginatesWithoutDuplicatesOrDrops(_ sort: CollectionSort) async throws {
        let fixture = try SyntheticHome(profile: StressSeed.largeProfile(videos: 450, photos: 550, folders: 80))
        defer { withExtendedLifetime(fixture) {} }
        try StressSeed.applyUnicodeAndEdgeMetadata(in: fixture.home)
        let library = try await fixture.library()

        var query = CollectionQuery()
        query.sort = sort
        query.limit = 73

        let (items, pages, reportedTotal) = try await Self.allPages(library, query)
        let expectedIDs = try await library.identifiers(matching: query)
        #expect(pages > 10)
        #expect(items.count == reportedTotal)
        #expect(items.count == expectedIDs.count)
        #expect(Set(items.map(\.id)) == Set(expectedIDs))
        #expect(try await library.count(query) == reportedTotal)

        for index in 1..<items.count {
            #expect(
                Self.isOrdered(items[index - 1], before: items[index], by: sort),
                "order violation at \(index) for \(sort): \(items[index - 1].id) vs \(items[index].id)"
            )
        }

        let tieItems = items.filter { $0.fileName == "TIE_NAME.mp4" }
        #expect(tieItems.count == 3)
        #expect(tieItems.first?.media == .video)
        #expect(tieItems.last?.media == .photo)
    }

    @Test func unicodeLongNamesAndDeepFolderTreeMergeAndFilterCorrectly() async throws {
        let fixture = try SyntheticHome(profile: StressSeed.largeProfile(videos: 400, photos: 600, folders: 120))
        defer { withExtendedLifetime(fixture) {} }
        try StressSeed.applyUnicodeAndEdgeMetadata(in: fixture.home)
        let library = try await fixture.library()

        let facets = try await library.facets()
        #expect(facets.folders.count > 120)

        let nfdMerged = facets.folders.filter { $0.currentPath.precomposedStringWithCanonicalMapping.hasSuffix("/Łódź_NFD") }
        #expect(nfdMerged.count == 1)
        #expect(nfdMerged.first?.media == .both)
        #expect(nfdMerged.first?.count == 2)

        let sameNamed = facets.folders.filter { $0.displayName == "SharedLeaf" }
        #expect(sameNamed.count == 2)
        #expect(Set(sameNamed.map(\.currentPath)).count == 2)

        let tree = FolderNode.tree(from: facets.folders)
        func leafSum(_ nodes: [FolderNode]) -> Int {
            nodes.reduce(0) { sum, node in
                sum + (node.facet?.count ?? 0) + leafSum(node.children ?? [])
            }
        }
        let expectedFolderSum = facets.folders.reduce(0) { $0 + $1.count }
        #expect(tree.reduce(0) { $0 + $1.totalCount } == expectedFolderSum)
        #expect(leafSum(tree) == expectedFolderSum)

        for (term, expectedFP) in [
            ("zażółć", "vid_edge_01"),
            ("東京", "vid_edge_03"),
            ("京都", "pho_edge_03"),
            ("arabic", "vid_edge_05"),
            ("hebrew", "pho_edge_05"),
        ] {
            var search = CollectionQuery()
            search.text = term
            search.limit = 50
            let found = try await library.page(search)
            #expect(found.items.contains { $0.fingerprint == expectedFP }, "search for \(term) should match \(expectedFP)")
        }

        var folderQuery = CollectionQuery()
        folderQuery.filters.folderID = "stress-nfd"
        folderQuery.limit = 50
        let inNFD = try await library.page(folderQuery)
        #expect(Set(inNFD.items.map(\.fingerprint)) == ["vid_edge_03", "pho_edge_03"])
    }

    @Test func tenThousandItemCatalogScrollFiltersAndSelectionHoldInvariants() async throws {
        let fixture = try SyntheticHome(profile: StressSeed.largeProfile(videos: 4_000, photos: 6_000, folders: 250))
        defer { withExtendedLifetime(fixture) {} }
        let library = try await fixture.library()

        var defaultQuery = CollectionQuery()
        defaultQuery.limit = 200
        let (allItems, pages, total) = try await Self.allPages(library, defaultQuery)
        #expect(total > 8_000)
        #expect(pages >= 40)
        #expect(allItems.count == total)
        #expect(Set(allItems.map(\.id)).count == total)

        for index in 1..<allItems.count {
            #expect(Self.isOrdered(allItems[index - 1], before: allItems[index], by: .capturedDescending))
        }

        var nameQuery = CollectionQuery()
        nameQuery.sort = .nameAscending
        nameQuery.limit = 500
        let namePages = try await Self.allPages(library, nameQuery)
        #expect(namePages.items.count == total)
        #expect(Set(namePages.items.map(\.id)) == Set(allItems.map(\.id)))

        var searchQuery = CollectionQuery()
        searchQuery.text = "sunset"
        searchQuery.sort = .relevance
        searchQuery.limit = 200
        let ranked = try await Self.allPages(library, searchQuery)
        let rankedIDs = try await library.identifiers(matching: searchQuery)
        #expect(ranked.items.count == rankedIDs.count)
        #expect(Set(ranked.items.map(\.id)) == Set(rankedIDs))

        var combined = CollectionQuery()
        combined.filters.tags = ["beach"]
        combined.filters.minimumRating = 3
        combined.limit = 150
        let filtered = try await Self.allPages(library, combined)
        #expect(filtered.items.allSatisfy { $0.media == .photo && $0.tags.contains("beach") })
        #expect(Set(filtered.items.map(\.id)) == Set(try await library.identifiers(matching: combined)))

        let allIDs = try await library.identifiers(matching: defaultQuery)
        #expect(allIDs.count == total)
        let totals = try await library.totals(of: allIDs)
        #expect(totals.files == total)
        #expect(totals.bytes > 0)
        let originals = try await library.originals(of: Array(allIDs.prefix(2_500)))
        #expect(originals.count == 2_500)
    }

    @Test func exactPageMultipleTerminatesCleanlyWithoutDuplicates() async throws {
        var profile = SyntheticProfile.small
        (profile.videos, profile.photos, profile.folders, profile.faceObservations, profile.transcriptWords) = (200, 0, 2, 0, 4)
        let fixture = try SyntheticHome(profile: profile)
        defer { withExtendedLifetime(fixture) {} }
        try CatalogWriter(path: fixture.home.catalogDatabase).execute("UPDATE files SET hidden_at = NULL")
        let library = try await fixture.library()

        var query = CollectionQuery()
        query.media = .video
        query.limit = 100
        let (items, pages, total) = try await Self.allPages(library, query)
        #expect(total == 200)
        #expect(items.count == 200)
        #expect(Set(items.map(\.id)).count == 200)
        #expect(pages <= 3)
    }

    @Test func localeOrderFastPathMatchesReferenceCollationOnUnicodeStrings() {
        let locale = Locale(identifier: "en_US")
        let samples = [
            "a", "A", "aa", "Ab", "aB", "ab", "ac", "a-b", "a_b", "0", "1", "9", "10", "2",
            "cafe", "café", "cafe\u{0301}", "Łódź", "lodz", "Ło\u{0301}dz\u{0301}",
            "Straße", "strasse", "Élodie", "elodie", "zoe", "Zoe", "東京", "🎬", "",
        ]
        for left in samples {
            for right in samples {
                let actual = left.localeOrder(relativeTo: right)
                let expected = left.compare(right, options: [], range: nil, locale: locale)
                #expect(actual == expected, "localeOrder mismatch for '\(left)' vs '\(right)'")
            }
        }
    }
}
