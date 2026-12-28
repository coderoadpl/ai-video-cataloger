@testable import AVCCore
import AVCSynthetic
import Dispatch
import Foundation
import Synchronization
import Testing

@Suite("Snapshots are built beside the queries and swapped in when ready")
struct BackgroundSnapshotTests {
    private static let visible = "SELECT COUNT(*) FROM files WHERE hidden_at IS NULL"
    private static let hideEverything = "UPDATE files SET hidden_at = 'x'"

    private let fixture: SyntheticHome
    private var path: String { fixture.home.catalogDatabase }

    init() throws { fixture = try SyntheticHome() }

    @Test func queriesKeepAnsweringWhileACloneIsBuilt() async throws {
        let isHeld = Mutex(false)
        let (started, finish) = (AsyncStream<Void>.makeStream(), DispatchSemaphore(value: 0))
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion) { source, destination in
            if isHeld.withLock({ $0 }) {
                started.continuation.finish()
                finish.wait()
            }
            try PrivateClone.copyOnWrite(source, destination)
        }
        try await source.open()
        let connection = CatalogConnection(source: source)
        let before = try connection.current().reader.count(Self.visible)
        try CatalogWriter(path: path).execute(Self.hideEverything)
        isHeld.withLock { $0 = true }
        async let refreshed: Void = source.refresh(immediately: true)
        for await _ in started.stream {}
        #expect(try connection.current().reader.count(Self.visible) == before)
        #expect(source.published.generation == 1)
        isHeld.withLock { $0 = false }
        finish.signal()
        await refreshed
        #expect(before > 0)
        #expect(try connection.current().reader.count(Self.visible) == 0)
        #expect(source.published.generation == 2)
    }

    @Test func syntheticWriterCountsOnlyTheVideosItHid() async throws {
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion)
        try await source.open()
        let visible = try CatalogConnection(source: source).current().reader.count(Self.visible)
        let commits = try await SyntheticActivity.hideVideos(in: fixture.home, every: .milliseconds(1), for: .seconds(2))
        #expect(commits == visible)
    }

    @Test(arguments: [
        ("catalog.db", "UPDATE folders SET current_path = '/elsewhere/album' WHERE rowid = 1"),
        ("photos.db", "UPDATE photo_folders SET current_path = '/elsewhere/roll' WHERE rowid = 1"),
        ("catalog.db", "DELETE FROM folders"),
        ("photos.db", "UPDATE schema_meta SET version = 1"),
    ])
    func syntheticWriterRefusesAnyOtherCatalog(database: String, change: String) async throws {
        try CatalogWriter(path: "\(fixture.home.root)/\(database)").execute(change)
        let before = try fixture.footprint()
        await #expect(throws: (any Error).self) {
            _ = try await SyntheticActivity.hideVideos(in: fixture.home, every: .milliseconds(1), for: .seconds(2))
        }
        #expect(try fixture.footprint() == before)
    }

    @Test func busySourceKeepsTheSnapshotAndRecovers() async throws {
        let isBusy = Mutex(false)
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion) { source, destination in
            try PrivateClone.copyOnWrite(source, destination)
            guard isBusy.withLock({ $0 }) else { return }
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: source))
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: Data([0]))
        }
        try await source.open()
        let connection = CatalogConnection(source: source)
        isBusy.withLock { $0 = true }
        try CatalogWriter(path: path).execute(Self.hideEverything)
        await source.refresh(immediately: true)
        #expect(source.published.failure as? CatalogError == .sourceKeepsChanging(database: "catalog.db"))
        #expect(try connection.current().reader.count(Self.visible) > 0)
        isBusy.withLock { $0 = false }
        await source.refresh(immediately: true)
        #expect(source.published.failure == nil)
        #expect(try connection.current().reader.count(Self.visible) == 0)
    }

    @Test func burstOfChangesIsMergedIntoOneClone() async throws {
        let copies = Mutex(0)
        let source = CatalogSource(path: path, supportedVersion: CatalogSchema.catalogVersion) { source, destination in
            if !destination.hasSuffix("-wal") { copies.withLock { $0 += 1 } }
            try PrivateClone.copyOnWrite(source, destination)
        }
        try await source.open()
        let writer = try CatalogWriter(path: path)
        for _ in 0..<5 {
            try writer.execute("UPDATE files SET size = size + 1")
            await source.refresh()
        }
        #expect(copies.withLock { $0 } == 1)
        await source.refresh()
        #expect(copies.withLock { $0 } == 2)
        #expect(source.published.generation == 2)
    }
}

@Suite("A copy that cannot be used is not made again and again")
struct RepeatedCopyTests {
    private final class Probe: Sendable {
        enum Copy { case faithful, torn, failing }

