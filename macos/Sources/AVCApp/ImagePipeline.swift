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

        init(image: CGImage, tried: [FileStamp]) {
            (self.image, self.tried) = (image, tried)
        }

        func isCurrent(for paths: [String]) -> Bool {
            paths.count >= tried.count && zip(paths, tried).allSatisfy { FileStamp(path: $0) == $1 }
        }
    }

    private final class Cache: @unchecked Sendable {
        let entries = NSCache<NSString, Entry>()
        struct State {
            var next: UInt64 = 0
            var requests: [String: UInt64] = [:]
        }
        let state = Mutex(State())

        func begin(_ name: String) -> UInt64 {
            state.withLock {
                $0.next += 1
                $0.requests[name] = $0.next
                return $0.next
            }
        }

        func finish(_ name: String, _ request: UInt64) {
            state.withLock { if $0.requests[name] == request { $0.requests[name] = nil } }
        }

        func store(_ entry: Entry, name: String, request: UInt64) {
            state.withLock {
                guard $0.requests[name] == request else { return }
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
    // A stalled network share may block its decoders; local thumbnails must not wait behind them.
    private let remoteQueue = OperationQueue.userInitiated(concurrency: 3)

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
            isCacheable: { size != .original || $0 == reference.originalPath },
            candidates: { [artwork] in artwork.candidates(for: reference, size: size) }
        )
    }

    func crop(at path: String, maximumPixelSize: Int) async -> CGImage? {
        await load(key: path as NSString, maximumPixelSize: maximumPixelSize) { [artwork] in
            artwork.cropPath(path).map { [$0] } ?? []
        }
    }

    private func load(
        key: NSString, maximumPixelSize: Int,
        isCacheable: @escaping @Sendable (_ path: String) -> Bool = { _ in true },
        candidates: @escaping @Sendable () -> [String]
    ) async -> CGImage? {
        let name = key as String
        let request = CancellableRequest()
        let number = cache.begin(name)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                localQueue.addOperation { [self] in
                    let paths = request.isActive ? candidates() : []
                    let refresh: @Sendable () -> Void = { [self] in
                        defer { cache.finish(name, number) }
                        let image = request.isActive
                            ? refreshedImage(name, request: number, from: paths, maximumPixelSize, isCacheable, while: { request.isActive })
                            : nil
                        continuation.resume(returning: image)
                    }
                    if paths.allSatisfy({ $0.hasPrefix(home.root) }) { refresh() } else { remoteQueue.addOperation(refresh) }
                }
            }
        } onCancel: {
            request.cancel()
        }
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
            cache.store(Entry(image: image, tried: tried), name: name, request: request)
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
