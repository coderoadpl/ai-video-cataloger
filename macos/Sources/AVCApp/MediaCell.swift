import AVCCore
import SwiftUI

struct MediaCell: View {
    static let thumbnailPixels = 480

    let item: CollectionItem
    let images: ImagePipeline
    let isSelected: Bool
    let revision: ArtworkRevision

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ArtworkView(
                images: images, artwork: item.artwork, size: .grid, maximumPixelSize: Self.thumbnailPixels, fills: true, revision: revision
            )
            .aspectRatio(4 / 3, contentMode: .fit)
            .clipShape(.rect(cornerRadius: 8))
            .overlay(alignment: .topTrailing) { badges }
            .overlay {
                RoundedRectangle(cornerRadius: 8).strokeBorder(isSelected ? Color.accentColor : .clear, lineWidth: 3)
            }
            Text(item.displayName).font(.callout).lineLimit(1).truncationMode(.middle)
            Text(item.snippet).font(.caption).foregroundStyle(.secondary).lineLimit(2, reservesSpace: true)
        }
        .opacity(item.isMissing ? 0.55 : 1)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.displayName)
        .accessibilityValue(item.snippet)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }

    private var badges: some View {
        HStack(spacing: 4) {
            if item.isMissing { Image(systemName: "questionmark.folder") }
            if item.variantCount > 1 { Label(item.variantCount.formatted(), systemImage: "square.stack") }
            if item.media == .video { Image(systemName: "video.fill") }
        }
        .font(.caption2)
        .padding(5)
        .background(.ultraThinMaterial, in: .capsule)
        .padding(6)
        .opacity(item.isMissing || item.variantCount > 1 || item.media == .video ? 1 : 0)
    }
}

struct ArtworkView: View {
    private struct Key: Hashable {
        let artwork: ArtworkReference
        let size: ArtworkSize
    }

    private struct Trigger: Hashable {
        let key: Key
        let revision: ArtworkRevision
        let isWindowActive: Bool
    }

    let images: ImagePipeline
    let artwork: ArtworkReference
    let size: ArtworkSize
    let maximumPixelSize: Int
    let fills: Bool
    let revision: ArtworkRevision
    var missingImagePause = Duration.seconds(3)
    @Environment(\.appearsActive) private var isWindowActive
    @State private var loaded: (key: Key, image: CGImage?)?

    private var key: Key { Key(artwork: artwork, size: size) }

    private var isMissing: Bool {
        if let loaded, loaded.key == key { loaded.image == nil } else { false }
    }

    private var image: CGImage? {
        if let loaded, loaded.key == key { return loaded.image }
        if let cached = images.cachedImage(for: artwork, size: size, maximumPixelSize: maximumPixelSize) { return cached }
        if let loaded, loaded.key.artwork == artwork { return loaded.image }
        return images.cachedImage(for: artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels)
    }

    var body: some View {
        Rectangle()
            .fill(.quaternary)
            .opacity(fills || image == nil ? 1 : 0)
            .overlay {
                if let image {
                    Image(decorative: image, scale: 1).resizable().aspectRatio(contentMode: fills ? .fill : .fit)
                } else {
                    Image(systemName: isVideo ? "video" : "photo").font(.title2).foregroundStyle(.tertiary)
                }
            }
            .clipped()
            .background {
                if isMissing { RepeatWhileWindowIsVisible(pause: missingImagePause, action: load).id(key) }
            }
            .task(id: Trigger(key: key, revision: revision, isWindowActive: isWindowActive)) { await load() }
    }

    private func load() async {
        let requested = key
        let image = await images.image(for: artwork, size: size, maximumPixelSize: maximumPixelSize)
        guard !Task.isCancelled else { return }
        if loaded?.key != requested || loaded?.image !== image { loaded = (requested, image) }
    }

    private var isVideo: Bool {
        if case .video = artwork { true } else { false }
    }
}
