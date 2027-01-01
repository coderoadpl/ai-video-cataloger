import AVCCore
import Foundation
import Synchronization
import Testing

@Suite("Offline storage is never touched")
struct OfflineStorageTests {
    private final class Probe: Sendable {
        private let existing: Set<String>
        private let recorded = Mutex<[String]>([])
        var paths: [String] { recorded.withLock { $0 } }

        init(existing: Set<String> = []) { self.existing = existing }

        func exists(_ path: String) -> Bool {
            recorded.withLock { $0.append(path) }
            return existing.contains(path)
        }
    }

    private let home = CatalogHome(homeDirectory: "/synthetic/home")
    private let share = "/" + "Volumes" + "/share"

    private func resolver(_ probe: Probe, isShareMounted: Bool) -> ArtworkResolver {
        let boot = MountTable.Mount(path: "/", isLocal: true)
        let network = MountTable.Mount(path: share, isLocal: false)
        let table = MountTable(mounts: isShareMounted ? [boot, network] : [boot])
        return ArtworkResolver(home: home, mounts: { table }, fileExists: probe.exists)
    }

    private var networkVideo: ArtworkReference {
        let folder = FolderReference(folderID: "folder-1", path: share + "/trips", displayName: "trips")
        return .video(folder: folder, fileName: "clip.mp4", finalName: "renamed.mp4")
    }

    @Test(arguments: [true, false])
    func localMirrorWinsWithoutProbingTheShare(isShareMounted: Bool) {
        let mirror = home.readOnlyFolderMirrors + "/folder-1/thumbnails/clip.grid.jpg"
        let probe = Probe(existing: [mirror])
        #expect(resolver(probe, isShareMounted: isShareMounted).candidates(for: networkVideo, size: .grid) == [mirror])
        #expect(probe.paths.allSatisfy { $0.hasPrefix(home.root) })
    }

    @Test func unmountedShareYieldsNothingAndIsNotProbed() {
        let probe = Probe()
        let resolver = resolver(probe, isShareMounted: false)
        #expect(resolver.candidates(for: networkVideo, size: .preview).isEmpty)
        #expect(resolver.originalPath(for: networkVideo) == nil)
        #expect(resolver.cropPath(share + "/trips/crop.jpg") == nil)
        #expect(probe.paths.allSatisfy { $0.hasPrefix(home.root) })
    }

    @Test func mountedShareOffersSidecarsWithoutProbingThem() {
        let probe = Probe()
        let candidates = resolver(probe, isShareMounted: true).candidates(for: networkVideo, size: .grid)
        #expect(candidates.first == share + "/trips/.ai-video-cataloger/thumbnails/clip.grid.jpg")
        #expect(candidates.contains(share + "/trips/.ai-video-cataloger/thumbnails/renamed.jpg"))
        #expect(probe.paths.allSatisfy { $0.hasPrefix(home.root) })
    }

    @Test func photoOnAShareUsesOnlyLocalArtifacts() {
        let proxy = home.photoProxies + "/abc.jpg"
        let probe = Probe(existing: [proxy])
        let photo = ArtworkReference.photo(
            fingerprint: "abc", originalPath: share + "/photos/a.jpg", hasThumbnail: true, hasProxy: true
        )
        #expect(resolver(probe, isShareMounted: true).candidates(for: photo, size: .preview) == [proxy])
        #expect(probe.paths.allSatisfy { $0.hasPrefix(home.root) })
    }

    @Test func originalsComeFirstOnlyWhenTheirVolumeIsConnected() {
        let proxy = home.photoProxies + "/abc.jpg"
        let remote = share + "/photos/a.jpg"
        let local = "/synthetic/library/a.jpg"
        func photo(_ path: String) -> ArtworkReference {
            .photo(fingerprint: "abc", originalPath: path, hasThumbnail: false, hasProxy: true)
        }
        let probe = Probe(existing: [proxy, local])
        let (online, offline) = (resolver(probe, isShareMounted: true), resolver(probe, isShareMounted: false))
        #expect(online.candidates(for: photo(remote), size: .original) == [remote, proxy])
        #expect(offline.candidates(for: photo(remote), size: .original) == [proxy])
        #expect(offline.candidates(for: photo(local), size: .original) == [local, proxy])
        #expect(offline.original(of: photo(remote)) == .volumeOffline)
        #expect(offline.original(of: photo("/synthetic/library/gone.jpg")) == .missing)
        #expect(online.original(of: networkVideo) == .available(path: share + "/trips/clip.mp4"))
        #expect(online.candidates(for: networkVideo, size: .original) == online.candidates(for: networkVideo, size: .preview))
        #expect(probe.paths.allSatisfy { !$0.hasPrefix(share) })
    }

