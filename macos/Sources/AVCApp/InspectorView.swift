import AVCCore
import SwiftUI

struct InspectorView: View {
    let model: LibraryModel
    var resolver: ArtworkResolver?
    private var text: Localization { model.text }
    @State private var shownVariant: String?

    var body: some View {
        if model.picked.isMultiple {
            SelectionSummary(model: model)
        } else if model.selection != nil, let detail = model.detail {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) { content(detail) }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .textSelection(.enabled)
            .onChange(of: detail.id) { shownVariant = nil }
        } else {
            ContentUnavailableView(
                text("No Selection"), systemImage: "sidebar.trailing", description: Text(text("Select a file to see its analysis."))
            )
        }
    }

    @ViewBuilder private func content(_ detail: MediaDetail) -> some View {
        let variant = detail.variants.first { $0.configID == shownVariant } ?? detail.selectedVariant
        ArtworkView(images: model.images, artwork: detail.artwork, size: .preview, maximumPixelSize: 900, fills: false, revision: model.artworkRevision)
            .aspectRatio(4 / 3, contentMode: .fit)
            .clipShape(.rect(cornerRadius: 8))
        VStack(alignment: .leading, spacing: 2) {
            Text(variant?.finalName ?? detail.fileName).font(.headline)
            if variant?.finalName != nil { Text(detail.fileName).font(.caption).foregroundStyle(.secondary) }
        }
        if detail.variants.count > 1 {
            Picker(text("Analysis"), selection: Binding(get: { variant?.configID }, set: { shownVariant = $0 })) {
                ForEach(detail.variants) { Text(label(for: $0)).tag(String?.some($0.configID)) }
            }
        }
        if let error = detail.analysisError {
            Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
        }
        if let variant { analysis(variant) }
        if !detail.people.isEmpty {
            LabeledSection(text("People")) {
                chips(detail.people.map { (text.label(for: $0), .person($0.personID)) })
            }
        }
        if let folder = model.folder(containing: detail.artwork) {
            LabeledSection(text("Folder")) { chips([(folder.displayName, .folder(folder.folderId))]) }
        }
        LabeledSection(text("File")) { MetadataGrid(rows: rows(detail, variant)) }
        FileActions(model: model, detail: detail, resolver: resolver ?? model.images.artwork)
    }

    @ViewBuilder private func analysis(_ variant: MediaVariant) -> some View {
        Text(variant.description)
        if !variant.tags.isEmpty {
            LabeledSection(text("Tags")) { chips(variant.tags.map { ($0, .tag($0)) }) }
        }
        if let scene = variant.scene, !scene.isEmpty {
            LabeledSection(text("Scene")) { Text(scene) }
        }
        if let transcript = variant.transcript, !transcript.isEmpty {
            DisclosureGroup(text("Transcript")) {
                Text(transcript).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func label(for variant: MediaVariant) -> String {
        let name = text.label(for: variant)
        return variant.isSelected ? text("\(name) (selected)") : name
    }

    private func chips(_ entries: [(title: String, filter: LibraryFilter)]) -> some View {
        FlowLayout(spacing: 6) {
            ForEach(entries, id: \.filter) { entry in
                Button(entry.title) { model.add(entry.filter) }
                    .help(text("Add to the active filters"))
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
            }
        }
    }

    private func rows(_ detail: MediaDetail, _ variant: MediaVariant?) -> [(String, String)] {
        var rows: [(String, String?)] = [
            (text("Captured"), detail.capturedAt?.captureDate),
            (text("Duration"), detail.durationSeconds.map { Duration.seconds($0).formatted(.time(pattern: .minuteSecond)) }),
            (text("Size"), text.bytes(detail.size)),
            (text("Place"), detail.place?.label),
            (text("Position"), detail.coordinate.map { String(format: "%.5f, %.5f", $0.latitude, $0.longitude) }),
        ]
        if let width = detail.width, let height = detail.height { rows.append((text("Dimensions"), "\(width) × \(height)")) }
        if model.playback.url?.path == detail.artwork.originalPath { rows.append((text("Codec"), model.playback.codec)) }
        if let camera = detail.camera { rows += cameraRows(camera) }
        rows.append((text("Model"), variant?.model))
        let status = [
            detail.isMissing ? text("Missing from its folder") : nil,
            detail.isHidden ? text("Hidden") : nil,
        ].compactMap(\.self).joined(separator: " · ")
        rows.append((text("Status"), status.isEmpty ? nil : status))
        rows.append((text("Location"), detail.artwork.originalPath))
        return rows.compactMap { row in row.1.map { (row.0, $0) } }
    }

    private func cameraRows(_ camera: CameraMetadata) -> [(String, String?)] {
        let body = [camera.make, camera.model].compactMap(\.self).joined(separator: " ")
        let exposure = [
            camera.fNumber.map { "ƒ/" + $0.formatted(.number.locale(text.locale)) },
            camera.exposureTime.map { $0 > 0 && $0 < 1 ? "1/\(Int((1 / $0).rounded())) s" : "\($0.formatted(.number.locale(text.locale))) s" },
            camera.iso.map { "ISO \($0)" },
        ].compactMap(\.self).joined(separator: " · ")
        let rating = camera.rating.flatMap { (1...5).contains($0) ? String(repeating: "★", count: $0) : nil }
        return [
            (text("Camera"), body.isEmpty ? nil : body), (text("Lens"), camera.lens),
            (text("Exposure"), exposure.isEmpty ? nil : exposure), (text("Rating"), rating),
        ]
    }
}

private struct FileActions: View {
    let model: LibraryModel
    let detail: MediaDetail
    let resolver: ArtworkResolver
    private var text: Localization { model.text }
    @State private var lookup = OriginalLookup()

    private var request: OriginalLookup.Request {
        .init(artwork: detail.artwork, mounts: model.mountGeneration, catalog: model.generation)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Button(text("Reveal in Finder"), systemImage: "folder") {
                if let path = lookup.path(for: request) { model.showInFinder([URL(fileURLWithPath: path)]) }
            }
            .disabled(!lookup.looksAvailable || detail.isMissing)
            if lookup.isSlow {
                FileCheckIndicator(text: text).font(.callout)
            } else if lookup.lastFound == .volumeOffline {
                Label(text("The drive with this file is not connected"), systemImage: "externaldrive.badge.xmark")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
        .task(id: request) { await lookup.resolve(request, with: resolver) }
    }
}

struct LabeledSection<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            content
        }
    }
}

struct MetadataGrid: View {
    let rows: [(String, String)]

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 4) {
            ForEach(rows, id: \.0) { row in
                GridRow {
                    Text(row.0).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
                    Text(row.1).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .font(.callout)
    }
}

private struct FlowLayout: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, origin) in zip(subviews, arrange(subviews, width: bounds.width).origins) {
            subview.place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (origins: [CGPoint], size: CGSize) {
        var origins: [CGPoint] = []
        var (cursor, rowHeight, widest) = (CGPoint.zero, CGFloat.zero, CGFloat.zero)
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if cursor.x > 0, cursor.x + size.width > width { cursor = CGPoint(x: 0, y: cursor.y + rowHeight + spacing); rowHeight = 0 }
            origins.append(cursor)
            widest = max(widest, cursor.x + size.width)
            cursor.x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return (origins, CGSize(width: widest, height: cursor.y + rowHeight))
    }
}
