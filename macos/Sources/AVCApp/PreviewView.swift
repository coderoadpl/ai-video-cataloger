import AVCCore
import AVKit
import SwiftUI

struct PreviewView: View {
    private static let proxyPixels = 1600
    static let originalPixels = 3200
    private static let scrollPause = Duration.milliseconds(150)
    private static let headerHeight = 44.0

    let model: LibraryModel
    let artwork: ArtworkReference
    let title: String
    var resolver: ArtworkResolver?
    private var text: Localization { model.text }
    @State private var showsOriginal = false
    @State private var lookup = OriginalLookup()

    private var request: OriginalLookup.Request { .init(artwork: artwork, mounts: model.mountGeneration) }

    var body: some View {
        VStack(spacing: 0) {
            header
            stage.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(.black)
        .environment(\.colorScheme, .dark)
        .transition(.opacity)
        .task(id: request) { await load() }
        .onDisappear { model.playback.release() }
    }

    private func load() async {
        showsOriginal = false
        model.playback.release()
        let request = request
        await lookup.resolve(request, with: resolver ?? model.images.artwork)
        guard !Task.isCancelled, let path = lookup.path(for: request) else { return }
        try? await Task.sleep(for: Self.scrollPause)
        guard !Task.isCancelled else { return }
        switch artwork {
        case .photo: showsOriginal = true
        case .video: await model.playback.play(.original(atPath: path))
        }
    }

    @ViewBuilder private var stage: some View {
        if model.playback.state == .ready {
            PlayerView(player: model.playback.player)
        } else {
            ArtworkView(
                images: model.images, artwork: artwork, size: showsOriginal ? .original : .preview,
                maximumPixelSize: showsOriginal ? Self.originalPixels : Self.proxyPixels, fills: false,
                revision: model.artworkRevision
            )
            .padding([.horizontal, .bottom], 16)
            .overlay { if model.playback.state == .loading { ProgressView() } }
        }
    }

    private var header: some View {
        HStack {
            Button(text("Close"), systemImage: "xmark") { model.isPreviewing = false }
                .labelStyle(.iconOnly)
                .keyboardShortcut(.cancelAction)
            Text(title).font(.headline).lineLimit(1)
            Spacer()
            if lookup.isSlow {
                FileCheckIndicator(text: text)
            } else if let notice {
                Label(notice, systemImage: "info.circle").foregroundStyle(.secondary).lineLimit(1)
            }
            if lookup.looksAvailable {
                Button(text("Open Original")) {
                    guard let path = lookup.path(for: request) else { return }
                    NSWorkspace.shared.open(.original(atPath: path), configuration: .init(), completionHandler: nil)
                }
            }
        }
        .padding(.horizontal, 12)
        .frame(height: Self.headerHeight)
    }

    private var notice: String? {
        switch lookup.lastFound {
        case .volumeOffline: text("The drive with this file is not connected")
        case .missing: text("The file is not in its folder")
        case .available, nil: model.playback.state == .unplayable ? text("This video cannot be played") : nil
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
