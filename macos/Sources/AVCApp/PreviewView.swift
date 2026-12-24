import AVCCore
import AVKit
import SwiftUI

struct PreviewView: View {
    private static let previewPixels = 2400
    private static let playableExtensions: Set<String> = ["mp4", "mov", "m4v"]

    let model: LibraryModel
    let artwork: ArtworkReference
    let title: String

    var body: some View {
        ZStack(alignment: .top) {
            Rectangle().fill(.black)
            if let playableURL {
                PlayerView(url: playableURL).id(playableURL).padding(.top, 44)
            } else {
                ArtworkView(images: model.images, artwork: artwork, size: .preview, maximumPixelSize: Self.previewPixels, fills: false)
                    .padding(.top, 44)
                    .padding([.horizontal, .bottom], 16)
            }
            header
        }
        .environment(\.colorScheme, .dark)
        .transition(.opacity)
    }

    private var header: some View {
        HStack {
            Button("Close", systemImage: "xmark") { model.isPreviewing = false }
                .labelStyle(.iconOnly)
            Text(title).font(.headline).lineLimit(1)
            Spacer()
            if let originalURL {
                Button("Open Original") { NSWorkspace.shared.open(originalURL) }
            } else {
                Text("Original is unavailable").foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
    }

    private var originalURL: URL? { model.images.artwork.originalPath(for: artwork).map { URL(fileURLWithPath: $0) } }

    private var playableURL: URL? {
        guard case .video = artwork, let originalURL else { return nil }
        return Self.playableExtensions.contains(originalURL.pathExtension.lowercased()) ? originalURL : nil
    }
}

private struct PlayerView: NSViewRepresentable {
    let url: URL

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.controlsStyle = .floating
        view.player = AVPlayer(url: url)
        view.player?.play()
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) {}

    static func dismantleNSView(_ view: AVPlayerView, coordinator: ()) {
        view.player?.pause()
        view.player = nil
    }
}
