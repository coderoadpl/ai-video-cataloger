import AVCCore
import AppKit
import Synchronization

final class CancellableRequest<Value: Sendable>: Sendable {
    private enum State {
        case waiting(CheckedContinuation<Value?, Never>?)
        case cancelled
        case completed
    }

    private let state = Mutex<State>(.waiting(nil))
    private let cancelled = Atomic(false)

    var isActive: Bool { !cancelled.load(ordering: .acquiring) }

    func attach(_ continuation: CheckedContinuation<Value?, Never>) -> Bool {
        let shouldResumeNil = state.withLock { state -> Bool in
            switch state {
            case .waiting(nil):
                state = .waiting(continuation)
                return false
            case .waiting(.some):
                preconditionFailure("Continuation attached twice")
            case .cancelled, .completed:
                return true
            }
        }
        if shouldResumeNil {
            continuation.resume(returning: nil)
            return false
        }
        return true
    }

    func complete(with value: Value?) {
        let continuation = state.withLock { state -> CheckedContinuation<Value?, Never>? in
            guard case .waiting(let continuation) = state else { return nil }
            state = .completed
            return continuation
        }
        continuation?.resume(returning: value)
    }

    func cancel() {
        cancelled.store(true, ordering: .releasing)
        let continuation = state.withLock { state -> CheckedContinuation<Value?, Never>? in
            guard case .waiting(let continuation) = state else { return nil }
            state = .cancelled
            return continuation
        }
        continuation?.resume(returning: nil)
    }
}

final class ImagePipeline: Sendable {
    private final class Entry: Sendable {
        let image: CGImage
        let tried: [FileStamp]
        let request: UInt64

        init(image: CGImage, tried: [FileStamp], request: UInt64) {
            (self.image, self.tried, self.request) = (image, tried, request)
        }

        func isCurrent(for paths: [String]) -> Bool {
            paths.count >= tried.count && zip(paths, tried).allSatisfy { FileStamp(path: $0) == $1 }
        }
    }

    private final class Cache: @unchecked Sendable {
        private struct Ordering {
            var sequence: UInt64 = 0
            // Keeps latest stored sequence per key only while concurrent requests for that key exist, so ordering survives eviction without unbounded growth.
            var active: [String: Int] = [:]
            var latestStored: [String: UInt64] = [:]
        }

        let entries = NSCache<NSString, Entry>()
        private let ordering = Mutex(Ordering())

        var trackedOrderingCount: Int {
            ordering.withLock { $0.active.count + $0.latestStored.count }
        }

        func begin(for name: String) -> UInt64 {
            ordering.withLock { ordering in
                ordering.sequence += 1
                ordering.active[name, default: 0] += 1
                return ordering.sequence
            }
        }

        func end(for name: String) {
            ordering.withLock { ordering in
                guard let count = ordering.active[name] else { return }
                if count <= 1 {
                    ordering.active.removeValue(forKey: name)
                    ordering.latestStored.removeValue(forKey: name)
                } else {
                    ordering.active[name] = count - 1
                }
            }
        }

        func store(_ entry: Entry, name: String) {
            ordering.withLock { ordering in
                if let latest = ordering.latestStored[name], latest > entry.request { return }
                if let newer = entries.object(forKey: name as NSString), newer.request > entry.request { return }
                entries.setObject(entry, forKey: name as NSString, cost: entry.image.bytesPerRow * entry.image.height)
                if ordering.active[name, default: 0] > 1 || ordering.latestStored[name] != nil {
                    ordering.latestStored[name] = entry.request
                }
            }
        }

        func fallbackImage(for name: String, previous: Entry?) -> CGImage? {
            ordering.withLock { ordering in
                if let current = entries.object(forKey: name as NSString) { return current.image }
                guard let previous else { return nil }
                if let latest = ordering.latestStored[name], latest > previous.request { return nil }
                return previous.image
            }
        }
    }

    struct Limits {
        var bytes = 256 << 20
        var images = 2000
    }

    typealias Decode = @Sendable (_ path: String, _ maximumPixelSize: Int) -> CGImage?

    private let home: CatalogHome
    let artwork: ArtworkResolver
    private let decode: Decode
    private let cache = Cache()
    private let localQueue = OperationQueue.userInitiated(concurrency: max(4, ProcessInfo.processInfo.activeProcessorCount - 2))
    private struct FlightKey: Hashable {
        let name: String
        let maximumPixelSize: Int
        let stamps: [FileStamp]
    }
    private struct Waiter {
        let request: CancellableRequest<CGImage>
        let number: UInt64
    }
    private struct Flight {
        var waiters: [Waiter]
        var fallbackNumber: UInt64

