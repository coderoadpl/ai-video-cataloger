import AVCCore
import AVCSynthetic
import Foundation
import Synchronization
import Testing
@testable import AVCApp

@MainActor
@Suite("Collection availability")
struct CollectionAvailabilityTests {
    private let scratch: ScratchDirectory
    private let model: LibraryModel
    private let mounts = TestMounts()

    init() async throws {
        scratch = try ScratchDirectory()
        let home = CatalogHome(homeDirectory: scratch.url.path)
        var profile = SyntheticProfile.small
        profile.videos = 350
        profile.photos = 350
        try SyntheticCatalog.create(in: home, profile: profile)
        let share = TestMounts.share
        let roll = "/synthetic/library/photos/roll-0001"
        try Originals.execute([
            (home.catalogDatabase, """
            UPDATE folders SET current_path = '\(share)/video' WHERE folder_id = 'folder-0001';
            UPDATE files SET captured_at = '2024-12-01T00:00:00.000Z' WHERE folder_id = 'folder-0001';
            """),
            (home.photosDatabase, """
            UPDATE photo_folders SET current_path = '\(share)/photo' WHERE current_path = '\(roll)';
            UPDATE photos SET current_path = replace(current_path, '\(roll)', '\(share)/photo'),
                captured_at = '2024-12-01T00:00:00.000Z' WHERE folder_id = '\(FolderIdentity.derivedID(forPath: roll))';
            """),
        ])
        model = LibraryModel(home: home, text: Localization(language: "en"))
        model.hidesUnavailable = true
        await model.open(mounts: mounts.current)
    }

    @Test func returningAfterACatalogChangeUsesTheNewGeneration() async throws {
        await model.reloadCollection()
        try #require(model.items.contains { $0.media == .video })
        model.show(.people)
        try Originals.execute([(model.home.catalogDatabase, "UPDATE files SET hidden_at = 1")])
        await model.reload()
        let away = RootView.collectionKey(for: model)
        await model.reloadCollection()
        model.show(.collection)
        #expect(model.items.isEmpty && model.page == nil)
        if away != RootView.collectionKey(for: model) { await model.reloadCollection() }
        #expect(model.page?.videoMatches == 0)
        #expect(!model.items.isEmpty && model.items.allSatisfy { $0.media == .photo })
    }

    @Test func returningAfterAMountChangeInvalidatesTheGridBeforeTheTaskRuns() async throws {
        let library = try #require(model.library)
        var all = model.query
        all.limit = 1000
        let baseline = try await library.page(all).items
        let available = baseline.filter { !isExternal($0) }
        await model.reloadCollection()
        await model.loadMoreIfNeeded(at: model.items.count - 1)
        let depth = model.items.count
        try #require(depth > model.query.limit && available.count > depth)
        let external = try #require(model.items.first { isExternal($0) })
        model.selection = external.id
        await model.selectAll()
        model.isPreviewing = true
        try #require(model.selection == external.id && model.picked.ids.count == baseline.count)

        model.show(.map)
        disconnect()
        let away = RootView.collectionKey(for: model)
        await model.reloadCollection()
        model.show(.collection)
        #expect(model.items.isEmpty && model.page == nil)
        #expect(away != RootView.collectionKey(for: model))
        if away != RootView.collectionKey(for: model) { await model.reloadCollection() }
        await model.loadTotals()
        try #require(model.page?.total == available.count)
        #expect(model.items == Array(available.prefix(depth)))
        #expect(model.page?.videoMatches == available.count { $0.media == .video })
        #expect(model.page?.photoMatches == available.count { $0.media == .photo })
        #expect(model.picked.ids == Set(available.map(\.id)))
        #expect(!model.isPreviewing && model.totals?.files == available.count)

        mounts.connected = true
        model.volumesChanged()
        await model.reloadCollection()
        #expect(model.page?.total == baseline.count && model.items == Array(baseline.prefix(depth)))
        #expect(model.picked.ids == Set(available.map(\.id)))
    }

    @Test func missingOptionalPhotoDatabaseNeedsNoNotice() async throws {
        try FileManager.default.removeItem(atPath: model.home.photosDatabase)
        await model.reload()
        await model.reloadCollection()
        #expect(model.notices.isEmpty && model.page?.photoMatches == 0)
        #expect(!model.items.isEmpty && model.items.allSatisfy { $0.media == .video })
    }