    @Test func mountStates() {
        let table = MountTable(
            mounts: [.init(path: "/", isLocal: true), .init(path: share, isLocal: false)],
            bootVolumeAliases: ["/" + "Volumes" + "/System"]
        )
        #expect(table.state(ofPath: "/synthetic/library") == .local)
        #expect(table.state(ofPath: share + "/x") == .remote)
        #expect(table.state(ofPath: share + "-other/x") == .offline)
        #expect(table.state(ofPath: "/" + "Volumes" + "/System/x") == .local)
        #expect(MountTable.current().state(ofPath: "/") == .local)
    }

    @Test func hidingUnavailableDropsOfflineFoldersAndMissingFiles() async throws {
        let fixture = try SyntheticHome()
        let folder = share + "/album"
        try CatalogWriter(path: fixture.home.catalogDatabase)
            .execute("UPDATE folders SET current_path = '\(folder)' WHERE folder_id = 'folder-0001'")
        let offline = MountTable(mounts: [.init(path: "/", isLocal: true)])
        let library = try await CatalogLibrary(home: fixture.home, mounts: { offline })
        var query = CollectionQuery()
        query.media = .video
        query.limit = 200
        let everything = try await library.page(query)
        query.filters.hideUnavailable = true
        let available = try await library.page(query)
        #expect(available.items == everything.items.filter { !$0.isMissing && !$0.artwork.originalPath.hasPrefix(folder) })
        #expect(available.total < everything.total)
    }

