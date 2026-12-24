import AVCCore
import AVFoundation
import Observation

struct FileLocation: Sendable {
    private static let queue = DispatchQueue(label: "avc.playback.location", qos: .userInitiated, attributes: .concurrent)

    let originalPath: String
    let resolvedPath: String
    let volumePath: String?

    static func resolving(_ url: URL) async -> FileLocation {
        await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: FileLocation(readingFrom: url)) }
        }
    }

    func isOn(_ volume: URL) -> Bool {
        let volume = volume.path
        return volumePath == volume || resolvedPath.isInside(volume) || originalPath.isInside(volume)
    }
}

private extension FileLocation {
    init(readingFrom url: URL) {
        let resolved = url.resolvingSymlinksInPath()
        originalPath = url.path
        resolvedPath = resolved.path
        volumePath = (try? resolved.resourceValues(forKeys: [.volumeURLKey]))?.volume?.path
    }
}

@MainActor
@Observable
final class PlaybackController {
    enum State {
        case idle, loading, ready, unplayable
    }

    let player = AVPlayer()
    private(set) var state = State.idle
    private(set) var url: URL?
    private(set) var codec: String?
    @ObservationIgnored private var location: FileLocation?
    @ObservationIgnored private var statusObservation: NSKeyValueObservation?

    init() {
        player.allowsExternalPlayback = false
    }

    func play(_ requested: URL) async {
        release()
        (url, state) = (requested, .loading)
        let location = await FileLocation.resolving(requested)
        guard !Task.isCancelled, url == requested else { return }
        self.location = location
        let asset = AVURLAsset(
            url: requested, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue]
        )
        let isPlayable = (try? await asset.load(.isPlayable)) ?? false
        let codec = isPlayable ? await Self.codec(of: asset) : nil
        guard !Task.isCancelled, url == requested else { return }
        guard isPlayable else {
            state = .unplayable
            return
        }
        self.codec = codec
        start(AVPlayerItem(asset: asset))
    }

    func togglePlayback() {
        guard let item = player.currentItem else { return }
        guard player.rate == 0 else { return player.pause() }
        if item.duration.isNumeric, item.currentTime() >= item.duration { player.seek(to: .zero) }
        player.play()
    }

    func release() {
        statusObservation = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        (state, url, codec, location) = (.idle, nil, nil, nil)
    }

    func releaseFiles(onVolume volume: URL) {
        guard url != nil else { return }
        let mayHoldFile = location?.isOn(volume) ?? true
        if mayHoldFile { release() }
    }

    private func start(_ item: AVPlayerItem) {
        statusObservation = item.observe(\.status) { [weak self] item, _ in
            guard item.status == .failed else { return }
            Task { @MainActor in self?.fail(item) }
        }
        player.replaceCurrentItem(with: item)
        player.play()
        state = .ready
    }

    private func fail(_ item: AVPlayerItem) {
        guard player.currentItem === item else { return }
        player.replaceCurrentItem(with: nil)
        state = .unplayable
    }

    private static func codec(of asset: AVURLAsset) async -> String? {
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let format = try? await track.load(.formatDescriptions).first
        else { return nil }
        let code = format.mediaSubType.rawValue
        return names[code] ?? String(decoding: withUnsafeBytes(of: code.bigEndian, Array.init), as: UTF8.self)
    }

    private static let names: [FourCharCode: String] = [
        kCMVideoCodecType_H264: "H.264", kCMVideoCodecType_HEVC: "HEVC", kCMVideoCodecType_AV1: "AV1",
        kCMVideoCodecType_VP9: "VP9", kCMVideoCodecType_MPEG4Video: "MPEG-4", kCMVideoCodecType_JPEG: "Motion JPEG",
        kCMVideoCodecType_AppleProRes422: "ProRes 422", kCMVideoCodecType_AppleProRes422HQ: "ProRes 422 HQ",
        kCMVideoCodecType_AppleProRes422LT: "ProRes 422 LT", kCMVideoCodecType_AppleProRes422Proxy: "ProRes 422 Proxy",
        kCMVideoCodecType_AppleProRes4444: "ProRes 4444",
    ]
}