        mutating func pruneInactive() {
            for waiter in waiters where !waiter.request.isActive {
                fallbackNumber = max(fallbackNumber, waiter.number)
            }
            waiters.removeAll { !$0.request.isActive }
        }
    }
    struct WorkHooks: Sendable {
        var beforeCandidates: @Sendable () -> Void = {}
        var beforeActiveCheck: @Sendable () -> Void = {}
        var afterAbandon: @Sendable () -> Void = {}
        var afterJoin: @Sendable () -> Void = {}
    }
    private struct RefreshResult {
        let image: CGImage?
        var tried: [FileStamp]?
    }
    private let hooks: WorkHooks
    private let flights = Mutex<[FlightKey: Flight]>([:])
    private let volumeQueues = Mutex<[String: OperationQueue]>([:])

    var trackedOrderingCount: Int { cache.trackedOrderingCount }

    func pendingOperationCount(on volume: String) -> Int {
        volumeQueues.withLock { $0[volume]?.operationCount ?? 0 }
    }

    init(
        home: CatalogHome, mounts: @escaping @Sendable () -> MountTable = MountMonitor.shared.current, limits: Limits = Limits(),
        decode: @escaping Decode = ImageDecoder.decode, hooks: WorkHooks = WorkHooks()
    ) {
        (self.home, self.decode, self.hooks) = (home, decode, hooks)
        artwork = ArtworkResolver(home: home, mounts: mounts)
        cache.entries.totalCostLimit = limits.bytes
        cache.entries.countLimit = limits.images
    }

    func cachedImage(for reference: ArtworkReference, size: ArtworkSize, maximumPixelSize: Int) -> CGImage? {
        cache.entries.object(forKey: Self.key(reference, size, maximumPixelSize))?.image
    }

    func cachedCrop(at path: String) -> CGImage? {
        cache.entries.object(forKey: path as NSString)?.image
    }

    func image(for reference: ArtworkReference, size: ArtworkSize, maximumPixelSize: Int) async -> CGImage? {
        await load(
            key: Self.key(reference, size, maximumPixelSize), maximumPixelSize: maximumPixelSize,
            resolvingOn: size == .original ? artwork.mountPath(of: reference) : nil,
            isCacheable: { size != .original || $0 == reference.originalPath },
            candidates: { [artwork] in artwork.candidates(for: reference, size: size) }
        )
    }

    func crop(at path: String, maximumPixelSize: Int) async -> CGImage? {
        await load(key: path as NSString, maximumPixelSize: maximumPixelSize, resolvingOn: artwork.mountPath(atPath: path)) { [artwork] in
            artwork.cropPath(path).map { [$0] } ?? []
        }
    }

    private func enqueue(on volume: String?, _ action: @escaping @Sendable () -> Void) {
        guard let volume else { localQueue.addOperation(action); return }
        volumeQueues.withLock { queues in
            if queues[volume] == nil {
                queues = queues.filter { $0.value.operationCount > 0 }
                queues[volume] = .userInitiated(concurrency: 3)
            }
            queues[volume]?.addOperation(action)
        }
    }

