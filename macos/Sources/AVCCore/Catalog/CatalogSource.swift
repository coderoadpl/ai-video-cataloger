import Foundation
import Synchronization

actor CatalogSource {
    struct Published {
        fileprivate(set) var clone: PrivateClone?
        fileprivate(set) var generation = 0
        fileprivate(set) var refreshFailure: (any Error)?
        fileprivate(set) var queryFailures: [String: any Error] = [:]

        var queryFailure: (any Error)? { queryFailures.min { $0.key < $1.key }?.value }
        var failure: (any Error)? { queryFailure ?? refreshFailure }
    }

    nonisolated let name: String
    private let path: String
    private let supportedVersion: Int
    private let isOptional: Bool
    private let copyFile: PrivateClone.CopyFile
    private let now: @Sendable () -> ContinuousClock.Instant
    private let queue: DispatchSerialQueue
    private let state = Mutex(Published())
    private var schedule = RefreshSchedule()

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    nonisolated var published: Published { state.withLock { $0 } }

    init(
        path: String, supportedVersion: Int, isOptional: Bool = false,
        copyFile: @escaping PrivateClone.CopyFile = PrivateClone.copyOnWrite,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }
    ) {
        name = (path as NSString).lastPathComponent
        queue = DispatchSerialQueue(label: "avc.snapshot.\(name)")
        self.path = path
        self.supportedVersion = supportedVersion
        self.isOptional = isOptional
        self.copyFile = copyFile
        self.now = now
    }

    func open() throws {
        publish(try prepare(qos: .userInitiated))
    }

    func openIfPresent() throws {
        guard isPresent else { return }
        let signature = SourceSignature(path: path)
        do {
            try open()
        } catch let error where !(error is CancellationError) {
            fail(error, at: signature)
        }
    }

    func refresh(immediately: Bool = false, bypassDebounce: Bool = false) {
        let (signature, current) = (SourceSignature(path: path), published)
        if current.clone == nil && current.refreshFailure == nil && !isPresent { return }
        if let clone = current.clone, clone.source == signature {
            state.withLock { $0.refreshFailure = nil }
            return schedule.succeeded()
        }
        guard schedule.isDue(signature, now: now(), bypassDebounce: bypassDebounce) || immediately else { return }
        do {
            publish(isPresent || !isOptional ? try prepare(qos: immediately ? .userInitiated : .utility) : nil)
        } catch {
            if !(error is CancellationError) { fail(error, at: signature) }
        }
    }

    nonisolated func recordQuery(_ query: String, on clone: PrivateClone, failure: (any Error)?) {
        state.withLock { if $0.clone === clone { $0.queryFailures[query] = failure } }
    }

    nonisolated func forgetQueryFailures() {
        state.withLock { $0.queryFailures = [:] }
    }

    nonisolated func database(reading clone: PrivateClone) throws -> CatalogDatabase {
        try CatalogDatabase(clone: clone, name: name, supportedVersion: supportedVersion)
    }

    private var isPresent: Bool { FileManager.default.fileExists(atPath: path) }

    private func prepare(qos: DispatchQoS.QoSClass) throws -> PrivateClone {
        guard isPresent else { throw CatalogError.databaseMissing(database: name) }
        let clone = try PrivateClone(of: path, qos: qos, copyFile: copyFile)
        _ = try database(reading: clone)
        return clone
    }

    private func publish(_ clone: PrivateClone?) {
        state.withLock { $0 = Published(clone: clone, generation: $0.generation + 1) }
        schedule.succeeded()
    }

    private func fail(_ error: any Error, at signature: SourceSignature?) {
        state.withLock { $0.refreshFailure = error }
        switch (error as? CatalogError, signature) {
        case (.migrationRequired, let signature?), (.snapshotIncompatible, let signature?):
            schedule.refused(signature)
        case (.snapshotDamaged, let signature?):
            schedule.damaged(signature, now: now())
        default:
            schedule.failed(now: now())
        }
    }
}

final class CatalogConnection {
    private let source: CatalogSource
    private var database: CatalogDatabase?

    init(source: CatalogSource) {
        self.source = source
    }

    func current() throws -> CatalogDatabase { try database(reading: publishedClone()) }

    func recording<Value>(_ query: String, _ read: (CatalogDatabase) throws -> Value) throws -> Value {
        let clone = try publishedClone()
        do {
            let value = try read(database(reading: clone))
            source.recordQuery(query, on: clone, failure: nil)
            return value
        } catch let error as CatalogError {
            if case .sqlite = error { source.recordQuery(query, on: clone, failure: error) }
            throw error
        }
    }

    private func publishedClone() throws -> PrivateClone {
        guard let clone = source.published.clone else {
            database = nil
            throw CatalogError.databaseMissing(database: source.name)
        }
        return clone
    }

    private func database(reading clone: PrivateClone) throws -> CatalogDatabase {
        if let database, database.reads(clone) { return database }
        let opened = try source.database(reading: clone)
        database = opened
        return opened
    }

    func dropCachedResults() {
        database?.dropCachedResults()
    }
}
