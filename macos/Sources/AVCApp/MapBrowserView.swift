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
    var loadSnapshot: ((MapViewport) async throws -> MapSnapshot)?
    private var text: Localization { model.text }
    @State private var viewport = MapViewport(width: 1, height: 1)
    @State private var snapshot: MapSnapshot?
    @State private var snapshotViewport = MapViewport(width: 1, height: 1)
    @State private var dragged = CGSize.zero
    @State private var magnification = 1.0
    @State private var hasFitted = false
    @State private var opened: MapCluster?
    @State private var focusedPlace: WorldPoint?
    @State private var failure: String?
    @FocusState private var isFocused: Bool

    var body: some View {
        Canvas { context, size in draw(in: context, size: size) }
            .accessibilityLabel(text("Map"))
            .accessibilityChildren { points }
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
            .onChange(of: viewport.center) { opened = nil }
            .onChange(of: viewport.scale) { (opened, focusedPlace) = (nil, nil) }
            .popover(item: $opened, attachmentAnchor: .rect(.rect(anchor))) { cluster in
                ClusterListView(model: model, library: library, cluster: cluster) { opened = nil }
            }
            .task(id: ClusterKey(viewport: viewport, generation: model.generation)) {
                try? await Task.sleep(for: Self.gesturePause)
                guard !Task.isCancelled, viewport.width > 1 else { return }
                await load()
                model.updateNotices(from: library)
            }
            .focusable()
            .focusEffectDisabled()
            .focused($isFocused)
            .onAppear { isFocused = true }
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow], action: move)
            .onKeyPress(keys: [.space], phases: .down) { confirm($0, model.pressSpace) }
            .onKeyPress(keys: [.return], phases: .down) { confirm($0, model.pressReturn) }
            .onKeyPress(characters: CharacterSet(charactersIn: "+=-0"), action: changeZoom)
            .overlay(alignment: .bottomLeading) { if failure == nil { caption } }
            .overlay(alignment: .bottomTrailing) { if failure == nil { controls } }
            .overlay { if let failure { unavailable(failure) } }
    }

    private var focusedPoint: MapCluster.ID? {
        guard let focusedPlace else { return nil }
        let place = viewport.screenPoint(focusedPlace)
        guard (0...viewport.width).contains(place.x), (0...viewport.height).contains(place.y) else { return nil }
        return Self.focusedCluster(near: focusedPlace, in: snapshotViewport, clusters: viewport.visible(snapshot?.clusters ?? []))?.id
    }

    static func focusedCluster(near place: WorldPoint?, in viewport: MapViewport, clusters: [MapCluster]) -> MapCluster? {
        guard let place else { return nil }
        let cell = viewport.cell(containing: place)
        return clusters.first { $0.id == cell } ?? clusters.min {
            hypot($0.center.x - place.x, $0.center.y - place.y) < hypot($1.center.x - place.x, $1.center.y - place.y)
        }
    }

    private func load() async {
        do {
            let (load, requested) = (loadSnapshot ?? library.mapSnapshot, viewport)
            let loaded = try await load(requested)
            guard !Task.isCancelled else { return }
            (snapshot, snapshotViewport, failure) = (loaded, requested, nil)
        } catch {
            guard !Task.isCancelled, !(error is CancellationError) else { return }
            (snapshot, failure) = (nil, text.description(of: error))
        }
    }

    private func unavailable(_ reason: String) -> some View {
        ContentUnavailableView {
            Label(text("Map Unavailable"), systemImage: "exclamationmark.triangle")
        } description: {
            Text(reason)
        } actions: {
            Button(text("Try Again")) {
                failure = nil
                Task { await model.reload() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .underPageBackgroundColor))
    }

    private var points: some View {
        ZStack {
            ForEach(viewport.visible(snapshot?.clusters ?? [])) { cluster in
                let (center, radius) = (viewport.screenPoint(cluster.center), Self.radius(cluster.count))
                Button(label(for: cluster)) { activate(cluster) }
                    .frame(width: radius * 2, height: radius * 2)
                    .accessibilityValue(position(of: cluster))
                    .accessibilityAddTraits(isSelected(cluster) ? .isSelected : [])
                    .position(x: center.x, y: center.y)
            }
        }
    }

    private func label(for cluster: MapCluster) -> String {
        guard cluster.count == 1 else { return text("\(cluster.count) files") }
        return cluster.sample.media == .video ? text("Video") : text("Photo")
    }

    private func position(of cluster: MapCluster) -> String {
        let coordinate = WebMercator.unproject(cluster.center)
        return String(format: "%.3f, %.3f", coordinate.latitude, coordinate.longitude)
    }

    private func isSelected(_ cluster: MapCluster) -> Bool {
        cluster.count == 1 && cluster.sample == model.selection
    }

    private func isShortcut(_ press: KeyPress) -> Bool {
        !press.modifiers.isDisjoint(with: [.command, .control, .option])
    }

    private func move(_ press: KeyPress) -> KeyPress.Result {
        guard !isShortcut(press), failure == nil, !model.isPreviewing else { return .ignored }
        let step: MapStep = switch press.key {
        case .leftArrow: .previous
        case .rightArrow: .next
        case .upArrow: .up
        default: .down
        }
        focusedPlace = viewport.step(step, from: focusedPoint, in: snapshot?.clusters ?? [])?.center
        return .handled
    }

    private func confirm(_ press: KeyPress, _ pressInPreview: () -> Bool) -> KeyPress.Result {
        guard !isShortcut(press) else { return .ignored }
        let focused = focusedPoint
        let point = viewport.visible(snapshot?.clusters ?? []).first { $0.id == focused }
        if model.isPreviewing || point.map(isSelected) ?? false { return pressInPreview() ? .handled : .ignored }
        guard let point else { return .ignored }
        activate(point)
        return .handled
    }

    private func changeZoom(_ press: KeyPress) -> KeyPress.Result {
        guard !isShortcut(press), failure == nil, !model.isPreviewing else { return .ignored }
        switch press.characters {
        case "-": zoom(by: 0.5, at: middle)
        case "0": fit()
        default: zoom(by: 2, at: middle)
        }
        return .handled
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
        isFocused = true
        let hit = snapshot?.clusters.last { cluster in
            let center = viewport.screenPoint(cluster.center)
            return hypot(center.x - location.x, center.y - location.y) <= Self.radius(cluster.count)
        }
        if let hit { activate(hit) }
    }

    private func activate(_ cluster: MapCluster) {
        focusedPlace = cluster.center
        if cluster.count == 1 {
            model.selection = cluster.sample
        } else if viewport.canSplit(cluster) {
            viewport.fit(cluster.bounds, maximumScale: min(viewport.scale * 8, MapViewport.scaleRange.upperBound))
        } else {
            opened = cluster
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
        let focused = isFocused ? focusedPoint : nil
        for cluster in snapshot?.clusters ?? [] {
            let center = viewport.screenPoint(cluster.center)
            let radius = Self.radius(cluster.count)
            let circle = Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            context.fill(circle, with: .color(isSelected(cluster) ? .orange : .accentColor))
            context.stroke(circle, with: .color(.white.opacity(0.9)), lineWidth: 1.5)
            if cluster.id == focused {
                let ring = Path(ellipseIn: circle.boundingRect.insetBy(dx: -4, dy: -4))
                context.stroke(ring, with: .color(.accentColor), lineWidth: 3)
            }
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
