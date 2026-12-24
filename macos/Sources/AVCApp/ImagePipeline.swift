import AVCCore
import AppKit
import Synchronization

private final class ImageRequest: Sendable {
    private let isCancelled = Atomic(false)
    var isActive: Bool { !isCancelled.load(ordering: .relaxed) }
    func cancel() { isCancelled.store(true, ordering: .relaxed) }
}

final class ImagePipeline: Sendable {
    private final class Cache: @unchecked Sendable {
        let images = NSCache<NSString, CGImage>()
    }

    struct Limits {
        var bytes = 256 << 20
        var images = 2000
    }

    private let home: CatalogHome
    let artwork: ArtworkResolver
    private let cache = Cache()
    private let localQueue = ImagePipeline.queue(concurrency: max(4, ProcessInfo.processInfo.activeProcessorCount - 2))
    // A stalled network share may block its decoders; local thumbnails must not wait behind them.
    private let remoteQueue = ImagePipeline.queue(concurrency: 3)

    init(home: CatalogHome, mounts: @escaping @Sendable () -> MountTable = MountMonitor.shared.current, limits: Limits = Limits()) {
        self.home = home
        artwork = ArtworkResolver(home: home, mounts: mounts)
        cache.images.totalCostLimit = limits.bytes
        cache.images.countLimit = limits.images
    }

    func cachedImage(for reference: ArtworkReference, size: ArtworkSize, maximumPixelSize: Int) -> CGImage? {
        cache.images.object(forKey: Self.key(reference, size, maximumPixelSize))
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
        if let cached = cache.images.object(forKey: key) { return cached }
        let name = key as String
        let request = ImageRequest()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                localQueue.addOperation { [self] in
                    let paths = request.isActive ? candidates() : []
                    let decode: @Sendable () -> Void = { [self] in
                        let decoded = request.isActive
                            ? ImageDecoder.decode(firstOf: paths, maximumPixelSize: maximumPixelSize)
                            : nil
                        if let decoded, isCacheable(decoded.path) {
                            let image = decoded.image
                            cache.images.setObject(image, forKey: name as NSString, cost: image.bytesPerRow * image.height)
                        }
                        continuation.resume(returning: decoded?.image)
                    }
                    if paths.allSatisfy({ $0.hasPrefix(home.root) }) { decode() } else { remoteQueue.addOperation(decode) }
                }
            }
        } onCancel: {
            request.cancel()
        }
    }

    private static func queue(concurrency: Int) -> OperationQueue {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = concurrency
        queue.qualityOfService = .userInitiated
        return queue
    }

    private static func key(_ reference: ArtworkReference, _ size: ArtworkSize, _ maximumPixelSize: Int) -> NSString {
        let suffix = "#\(size)-\(maximumPixelSize)"
        return switch reference {
        case .photo(let fingerprint, _, _, _): "photo:\(fingerprint)\(suffix)" as NSString
        case .video: "video:\(reference.originalPath)\(suffix)" as NSString
        }
    }
}
