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
}