        private let state = Mutex((copy: Copy.faithful, copies: 0, time: ContinuousClock.now))

        var copies: Int { state.withLock { $0.copies } }
        func makeCopies(_ copy: Copy) { state.withLock { $0.copy = copy } }

        func source(_ path: String, version: Int) -> CatalogSource {
            CatalogSource(path: path, supportedVersion: version, copyFile: copyFile, now: { self.state.withLock { $0.time } })
        }

        func refresh(_ source: CatalogSource, after seconds: Int...) async -> Int {
            let before = copies
            for wait in seconds {
                state.withLock { $0.time += .seconds(wait) }
                await source.refresh()
            }
            return copies - before
        }

        private func copyFile(_ source: String, _ destination: String) throws {
            guard !destination.hasSuffix("-wal") else { return try PrivateClone.copyOnWrite(source, destination) }
            let copy = state.withLock {
                $0.copies += 1
                return $0.copy
            }
            if copy == .failing { throw CocoaError(.fileReadUnknown) }
            try PrivateClone.copyOnWrite(source, destination)
            guard copy == .torn else { return }
            let handle = try FileHandle(forWritingTo: URL(fileURLWithPath: destination))
            defer { try? handle.close() }
            let size = try handle.seekToEnd()
            try handle.seek(toOffset: size / 2)
            try handle.write(contentsOf: Data(repeating: 0xFF, count: Int(size / 4)))
        }
    }

    private static let change = "UPDATE files SET size = size + 1"

    private let fixture: SyntheticHome
    private let probe = Probe()

    init() throws { fixture = try SyntheticHome() }

    private func openedCatalog() async throws -> CatalogSource {
        let source = probe.source(fixture.home.catalogDatabase, version: CatalogSchema.catalogVersion)
        try await source.open()
        return source
    }

    private func isDamaged(_ source: CatalogSource) -> Bool {
        if case .snapshotDamaged = source.published.failure as? CatalogError { true } else { false }
    }

    @Test func unsupportedSchemaIsCopiedOnceUntilTheFileChanges() async throws {
        let source = try await openedCatalog()
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion + 1)")
        #expect(await probe.refresh(source, after: 0, 2) == 1)
        let failure = CatalogError.snapshotIncompatible(database: "catalog.db", found: CatalogSchema.catalogVersion + 1, supported: CatalogSchema.catalogVersion)
        #expect(source.published.failure as? CatalogError == failure)
        #expect(await probe.refresh(source, after: 4, 8, 60, 3600) == 0)
        await source.refresh(immediately: true)
        #expect(probe.copies == 3)

        try writer.execute("UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion)")
        #expect(await probe.refresh(source, after: 0, 2) == 1)
        #expect(source.published.failure == nil)
        #expect(source.published.generation == 2)
    }

    @Test(arguments: [
        ("catalog.db", "search_documents", CatalogSchema.catalogVersion),
        ("photos.db", "photo_search_documents", CatalogSchema.photosVersion),
    ])
    func damagedDatabaseIsCopiedTwiceUntilTheFileChanges(database: String, table: String, version: Int) async throws {
        let path = "\(fixture.home.root)/\(database)"
        let source = probe.source(path, version: version)
        try await source.open()
        let writer = try CatalogWriter(path: path)
        try writer.execute("UPDATE \(table) SET description = description || ' unindexed' WHERE docid = 1")
        #expect(await probe.refresh(source, after: 0, 2) == 1)
        #expect(isDamaged(source))
        #expect(await probe.refresh(source, after: 3) == 0)
        #expect(await probe.refresh(source, after: 1) == 1)
        #expect(await probe.refresh(source, after: 4, 8, 60, 3600) == 0)
        #expect(isDamaged(source) && source.published.generation == 1)

        await source.refresh(immediately: true)
        #expect(probe.copies == 4)
        #expect(await probe.refresh(source, after: 4, 8, 60, 3600) == 0)

        try writer.execute("UPDATE \(table) SET description = replace(description, ' unindexed', '') WHERE docid = 1")
        #expect(await probe.refresh(source, after: 0, 2) == 1)
        #expect(source.published.failure == nil)
        #expect(source.published.generation == 2)
    }

    @Test func aHealthyDatabaseSurvivesOneTornCopy() async throws {
        let source = try await openedCatalog()
        try CatalogWriter(path: fixture.home.catalogDatabase).execute(Self.change)
        probe.makeCopies(.torn)
        #expect(await probe.refresh(source, after: 0, 2) == 1)
        #expect(isDamaged(source))
        probe.makeCopies(.faithful)
        #expect(await probe.refresh(source, after: 4) == 1)
        #expect(source.published.failure == nil)
        #expect(source.published.generation == 2)
    }

    @Test func aFailedCopyIsRetriedEvenAfterDamage() async throws {
        let source = try await openedCatalog()
        try CatalogWriter(path: fixture.home.catalogDatabase).execute(Self.change)
        probe.makeCopies(.failing)
        #expect(await probe.refresh(source, after: 0, 2, 4, 8, 16, 32, 60, 60) == 7)
        probe.makeCopies(.torn)
        #expect(await probe.refresh(source, after: 60, 60, 60, 60) == 2)

        probe.makeCopies(.failing)
        await source.refresh(immediately: true)
        #expect(source.published.failure is CocoaError)
        #expect(await probe.refresh(source, after: 4, 8) == 2)
        probe.makeCopies(.torn)
        #expect(await probe.refresh(source, after: 16, 32, 60) == 1)
    }
}

