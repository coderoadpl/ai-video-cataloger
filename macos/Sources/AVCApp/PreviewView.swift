import AVCCore
import AVKit
import SwiftUI

struct PreviewView: View {
    private struct Source: Hashable {
        let artwork: ArtworkReference
        let mounts: Int
    }

    private static let proxyPixels = 1600
    static let originalPixels = 3200
    private static let scrollPause = Duration.milliseconds(150)
    private static let headerHeight = 44.0

    let model: LibraryModel
    let artwork: ArtworkReference
    let title: String
    private var text: Localization { model.text }
    @State private var showsOriginal = false

    private var source: Source { Source(artwork: artwork, mounts: model.mountGeneration) }
    private var original: OriginalAvailability { model.images.artwork.original(of: artwork) }

    var body: some View {
        let original = original
        VStack(spacing: 0) {
            header(original)
            stage.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(.black)
        .environment(\.colorScheme, .dark)
        .transition(.opacity)
        .task(id: source) { await load() }
        .onDisappear { model.playback.release() }
    }

    private func load() async {
        showsOriginal = false
        model.playback.release()
        guard case .available(let path) = original else { return }
        try? await Task.sleep(for: Self.scrollPause)
        guard !Task.isCancelled else { return }
        switch artwork {
        case .photo: showsOriginal = true
        case .video: await model.playback.play(URL(fileURLWithPath: path))
        }
    }

    @ViewBuilder private var stage: some View {
        if model.playback.state == .ready {
            PlayerView(player: model.playback.player)
        } else {
            ArtworkView(
                images: model.images, artwork: artwork, size: showsOriginal ? .original : .preview,
                maximumPixelSize: showsOriginal ? Self.originalPixels : Self.proxyPixels, fills: false
            )
            .padding([.horizontal, .bottom], 16)
            .overlay { if model.playback.state == .loading { ProgressView() } }
        }
    }

    private func header(_ original: OriginalAvailability) -> some View {
        HStack {
            Button(text("Close"), systemImage: "xmark") { model.isPreviewing = false }
                .labelStyle(.iconOnly)
                .keyboardShortcut(.cancelAction)
            Text(title).font(.headline).lineLimit(1)
            Spacer()
            if let notice = notice(original) {
                Label(notice, systemImage: "info.circle").foregroundStyle(.secondary).lineLimit(1)
            }
            if case .available(let path) = original {
                Button(text("Open Original")) { NSWorkspace.shared.open(URL(fileURLWithPath: path)) }
            }
        }
        .padding(.horizontal, 12)
        .frame(height: Self.headerHeight)
    }

    private func notice(_ original: OriginalAvailability) -> String? {
        switch original {
        case .volumeOffline: text("The drive with this file is not connected")
        case .missing: text("The file is not in its folder")
        case .available: model.playback.state == .unplayable ? text("This video cannot be played") : nil
        }
    }
}

private struct PlayerView: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.controlsStyle = .floating
        view.player = player
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) {}

    static func dismantleNSView(_ view: AVPlayerView, coordinator: ()) {
        view.player = nil
    }
}
