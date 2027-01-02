import AppKit
import AVCCore
import AVCSynthetic
import SwiftUI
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

    enum Refresh: CaseIterable { case catalog, filteredCatalog, unrelatedMount, disconnect }

    @Test(arguments: Refresh.allCases)
    func activeRefreshKeepsTheGridAndKeyboardUntilReplacement(_ refresh: Refresh) async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        model.hidesUnavailable = refresh != .catalog
        await model.reloadCollection()
        await model.loadMoreIfNeeded(at: model.items.count - 1)
        let items = model.items
        let page = try #require(model.page)
        try #require(items.count == 2 * model.query.limit)
        let state = ScrollState()
        let window = HostedApp.host(
            CollectionView(model: model, scrollAnchor: Binding(get: { state.anchor }, set: { state.anchor = $0 })),
            width: 1000, height: 800
        )
        defer { window.close() }
        try await HostedApp.waitUntil("the grid takes focus") { grid(in: window) != nil && window.firstResponder !== window }
        let scroll = try #require(grid(in: window))
        let index = 140
        model.selection = items[index].id
        try await HostedApp.waitUntil("the grid scrolls to the selection") { scroll.contentView.bounds.minY > 1000 }
        let origin = scroll.contentView.bounds.minY
        let anchor = state.anchor
        let responder = window.firstResponder
        switch refresh {
        case .catalog, .filteredCatalog:
            let video = try #require(items.last { $0.media == .video && !$0.isMissing })
            try Originals.execute([(model.home.catalogDatabase, "UPDATE files SET hidden_at = 1 WHERE fingerprint = '\(video.fingerprint)'")])
            await model.reload()
        case .unrelatedMount: model.volumesChanged()
        case .disconnect: disconnect()
        }
        try await mounts.delay({ await model.reloadCollection() }, afterMountRead: false) {
            if model.items.isEmpty {
                try await HostedApp.waitUntil("the grid lays out the empty document") { (scroll.documentView?.bounds.height ?? 0) < 800 }
            }
            #expect(model.items.count == items.count)
            #expect(model.page?.total == page.total)
            #expect(model.selection == items[index].id && model.selectedIndex == index)
            #expect(scroll.contentView.bounds.minY == origin)
            #expect(state.anchor == anchor && window.firstResponder === responder)
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                let event = try #require(NSEvent.keyEvent(
                    with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, characters: "\u{F703}", charactersIgnoringModifiers: "\u{F703}",
                    isARepeat: false, keyCode: 124
                ))
                window.sendEvent(event)
            }
            #expect(model.selection == items[index + 1].id)
        }
        try await HostedApp.waitUntil("the replacement grid is laid out") { (scroll.documentView?.bounds.height ?? 0) > 1000 }
        #expect(model.items.count == items.count)
        #expect(scroll.contentView.bounds.minY == origin)
        #expect(model.selection == items[index + 1].id && window.firstResponder === responder)
        switch refresh {
        case .catalog, .filteredCatalog: #expect(model.page?.total == page.total - 1)
        case .unrelatedMount: #expect(model.page?.total == page.total)
        case .disconnect: #expect((model.page?.total ?? .max) < page.total && !model.items.contains { isExternal($0) })
        }
    }

    @Observable fileprivate final class ScrollState {
        var anchor: MediaID?
    }

    private func grid(in window: NSWindow) -> NSScrollView? {
        var views = [window.contentView].compactMap(\.self)
        while let view = views.popLast() {
            if let scroll = view as? NSScrollView, scroll.bounds.height > 400 { return scroll }
            views += view.subviews
        }
        return nil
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
        gate?.pause()
        let boot = MountTable.Mount(path: "/", isLocal: true)
        let share = MountTable.Mount(path: Self.share, isLocal: false)
        return MountTable(mounts: connected ? [boot, share] : [boot])
    }

    @MainActor func delay(
        _ read: @escaping @MainActor () async -> Void, afterMountRead: Bool = true, during change: () async throws -> Void
    ) async throws {
        let gate = Gate()
        if afterMountRead { state.withLock { $0.next = gate } } else { gate.pause() }
        let request = Task { await withTaskExecutorPreference(gate) { await read() } }
        do {
            try await HostedApp.waitUntil("the catalog read reaches the gate") { !gate.pending.isEmpty }
            try await change()
        } catch {
            request.cancel()
            state.withLock { $0.next = nil }
            gate.release()
            throw error
        }
        gate.release()
        await request.value
    }

    // Hold jobs, not threads: the replacement read must run even when the shared pool is busy.
    private final class Gate: TaskExecutor {
        private let paused = Mutex(false)
        @MainActor private(set) var pending: [UnownedJob] = []

        func pause() { paused.withLock { $0 = true } }

        func enqueue(_ job: consuming ExecutorJob) {
            let job = UnownedJob(job)
            DispatchQueue.main.async {
                if self.paused.withLock({ $0 }) { self.pending.append(job) }
                else { job.runSynchronously(on: self.asUnownedTaskExecutor()) }
            }
        }

        @MainActor func release() {
            paused.withLock { $0 = false }
            for job in pending { job.runSynchronously(on: asUnownedTaskExecutor()) }
            pending.removeAll()
        }
    }
}
