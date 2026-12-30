import AVCCore
import AppKit
import Synchronization

final class CancellableRequest: Sendable {
    private let isCancelled = Atomic(false)
    var isActive: Bool { !isCancelled.load(ordering: .relaxed) }
    func cancel() { isCancelled.store(true, ordering: .relaxed) }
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
        let entries = NSCache<NSString, Entry>()
        let sequence = Mutex<UInt64>(0)

        func begin() -> UInt64 { sequence.withLock { $0 += 1; return $0 } }

        func store(_ entry: Entry, name: String) {
            sequence.withLock { _ in
                if let newer = entries.object(forKey: name as NSString), newer.request > entry.request { return }
                entries.setObject(entry, forKey: name as NSString, cost: entry.image.bytesPerRow * entry.image.height)
            }
        }
    }

    struct Limits {
        var bytes = 256 << 20
        var images = 2000
    }

    typealias Decode = @Sendable (_ path: String, _ maximumPixelSize: Int) -> CGImage?

    static let localConcurrency = max(4, ProcessInfo.processInfo.activeProcessorCount - 2)
    static let volumeConcurrency = 3

    private let home: CatalogHome
    let artwork: ArtworkResolver
    private let decode: Decode
    private let cache = Cache()
    private let localQueue = OperationQueue.userInitiated(concurrency: localConcurrency)
    private struct FlightKey: Hashable {
        let name: String
        let maximumPixelSize: Int
        let stamps: [FileStamp]
    }
    private struct Waiter {
        let request: CancellableRequest
        let number: UInt64
        let continuation: CheckedContinuation<CGImage?, Never>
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
    private let flights = Mutex<[FlightKey: [Waiter]]>([:])
    private let volumeQueues = Mutex<[String: OperationQueue]>([:])

    var activeFlightCount: Int { flights.withLock(\.count) }
    var hasPendingVolumeOperations: Bool {
        volumeQueues.withLock { $0.values.contains { $0.operationCount > 0 } }
    }
    var volumeQueueCount: Int { volumeQueues.withLock(\.count) }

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
                queues[volume] = .userInitiated(concurrency: Self.volumeConcurrency)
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
        let request = CancellableRequest()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                enqueue(on: volume) { [self] in
                    guard request.isActive else { continuation.resume(returning: nil); return }
                    hooks.beforeCandidates()
                    // Numbered here, not when queued, so that waiting in the queue does not make a new look at the files count as old.
                    let number = cache.begin()
                    let paths = candidates()
                    let external = paths.first { !($0 == home.root || $0.hasPrefix(home.root + "/")) }
                    let target = external.flatMap { artwork.mountPath(atPath: $0) }
                    let refresh: @Sendable () -> Void = { [self] in
                        guard request.isActive else { continuation.resume(returning: nil); return }
                        if let cached = cache.entries.object(forKey: name as NSString), cached.isCurrent(for: paths) {
                            cache.store(Entry(image: cached.image, tried: cached.tried, request: number), name: name)
                            continuation.resume(returning: cached.image)
                            return
                        }
                        let key = FlightKey(name: name, maximumPixelSize: maximumPixelSize, stamps: paths.map(FileStamp.init(path:)))
                        let first = flights.withLock { flights in
                            let first = flights[key] == nil
                            flights[key, default: []].append(Waiter(request: request, number: number, continuation: continuation))
                            return first
                        }
                        guard first else { return hooks.afterJoin() }
                        var abandoned: [Waiter]?
                        let result = refreshedImage(name, from: paths, maximumPixelSize, isCacheable, while: {
                            hooks.beforeActiveCheck()
                            let active = flights.withLock { flights in
                                if flights[key]?.contains(where: { $0.request.isActive }) == true { return true }
                                abandoned = flights.removeValue(forKey: key)
                                return false
                            }
                            if !active { hooks.afterAbandon() }
                            return active
                        })
                        let waiters: [Waiter]
                        if let abandoned { waiters = abandoned } else {
                            waiters = flights.withLock { flights in
                                let waiters = flights.removeValue(forKey: key) ?? []
                                if let image = result.image, let tried = result.tried,
                                   let latest = (waiters.filter { $0.request.isActive }.map(\.number).max() ?? waiters.map(\.number).max()) {
                                    cache.store(Entry(image: image, tried: tried, request: latest), name: name)
                                }
                                return waiters
                            }
                        }
                        for waiter in waiters { waiter.continuation.resume(returning: waiter.request.isActive ? result.image : nil) }
                    }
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
            guard isCacheable(path) else { return RefreshResult(image: cached?.image ?? image) }
            guard zip(paths, tried).allSatisfy({ FileStamp(path: $0) == $1 }) else { return RefreshResult(image: image) }
            return RefreshResult(image: image, tried: tried)
        }
        return RefreshResult(image: cached?.image)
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