@Suite("When a refresh is due")
struct RefreshScheduleTests {
    private let start = ContinuousClock.now
    private let signatures: [SourceSignature?]

    init() throws {
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("avc-tests-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: scratch) }
        signatures = try (1...8).map { size in
            try Data(count: size).write(to: scratch)
            return SourceSignature(path: scratch.path)
        }
    }

    @Test func resumingSkipsDebounceButPreservesRefusalAndRetryBackoff() throws {
        let signature = try #require(signatures[0])
        var schedule = RefreshSchedule()
        let due1 = schedule.isDue(signature, now: start, bypassDebounce: true)
        #expect(due1)
        schedule.refused(signature)
        let due2 = !schedule.isDue(signature, now: start, bypassDebounce: true)
        #expect(due2)
        schedule.succeeded()
        schedule.failed(now: start)
        let due3 = !schedule.isDue(signature, now: start + .seconds(3), bypassDebounce: true)
        #expect(due3)
        let due4 = schedule.isDue(signature, now: start + .seconds(4), bypassDebounce: true)
        #expect(due4)
        schedule.damaged(signature, now: start)
        schedule.damaged(signature, now: start + .seconds(4))
        let due5 = !schedule.isDue(signature, now: start + .seconds(60), bypassDebounce: true)
        #expect(due5)
    }

    @Test func quietSourceIsDueAtTheNextCheck() {
        var schedule = RefreshSchedule()
        let due = [0, 1, 1].enumerated().map { check, signature in
            schedule.isDue(signatures[signature], now: start + .seconds(2 * check))
        }
        #expect(due == [false, false, true])
    }

    @Test func sourceThatKeepsChangingIsDueAfterTheLongestWait() {
        var schedule = RefreshSchedule()
        let due = signatures.enumerated().map { check, signature in
            schedule.isDue(signature, now: start + .seconds(2 * check))
        }
        #expect(due == [false, false, false, false, false, true, true, true])
    }

    @Test func failuresWaitLongerEachTimeUntilOneSucceeds() {
        var schedule = RefreshSchedule()
        var now = start
        for wait in [4, 8, 16, 32, 60, 60] {
            schedule.failed(now: now)
            let due = [wait - 1, wait].map { schedule.isDue(signatures[0], now: now + .seconds($0)) }
            #expect(due == [false, true])
            now += .seconds(wait)
        }
        schedule.succeeded()
        let due = [0, 2].map { schedule.isDue(signatures[0], now: now + .seconds($0)) }
        #expect(due == [false, true])
    }
}

@Suite("A failed photo query is remembered only for the snapshot it read")
struct QueryFailureTests {
    private static let failure = CatalogError.sqlite(code: 10, message: "disk I/O error")

    private let fixture: SyntheticHome
    private let library: CatalogLibrary
    private var source: CatalogSource { library.photoSource }

    init() async throws {
        fixture = try SyntheticHome()
        library = try await fixture.library()
    }

    private func fail(_ query: String, on connection: CatalogConnection) {
        #expect(throws: Self.failure) { try connection.recording(query) { _ in throw Self.failure } }
    }

    @Test func aGoodRunOfTheSameQueryClearsIt() {
        let connection = CatalogConnection(source: source)
        fail("page", on: connection)
        #expect(library.status.photosFailure as? CatalogError == Self.failure)
        #expect(!library.status.hasPhotos)
        #expect(throws: Never.self) { try connection.recording("total") { _ in } }
        #expect(!library.status.hasPhotos)
        #expect(throws: Never.self) { try connection.recording("page") { _ in } }
        #expect(library.status.photosFailure == nil)
        #expect(library.status.hasPhotos)
    }

    @Test func refreshingAnUnchangedLibraryAtOnceClearsIt() async {
        let revision = library.status.revision
        fail("page", on: CatalogConnection(source: source))
        #expect(await !library.refresh().hasPhotos)
        let status = await library.refresh(immediately: true)
        #expect(status.photosFailure == nil && status.hasPhotos && status.revision == revision)
    }