    private func load(
        key: NSString, maximumPixelSize: Int, resolvingOn volume: String? = nil,
        isCacheable: @escaping @Sendable (_ path: String) -> Bool = { _ in true },
        candidates: @escaping @Sendable () -> [String]
    ) async -> CGImage? {
        let name = key as String
        let request = CancellableRequest<CGImage>()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard request.attach(continuation) else { return }
                enqueue(on: volume) { [self] in
                    guard request.isActive else { return }
                    hooks.beforeCandidates()
                    guard request.isActive else { return }
                    // Numbered here, not when queued, so that waiting in the queue does not make a new look at the files count as old.
                    let number = cache.begin(for: name)
                    let paths = candidates()
                    guard request.isActive else { cache.end(for: name); return }
                    let external = paths.first { !($0 == home.root || $0.hasPrefix(home.root + "/")) }
                    let target = external.flatMap { artwork.mountPath(atPath: $0) }
                    let refresh: @Sendable () -> Void = { [self] in
                        defer { cache.end(for: name) }
                        guard request.isActive else { return }
                        if let cached = cache.entries.object(forKey: name as NSString), cached.isCurrent(for: paths) {
                            guard request.isActive else { return }
                            cache.store(Entry(image: cached.image, tried: cached.tried, request: number), name: name)
                            request.complete(with: cached.image)
                            return
                        }
                        let key = FlightKey(name: name, maximumPixelSize: maximumPixelSize, stamps: paths.map(FileStamp.init(path:)))
                        enum Action { case lead, follow, cancelled }
                        let action: Action = flights.withLock { flights in
                            guard request.isActive else { return .cancelled }
                            let waiter = Waiter(request: request, number: number)
                            if var flight = flights[key] {
                                flight.pruneInactive()
                                flight.waiters.append(waiter)
                                flight.fallbackNumber = max(flight.fallbackNumber, number)
                                flights[key] = flight
                                return .follow
                            }
                            flights[key] = Flight(waiters: [waiter], fallbackNumber: number)
                            return .lead
                        }
                        switch action {
                        case .cancelled: return
                        case .follow: hooks.afterJoin(); return
                        case .lead: break
                        }
                        var abandoned = false
                        let result = refreshedImage(name, from: paths, maximumPixelSize, isCacheable, while: {
                            hooks.beforeActiveCheck()
                            let active = flights.withLock { flights in
                                guard var flight = flights[key] else { return false }
                                flight.pruneInactive()
                                if !flight.waiters.isEmpty {
                                    flights[key] = flight
                                    return true
                                }
                                flights.removeValue(forKey: key)
                                abandoned = true
                                return false
                            }
                            if !active { hooks.afterAbandon() }
                            return active
                        })
                        guard !abandoned else { return }
                        let waiters = flights.withLock { flights in
                            guard let flight = flights.removeValue(forKey: key) else { return [Waiter]() }
                            if let image = result.image, let tried = result.tried {
                                let latest = flight.waiters.filter { $0.request.isActive }.map(\.number).max()
                                    ?? flight.fallbackNumber
                                cache.store(Entry(image: image, tried: tried, request: latest), name: name)
                            }
                            return flight.waiters
                        }
                        for waiter in waiters { waiter.request.complete(with: waiter.request.isActive ? result.image : nil) }
                    }
                    guard request.isActive else { cache.end(for: name); return }
                    // Candidate resolution can probe original files, so it too belongs to that volume's queue.
                    if target == volume { refresh() } else { enqueue(on: target, refresh) }
                }
            }
        } onCancel: { request.cancel() }
    }

    private func refreshedImage(
        _ name: String, from paths: [String], _ maximumPixelSize: Int,
        _ isCacheable: (_ path: String) -> Bool, while isActive: () -> Bool
    ) -> RefreshResult {
        let cached = cache.entries.object(forKey: name as NSString)
        if let cached, cached.isCurrent(for: paths) { return RefreshResult(image: cached.image, tried: cached.tried) }
        var tried: [FileStamp] = []
        for path in paths {
            guard isActive() else { return RefreshResult(image: nil) }
            let stamp = FileStamp(path: path)
            tried.append(stamp)
            guard stamp.exists, let image = decode(path, maximumPixelSize) else { continue }
            guard isCacheable(path) else {
                return RefreshResult(image: cache.fallbackImage(for: name, previous: cached) ?? image)
            }
            guard zip(paths, tried).allSatisfy({ FileStamp(path: $0) == $1 }) else { return RefreshResult(image: image) }
            return RefreshResult(image: image, tried: tried)
        }
        return RefreshResult(image: cache.fallbackImage(for: name, previous: cached))
    }

    private static func key(_ reference: ArtworkReference, _ size: ArtworkSize, _ maximumPixelSize: Int) -> NSString {
        let suffix = "#\(size)-\(maximumPixelSize)"
        return switch reference {
        case .photo(let fingerprint, _, _, _): "photo:\(fingerprint)\(suffix)" as NSString
        case .video: "video:\(reference.originalPath)\(suffix)" as NSString
        }
    }
}

extension OperationQueue {
    static func userInitiated(concurrency: Int) -> OperationQueue {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = concurrency
        queue.qualityOfService = .userInitiated
        return queue
    }
}

struct ArtworkRevision: Hashable {
    var catalog = 0
    var mounts = 0
}

extension LibraryModel {
    var artworkRevision: ArtworkRevision { ArtworkRevision(catalog: generation, mounts: mountGeneration) }
}