    @Test func hidingUnavailableDropsOfflinePhotosAndVideosAcrossPagesCountsIdentifiersAndSearch() async throws {
        let fixture = try SyntheticHome()
        let offlineVideoFolder = share + "/offline-videos"
        let offlinePhotoFolder = share + "/offline-photos"
        let offlinePhotoFolderID = FolderIdentity.derivedID(forPath: offlinePhotoFolder)
        let originalPhotoFolderPath = "/synthetic/library/photos/roll-0001"
        let originalPhotoFolderID = FolderIdentity.derivedID(forPath: originalPhotoFolderPath)

        try CatalogWriter(path: fixture.home.catalogDatabase).execute("""
        UPDATE folders SET current_path = '\(offlineVideoFolder)' WHERE folder_id = 'folder-0001';
        UPDATE files SET missing_at = NULL WHERE folder_id = 'folder-0001';
        """)
        try CatalogWriter(path: fixture.home.photosDatabase).execute("""
        UPDATE photo_folders SET folder_id = '\(offlinePhotoFolderID)', current_path = '\(offlinePhotoFolder)'
        WHERE folder_id = '\(originalPhotoFolderID)';
        UPDATE photos SET folder_id = '\(offlinePhotoFolderID)',
            current_path = replace(current_path, '\(originalPhotoFolderPath)', '\(offlinePhotoFolder)'), missing_at = NULL
        WHERE folder_id = '\(originalPhotoFolderID)';
        UPDATE photo_paths SET folder_id = '\(offlinePhotoFolderID)',
            current_path = replace(current_path, '\(originalPhotoFolderPath)', '\(offlinePhotoFolder)')
        WHERE folder_id = '\(originalPhotoFolderID)';
        INSERT INTO photo_paths (fingerprint, current_path, folder_id, size, mtime_ms, last_seen_at)
        SELECT fingerprint, '\(offlinePhotoFolder)/copy.jpg', '\(offlinePhotoFolderID)', 1, 0, '2026-01-01T00:00:00.000Z' FROM photos
        WHERE folder_id <> '\(offlinePhotoFolderID)' AND missing_at IS NULL AND hidden_at IS NULL
            AND fingerprint IN (SELECT fingerprint FROM photo_analyses)
        ORDER BY fingerprint LIMIT 1;
        """)

        let isMounted = Atomic(false)
        let mounts: @Sendable () -> MountTable = {
            let boot = MountTable.Mount(path: "/", isLocal: true)
            let external = MountTable.Mount(path: share, isLocal: false)
            return MountTable(mounts: isMounted.load(ordering: .sequentiallyConsistent) ? [boot, external] : [boot])
        }
        let library = try await CatalogLibrary(home: fixture.home, mounts: mounts)

        func collectAll(_ query: CollectionQuery) async throws -> (items: [CollectionItem], first: CollectionPage) {
            let first = try await library.page(query)
            var items = first.items
            var cursor = first.nextCursor
            while let next = cursor {
                let page = try await library.page(query, after: next)
                items += page.items
                cursor = page.nextCursor
            }
            return (items, first)
        }

        var baselineQuery = CollectionQuery()
        baselineQuery.limit = 500
        let baseline = try await library.page(baselineQuery).items
        let offlineVideos = baseline.filter { $0.media == .video && $0.artwork.originalPath.hasPrefix(offlineVideoFolder) }
        let offlinePhotos = baseline.filter { $0.media == .photo && $0.artwork.originalPath.hasPrefix(offlinePhotoFolder) }
        try #require(!offlineVideos.isEmpty && !offlinePhotos.isEmpty)

        let expectedVideos = baseline.filter { $0.media == .video && !$0.isMissing && !$0.artwork.originalPath.hasPrefix(offlineVideoFolder) }
        let expectedPhotos = baseline.filter { $0.media == .photo && !$0.isMissing && !$0.artwork.originalPath.hasPrefix(offlinePhotoFolder) }

        for scope in [MediaScope.all, .video, .photo] {
            var query = CollectionQuery()
            query.media = scope
            query.filters.hideUnavailable = true
            query.limit = 7

            let (paged, first) = try await collectAll(query)
            let expected: [CollectionItem] = switch scope {
            case .all: expectedVideos + expectedPhotos
            case .video: expectedVideos
            case .photo: expectedPhotos
            }

            #expect(paged.allSatisfy { !$0.isMissing && !$0.artwork.originalPath.hasPrefix(share) }, "scope \(scope)")
            #expect(Set(paged.map(\.id)) == Set(expected.map(\.id)), "scope \(scope)")
            #expect(first.videoMatches == expectedVideos.count, "scope \(scope)")
            #expect(first.photoMatches == expectedPhotos.count, "scope \(scope)")
            #expect(first.total == expected.count, "scope \(scope)")
            #expect(try await library.count(query) == expected.count, "scope \(scope)")
            #expect(Set(try await library.identifiers(matching: query)) == Set(expected.map(\.id)), "scope \(scope)")
        }

        var offlineFolderQuery = CollectionQuery()
        offlineFolderQuery.filters.folderID = offlinePhotoFolderID
        let copiedToOfflineFolder = try await library.page(offlineFolderQuery).items
            .filter { !$0.isMissing && !$0.artwork.originalPath.hasPrefix(share) }.map(\.id)
        try #require(!copiedToOfflineFolder.isEmpty)
        offlineFolderQuery.filters.hideUnavailable = true
        let offlineFolderPage = try await library.page(offlineFolderQuery)
        #expect(offlineFolderPage.items.map(\.id) == copiedToOfflineFolder)
        #expect(offlineFolderPage.total == copiedToOfflineFolder.count && offlineFolderPage.photoMatches == copiedToOfflineFolder.count)
        #expect(try await library.count(offlineFolderQuery) == copiedToOfflineFolder.count)
        #expect(Set(try await library.identifiers(matching: offlineFolderQuery)) == Set(copiedToOfflineFolder))

        let searchTerm = try #require(offlinePhotos.first?.tags.first)
        for sort in [CollectionSort.relevance, .nameAscending] {
            var unfilteredSearch = CollectionQuery()
            unfilteredSearch.text = searchTerm
            unfilteredSearch.sort = sort
            unfilteredSearch.limit = 500
            let allMatches = try await library.page(unfilteredSearch).items
            let expectedMatches = allMatches.filter { !$0.isMissing && !$0.artwork.originalPath.hasPrefix(share) }

            var filteredSearch = unfilteredSearch
            filteredSearch.filters.hideUnavailable = true
            let page = try await library.page(filteredSearch)
            #expect(page.items.allSatisfy { !$0.isMissing && !$0.artwork.originalPath.hasPrefix(share) })
            #expect(Set(page.items.map(\.id)) == Set(expectedMatches.map(\.id)))
            #expect(page.total == expectedMatches.count)
            #expect(try await library.count(filteredSearch) == expectedMatches.count)
            #expect(Set(try await library.identifiers(matching: filteredSearch)) == Set(expectedMatches.map(\.id)))
        }

        isMounted.store(true, ordering: .sequentiallyConsistent)
        var reconnectedQuery = CollectionQuery()
        reconnectedQuery.media = .photo
        reconnectedQuery.filters.hideUnavailable = true
        reconnectedQuery.limit = 500
        let reconnected = try await library.page(reconnectedQuery)
        #expect(reconnected.items.filter { $0.artwork.originalPath.hasPrefix(offlinePhotoFolder) }.count == offlinePhotos.count)
        #expect(reconnected.photoTotal == expectedPhotos.count + offlinePhotos.count)
        #expect(try await library.count(reconnectedQuery) == reconnected.photoTotal)
    }
}