    @Test func aLateFailureOfAnOlderSnapshotIsIgnored() async throws {
        let older = try #require(source.published.clone)
        try CatalogWriter(path: fixture.home.photosDatabase).execute("UPDATE photos SET size = size + 1")
        await library.refresh(immediately: true)
        source.recordQuery("page", on: older, failure: Self.failure)
        #expect(library.status.photosFailure == nil && library.status.hasPhotos)
    }
}

@Suite("Each database degrades on its own")
struct DegradedCatalogTests {
    private let fixture: SyntheticHome

    init() throws { fixture = try SyntheticHome() }

    private func setAside(_ path: String) throws -> () throws -> Void {
        let aside = path + ".aside"
        try FileManager.default.moveItem(atPath: path, toPath: aside)
        return { try FileManager.default.moveItem(atPath: aside, toPath: path) }
    }

    @Test func failedRefreshKeepsTheLastSnapshot() async throws {
        let library = try await fixture.library()
        let (before, revision) = (try await library.page(CollectionQuery()), library.status.revision)
        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute("UPDATE files SET hidden_at = 'x'; UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion + 1)")
        let stale = await library.refresh(immediately: true)
        #expect(stale.catalogFailure as? CatalogError == .snapshotIncompatible(database: "catalog.db", found: CatalogSchema.catalogVersion + 1, supported: CatalogSchema.catalogVersion))
        #expect(stale.revision == revision)
        #expect(try await library.page(CollectionQuery()) == before)

        try writer.execute("UPDATE schema_meta SET version = \(CatalogSchema.catalogVersion)")
        let recovered = await library.refresh(immediately: true)
        #expect(recovered.catalogFailure == nil)
        #expect(recovered.revision != revision)
        #expect(try await library.page(CollectionQuery()).videoTotal == 0)
    }

    @Test func catalogRemovedAfterOpeningKeepsTheLastSnapshot() async throws {
        let library = try await fixture.library()
        let before = try await library.page(CollectionQuery())
        let restore = try setAside(fixture.home.catalogDatabase)
        let stale = await library.refresh(immediately: true)
        #expect(stale.catalogFailure as? CatalogError == .databaseMissing(database: "catalog.db"))
        #expect(try await library.page(CollectionQuery()) == before)
        try restore()
        #expect(await library.refresh(immediately: true).catalogFailure == nil)
    }

    @Test(arguments: [
        "UPDATE photo_search_documents SET description = 'never indexed' WHERE docid = 1",
        "UPDATE schema_meta SET version = 1",
    ])
    func unreadablePhotosLeaveTheVideos(_ damage: String) async throws {
        let whole = try await fixture.library().page(CollectionQuery())
        try CatalogWriter(path: fixture.home.photosDatabase).execute(damage)
        let library = try await fixture.library()
        #expect(library.status.photosFailure is CatalogError)
        #expect(!library.status.hasPhotos)
        #expect(library.status.catalogFailure == nil)
        let page = try await library.page(CollectionQuery())
        #expect(page.videoTotal == whole.videoTotal)
        #expect(page.photoTotal == 0)
        #expect(try await library.facets().tags.isEmpty == false)
        #expect(try await library.people().isEmpty == false)
        #expect(try await library.mapTotals().totalFiles == whole.videoTotal)
    }

    @Test func failingPhotoQueryLeavesTheVideos() async throws {
        try CatalogWriter(path: fixture.home.photosDatabase).execute("ALTER TABLE photos RENAME TO renamed_photos")
        let library = try await fixture.library()
        #expect(library.status.photosFailure == nil)
        let page = try await library.page(CollectionQuery())
        #expect(page.videoTotal > 0)
        #expect(page.photoTotal == 0)
        #expect(library.status.photosFailure is CatalogError)
        #expect(!library.status.hasPhotos)
    }

    @Test func photosFollowTheirDatabase() async throws {
        let whole = try await fixture.library().page(CollectionQuery())
        let restore = try setAside(fixture.home.photosDatabase)
        let library = try await fixture.library()
        #expect(library.status.photosFailure == nil)
        #expect(try await library.page(CollectionQuery()).photoTotal == 0)
        try restore()
        #expect(await library.refresh(immediately: true).hasPhotos)
        #expect(try await library.page(CollectionQuery()) == whole)

        _ = try setAside(fixture.home.photosDatabase)
        let removed = await library.refresh(immediately: true)
        #expect(!removed.hasPhotos)
        #expect(removed.photosFailure == nil)
        let page = try await library.page(CollectionQuery())
        #expect(page.videoTotal == whole.videoTotal)
        #expect(page.photoTotal == 0)
    }
}
