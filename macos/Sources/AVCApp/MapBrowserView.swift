import AVCCore
import SwiftUI

struct MapBrowserView: View {
    private struct ClusterKey: Hashable {
        let viewport: MapViewport
        let generation: Int
    }

    private static let gesturePause = Duration.milliseconds(25)
    private static let maximumRadius = 26.0

    let model: LibraryModel
    let library: CatalogLibrary
    private var text: Localization { model.text }
    @State private var viewport = MapViewport(width: 1, height: 1)
    @State private var snapshot: MapSnapshot?
    @State private var dragged = CGSize.zero
    @State private var magnification = 1.0
    @State private var hasFitted = false
    @State private var opened: MapCluster?

    var body: some View {
        Canvas { context, size in draw(in: context, size: size) }
            .background(Color(nsColor: .underPageBackgroundColor))
            .overlay { ScrollWheelReader { zoom(by: exp($0 * 0.01), at: $1) } }
            .contentShape(.rect)
            .gesture(drag)
            .simultaneousGesture(magnify)
            .simultaneousGesture(SpatialTapGesture().onEnded { tap(at: $0.location) })
            .allowsWindowActivationEvents(true)
            .onGeometryChange(for: CGSize.self, of: \.size) { size in
                (viewport.width, viewport.height) = (max(1, size.width), max(1, size.height))
                fitOnce()
            }
            .onChange(of: model.mapTotals) { fitOnce() }
            .onChange(of: viewport) { opened = nil }
            .popover(item: $opened, attachmentAnchor: .rect(.rect(anchor))) { cluster in
                ClusterListView(model: model, library: library, cluster: cluster) { opened = nil }
            }
            .task(id: ClusterKey(viewport: viewport, generation: model.generation)) {
                try? await Task.sleep(for: Self.gesturePause)
                guard !Task.isCancelled, viewport.width > 1 else { return }
                if let loaded = try? await library.mapSnapshot(in: viewport), !Task.isCancelled { snapshot = loaded }
                model.updateNotices(from: library)
            }
            .overlay(alignment: .bottomLeading) { caption }
            .overlay(alignment: .bottomTrailing) { controls }
    }

    private var caption: some View {
        Text(snapshot.map { text("\($0.pointsInView) files in view") } ?? text("Loading…"))
            .font(.caption)
            .monospacedDigit()
            .padding(8)
            .background(.regularMaterial, in: .capsule)
            .padding(12)
    }

    private var controls: some View {
        ControlGroup {
            Button(text("Zoom In"), systemImage: "plus") { zoom(by: 2, at: middle) }
            Button(text("Zoom Out"), systemImage: "minus") { zoom(by: 0.5, at: middle) }
            Button(text("Show All"), systemImage: "arrow.up.left.and.arrow.down.right") { fit() }
        }
        .fixedSize()
        .padding(12)
    }

