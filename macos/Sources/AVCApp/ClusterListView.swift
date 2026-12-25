import AVCCore
import SwiftUI

struct ClusterListView: View {
    private static let rowHeight = 52.0
    private static let visibleRows = 8

    @Bindable var model: LibraryModel
    let library: CatalogLibrary
    let cluster: MapCluster
    let close: () -> Void
    @State private var files: [MapFile] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(model.text("\(cluster.count) files at this place")).font(.headline).padding(12)
            Divider()
            List(files, selection: $model.selection) { file in
                row(file)
            }
            .listStyle(.inset)
            .contextMenu(forSelectionType: MediaID.self) { _ in } primaryAction: { ids in
                guard let id = ids.first else { return }
                model.selection = id
                close()
                model.isPreviewing = true
            }
        }
        .frame(width: 340, height: 60 + Self.rowHeight * Double(min(cluster.count, Self.visibleRows)))
        .task(id: model.generation) {
            do {
                files = try await library.mapFiles(in: cluster.bounds)
            } catch {
                model.report(error)
            }
            model.updateNotices(from: library)
        }
    }

    private func row(_ file: MapFile) -> some View {
        HStack(spacing: 10) {
            ArtworkView(
                images: model.images, artwork: file.artwork, size: .grid, maximumPixelSize: MediaCell.thumbnailPixels, fills: true,
                revision: model.artworkRevision
            )
            .frame(width: 56, height: 42)
            .clipShape(.rect(cornerRadius: 5))
            VStack(alignment: .leading, spacing: 2) {
                Text(file.displayName).lineLimit(1).truncationMode(.middle)
                Text(file.capturedAt?.captureDate ?? model.text("No date")).font(.caption).foregroundStyle(.secondary).monospacedDigit()
            }
        }
        .opacity(file.isMissing ? 0.55 : 1)
        .frame(height: Self.rowHeight - 8)
        .accessibilityElement(children: .combine)
    }
}
