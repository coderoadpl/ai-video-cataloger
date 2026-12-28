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
        let request: CancellableRequest
        let continuation: CheckedContinuation<CGImage?, Never>
    }
    private let flights = Mutex<[FlightKey: [Waiter]]>([:])
    private let volumeQueues = Mutex<[String: OperationQueue]>([:])

    init(
        home: CatalogHome, mounts: @escaping @Sendable () -> MountTable = MountMonitor.shared.current, limits: Limits = Limits(),
        decode: @escaping Decode = ImageDecoder.decode
    ) {
        (self.home, self.decode) = (home, decode)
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
        let request = CancellableRequest()
        let number = cache.begin()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                enqueue(on: volume) { [self] in
                    guard request.isActive else { continuation.resume(returning: nil); return }
                    let paths = candidates()
                    let external = paths.first { !($0 == home.root || $0.hasPrefix(home.root + "/")) }
                    let target = external.flatMap { artwork.mountPath(atPath: $0) }
                    let refresh: @Sendable () -> Void = { [self] in
                        guard request.isActive else { continuation.resume(returning: nil); return }
                        let key = FlightKey(name: name, maximumPixelSize: maximumPixelSize, stamps: paths.map(FileStamp.init(path:)))
                        let first = flights.withLock { flights in
                            let first = flights[key] == nil
                            flights[key, default: []].append(Waiter(request: request, continuation: continuation))
                            return first
                        }
                        guard first else { return }
                        let image = refreshedImage(name, request: number, from: paths, maximumPixelSize, isCacheable, while: {
                            flights.withLock { $0[key]?.contains { $0.request.isActive } ?? false }
                        })
                        let waiters = flights.withLock { $0.removeValue(forKey: key) ?? [] }
                        for waiter in waiters { waiter.continuation.resume(returning: waiter.request.isActive ? image : nil) }
                    }
                    // Candidate resolution can probe original files, so it too belongs to that volume's queue.
                    if target == volume { refresh() } else { enqueue(on: target, refresh) }
                }
            }
        } onCancel: { request.cancel() }
    }

    private func refreshedImage(
        _ name: String, request: UInt64, from paths: [String], _ maximumPixelSize: Int,
        _ isCacheable: (_ path: String) -> Bool, while isActive: () -> Bool
    ) -> CGImage? {
        let cached = cache.entries.object(forKey: name as NSString)
        if let cached, cached.isCurrent(for: paths) { return cached.image }
        var tried: [FileStamp] = []
        for path in paths where isActive() {
            let stamp = FileStamp(path: path)
            tried.append(stamp)
            guard stamp.exists, let image = decode(path, maximumPixelSize) else { continue }
            guard isCacheable(path) else { return cached?.image ?? image }
            guard zip(paths, tried).allSatisfy({ FileStamp(path: $0) == $1 }) else { return image }
            cache.store(Entry(image: image, tried: tried, request: request), name: name)
            return image
        }
        return cached?.image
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