    private var middle: CGPoint { CGPoint(x: viewport.width / 2, y: viewport.height / 2) }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 3)
            .onChanged { value in
                viewport.pan(x: value.translation.width - dragged.width, y: value.translation.height - dragged.height)
                dragged = value.translation
            }
            .onEnded { _ in dragged = .zero }
    }

    private var magnify: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                zoom(by: value.magnification / magnification, at: value.startLocation)
                magnification = value.magnification
            }
            .onEnded { _ in magnification = 1 }
    }

    private func zoom(by factor: Double, at point: CGPoint) {
        viewport.zoom(by: factor, x: point.x, y: point.y)
    }

    private func fitOnce() {
        guard !hasFitted, viewport.width > 1, model.mapTotals != nil else { return }
        hasFitted = true
        fit()
    }

    private func fit() {
        if let bounds = model.mapTotals?.bounds { viewport.fit(bounds) }
    }

    private func tap(at location: CGPoint) {
        let hit = snapshot?.clusters.last { cluster in
            let center = viewport.screenPoint(cluster.center)
            return hypot(center.x - location.x, center.y - location.y) <= Self.radius(cluster.count)
        }
        guard let hit else { return }
        if hit.count == 1 {
            model.selection = hit.sample
        } else if viewport.canSplit(hit) {
            viewport.fit(hit.bounds, maximumScale: min(viewport.scale * 8, MapViewport.scaleRange.upperBound))
        } else {
            opened = hit
        }
    }

    private var anchor: CGRect {
        guard let opened else { return .zero }
        let (center, radius) = (viewport.screenPoint(opened.center), Self.radius(opened.count))
        return CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
    }

    private static func radius(_ count: Int) -> Double {
        min(maximumRadius, 7 + 4 * log10(Double(count) + 1) * 1.6)
    }

    private func draw(in context: GraphicsContext, size: CGSize) {
        let origin = viewport.screenPoint(WorldPoint(x: 0, y: 0))
        let transform = CGAffineTransform(translationX: origin.x, y: origin.y).scaledBy(x: viewport.worldSize, y: viewport.worldSize)
        let land = Basemap.land.applying(transform)
        var world = context
        world.clip(to: Path(CGRect(x: origin.x, y: origin.y, width: viewport.worldSize, height: viewport.worldSize)))
        world.fill(land, with: .color(Color(nsColor: .controlBackgroundColor)))
        world.stroke(land, with: .color(.secondary.opacity(0.5)), lineWidth: 0.5)
        for cluster in snapshot?.clusters ?? [] {
            let center = viewport.screenPoint(cluster.center)
            let radius = Self.radius(cluster.count)
            let circle = Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            let isSelected = cluster.count == 1 && cluster.sample == model.selection
            context.fill(circle, with: .color(isSelected ? .orange : .accentColor))
            context.stroke(circle, with: .color(.white.opacity(0.9)), lineWidth: 1.5)
            if cluster.count > 1 {
                let label = Text(cluster.count.formatted(.number.notation(.compactName).locale(text.locale))).font(.caption2.bold()).foregroundStyle(.white)
                context.draw(label, at: CGPoint(x: center.x, y: center.y))
            }
        }
    }
}

@MainActor
private enum Basemap {
    private struct Land: Decodable {
        let polygons: [[[Double]]]
    }

    static let land: Path = {
        guard let url = Bundle.module.url(forResource: "land-110m", withExtension: "json"),
              let land = try? JSONDecoder().decode(Land.self, from: Data(contentsOf: url))
        else { return Path() }
        var path = Path()
        for polygon in land.polygons {
            let ring = unwrapped(polygon)
            let turns = ring.map { ($0.longitude / 360).rounded() }
            for turn in Set(turns) { path.addPath(outline(ring, shiftedBy: -360 * turn)) }
        }
        return path
    }()

    // Rings crossing the 180° meridian jump from one map edge to the other; following them past
    // the edge and repeating the shape one world away keeps both halves closed. Antarctica circles
    // the pole instead of coming back, so it stays as stored.
    private static func unwrapped(_ polygon: [[Double]]) -> [Coordinate] {
        var ring: [Coordinate] = []
        for position in polygon {
            var longitude = position[0]
            if let previous = ring.last { longitude += 360 * ((previous.longitude - longitude) / 360).rounded() }
            ring.append(Coordinate(latitude: position[1], longitude: longitude))
        }
        if let first = ring.first, let last = ring.last, abs(first.longitude - last.longitude) > 180 {
            return polygon.map { Coordinate(latitude: $0[1], longitude: $0[0]) }
        }
        return ring
    }

    private static func outline(_ ring: [Coordinate], shiftedBy offset: Double) -> Path {
        var outline = Path()
        outline.addLines(ring.map { position in
            let point = WebMercator.project(Coordinate(latitude: position.latitude, longitude: position.longitude + offset))
            return CGPoint(x: point.x, y: point.y)
        })
        outline.closeSubpath()
        return outline
    }
}

private struct ScrollWheelReader: NSViewRepresentable {
    let onScroll: (Double, CGPoint) -> Void

    func makeNSView(context: Context) -> ScrollWheelView { ScrollWheelView() }
    func updateNSView(_ view: ScrollWheelView, context: Context) { view.onScroll = onScroll }

    final class ScrollWheelView: NSView {
        var onScroll: ((Double, CGPoint) -> Void)?
        override var isFlipped: Bool { true }

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func scrollWheel(with event: NSEvent) {
            onScroll?(event.scrollingDeltaY, convert(event.locationInWindow, from: nil))
        }
    }
}
