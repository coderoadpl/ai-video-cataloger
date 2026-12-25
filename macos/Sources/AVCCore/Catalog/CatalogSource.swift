import Foundation
import Synchronization

actor CatalogSource {
    struct Published {
        fileprivate(set) var clone: PrivateClone?
        fileprivate(set) var generation = 0
        fileprivate(set) var refreshFailure: (any Error)?
        fileprivate(set) var queryFailure: (any Error)?

        var failure: (any Error)? { refreshFailure ?? queryFailure }
    }

    nonisolated let name: String
    private let path: String
    private let supportedVersion: Int
    private let isOptional: Bool
    private let copyFile: PrivateClone.CopyFile
    private let queue: DispatchSerialQueue
    private let state = Mutex(Published())
    private var schedule = RefreshSchedule()

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    nonisolated var published: Published { state.withLock { $0 } }

    init(
        path: String, supportedVersion: Int, isOptional: Bool = false,
        copyFile: @escaping PrivateClone.CopyFile = PrivateClone.copyOnWrite
    ) {
        name = (path as NSString).lastPathComponent
        queue = DispatchSerialQueue(label: "avc.snapshot.\(name)")
        self.path = path
        self.supportedVersion = supportedVersion
        self.isOptional = isOptional
        self.copyFile = copyFile
    }

    func open() throws {
        publish(try prepare(qos: .userInitiated))
    }

    func openIfPresent() throws {
        guard isPresent else { return }
        do {
            try open()
        } catch let error where !(error is CancellationError) {
            fail(error)
        }
    }

    func refresh(immediately: Bool = false) {
        let (signature, current) = (SourceSignature(path: path), published)
        if current.clone == nil && current.refreshFailure == nil && !isPresent { return }
        if let clone = current.clone, clone.source == signature {
            state.withLock { $0.refreshFailure = nil }
            return schedule.succeeded()
        }
        guard schedule.isDue(signature, now: .now) || immediately else { return }
        do {
            publish(isPresent || !isOptional ? try prepare(qos: .utility) : nil)
        } catch {
            if !(error is CancellationError) { fail(error) }
        }
    }

    nonisolated func recordQueryFailure(_ error: any Error) {
        state.withLock { $0.queryFailure = error }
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

    private func fail(_ error: any Error) {
        state.withLock { $0.refreshFailure = error }
        schedule.failed(now: .now)
    }
}

final class CatalogConnection {
    private let source: CatalogSource
    private var database: CatalogDatabase?

    init(source: CatalogSource) {
        self.source = source
    }

    func current() throws -> CatalogDatabase {
        guard let clone = source.published.clone else {
            database = nil
            throw CatalogError.databaseMissing(database: source.name)
        }
        if let database, database.reads(clone) { return database }
        let opened = try source.database(reading: clone)
        database = opened
        return opened
    }

    func dropCachedResults() {
        database?.dropCachedResults()
    }
}