    @Test func aFailedPhotoFolderReadLeavesVideosAndTheNoticeUntilRecovery() async throws {
        let path = model.home.photosDatabase
        try Originals.execute([(path, "ALTER TABLE photo_folders RENAME COLUMN display_name TO renamed")])
        await model.reload()
        let library = try #require(model.library)
        var unfiltered = model.query
        unfiltered.filters.hideUnavailable = false
        unfiltered.limit = 1000
        let baseline = try await library.page(unfiltered)
        let term = try #require(baseline.items.first { $0.media == .photo && !$0.isMissing }?.tags.first)
        for search in [nil, term] {
            model.searchText = search ?? ""
            unfiltered.text = search
            let matches = try await library.page(unfiltered).items
            try #require(matches.contains { $0.media == .photo && !$0.isMissing })
            let videos = matches.filter { $0.media == .video && !$0.isMissing }
            try #require(!videos.isEmpty)
            await model.reloadCollection()
            #expect(model.notices.map { $0.hasPrefix("Photos are unavailable.") } == [true])
            #expect(model.page?.photoTotal == 0 && model.page?.photoMatches == 0)
            #expect(model.page?.videoTotal == videos.count)
            #expect(model.items.map(\.id) == videos.prefix(model.query.limit).map(\.id))
            #expect(try await library.count(model.query) == videos.count)
            await model.selectAll()
            #expect(model.picked.ids == Set(videos.map(\.id)))
        }
        try Originals.execute([(path, "ALTER TABLE photo_folders RENAME COLUMN renamed TO display_name")])
        await model.reload()
        await model.reloadCollection()
        #expect(model.notices.isEmpty && model.items.contains { $0.media == .photo })
    }

    @Test func aRoundTripWithoutChangesKeepsTheLoadedPagesAndSelection() async throws {
        await model.reloadCollection()
        await model.loadMoreIfNeeded(at: model.items.count - 1)
        try #require(model.items.count > model.query.limit)
        let last = try #require(model.items.last).id
        model.selection = last
        let (items, page, reads) = (model.items, model.page, mounts.reads)
        model.show(.map)
        let away = RootView.collectionKey(for: model)
        await model.reloadCollection()
        model.show(.collection)
        if away != RootView.collectionKey(for: model) { await model.reloadCollection() }
        #expect(mounts.reads == reads)
        #expect(model.items == items && model.page == page)
        #expect(model.selection == last)
    }

    @Test func lateFirstPageCannotBringBackUnavailableFiles() async throws {
        let library = try #require(model.library)
        let before = try await library.count(model.query)
        try await mounts.delay({ await model.reloadCollection() }) {
            disconnect()
            await model.reloadCollection()
        }
        let after = try await library.count(model.query)
        #expect(after < before && model.page?.total == after)
    }

    @Test func lateNextPageCannotAppendEvenAtTheSameCursor() async throws {
        await model.reloadCollection()
        let cursor = try #require(model.page?.nextCursor)
        let first = model.items
        try await mounts.delay({ await model.loadMoreIfNeeded(at: first.count - 1) }) {
            disconnect()
            await model.reloadCollection()
            #expect(model.page?.nextCursor == cursor)
        }
        #expect(model.items.count == first.count)
        await model.loadMoreIfNeeded(at: first.count - 1)
        #expect(model.items.count > first.count && !model.items.contains { isExternal($0) })
    }

    @Test func lateSelectAllCannotRestoreTheOldSelection() async throws {
        await model.reloadCollection()
        let chosen = try #require(model.items.first).id
        model.selection = chosen
        try await mounts.delay({ await model.selectAll() }) {
            disconnect()
            await model.reloadCollection()
        }
        #expect(model.picked.ids == [chosen])
    }

    private func disconnect() {
        mounts.connected = false
        model.volumesChanged()
    }

    private func isExternal(_ item: CollectionItem) -> Bool {
        item.artwork.originalPath.hasPrefix(TestMounts.share + "/")
    }
}

private final class TestMounts: Sendable {
    static let share = "/" + "Volumes" + "/share"
    private struct State {
        var connected = true
        var reads = 0
        var next: Gate?
    }
    private let state = Mutex(State())
    var reads: Int { state.withLock { $0.reads } }
    var connected: Bool {
        get { state.withLock { $0.connected } }
        set { state.withLock { $0.connected = newValue } }
    }

    func current() -> MountTable {
        let (connected, gate) = state.withLock { state in
            state.reads += 1
            defer { state.next = nil }
            return (state.connected, state.next)
        }
        if let gate {
            gate.entered.continuation.yield()
            gate.release.wait()
        }
        let boot = MountTable.Mount(path: "/", isLocal: true)
        let share = MountTable.Mount(path: Self.share, isLocal: false)
        return MountTable(mounts: connected ? [boot, share] : [boot])
    }

    @MainActor func delay(_ read: @escaping @MainActor () async -> Void, during change: () async -> Void) async throws {
        let gate = Gate()
        state.withLock { $0.next = gate }
        let request = Task {
            defer { gate.entered.continuation.finish() }
            await withTaskExecutorPreference(gate) { await read() }
        }
        var events = gate.entered.stream.makeAsyncIterator()
        let entered = await events.next() != nil
        try #require(entered)
        await change()
        gate.release.signal()
        await request.value
    }

    // The synchronous mount provider must not park a thread from Swift's cooperative pool.
    private final class Gate: TaskExecutor {
        let entered = AsyncStream<Void>.makeStream()
        let release = DispatchSemaphore(value: 0)
        private let queue = DispatchQueue(label: "avc.tests.mounts")

        func enqueue(_ job: consuming ExecutorJob) {
            let job = UnownedJob(job)
            queue.async { job.runSynchronously(on: self.asUnownedTaskExecutor()) }
        }
    }
}
