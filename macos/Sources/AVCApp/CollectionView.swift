import AVCCore
import SwiftUI

struct CollectionView: View {
    private nonisolated static let minimumCellWidth = 170.0
    private nonisolated static let spacing = 12.0

    @Bindable var model: LibraryModel
    @Binding var scrollAnchor: MediaID?
    private var text: Localization { model.text }
    @State private var columnCount = 1
    @State private var isPlainClick = true
    @FocusState private var isFocused: Bool
    @FocusState private var isSearching: Bool

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Self.spacing), count: columnCount), spacing: Self.spacing) {
                    ForEach(Array(model.items.enumerated()), id: \.element.id) { index, item in
                        MediaCell(
                            item: item, images: model.images, isSelected: model.picked.ids.contains(item.id), revision: model.artworkRevision
                        )
                            .onTapGesture(count: 2) { open(item) }
                            .simultaneousGesture(click(on: item))
                            .allowsWindowActivationEvents(true)
                            .task { await model.loadMoreIfNeeded(at: index) }
                    }
                }
                .scrollTargetLayout()
                .padding(Self.spacing)
            }
            .scrollPosition(id: $scrollAnchor)
            .onChange(of: model.selection) { _, selection in
                if let selection { proxy.scrollTo(selection) }
            }
        }
        .onGeometryChange(for: Int.self) { geometry in
            max(1, Int((geometry.size.width - Self.spacing) / (Self.minimumCellWidth + Self.spacing)))
        } action: { columnCount = $0 }
        .focusable()
        .focusEffectDisabled()
        .focused($isFocused)
        .onAppear { isFocused = true }
        .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow, .home, .end], action: move)
        .onKeyPress(keys: [.space], phases: .down) { _ in model.pressSpace() ? .handled : .ignored }
        .onKeyPress(keys: [.return], phases: .down) { _ in model.pressReturn() ? .handled : .ignored }
        .onKeyPress(keys: [.escape], phases: .down) { _ in model.pressEscape() ? .handled : .ignored }
        .onCommand(#selector(NSResponder.selectAll(_:))) { Task { await model.selectAll() } }
        .overlay { emptyState }
        .safeAreaInset(edge: .top, spacing: 0) { FilterBar(model: model) }
        .safeAreaInset(edge: .bottom, spacing: 0) { statusBar }
        .searchable(text: $model.searchText, prompt: text("Search descriptions, transcripts, tags, places"))
        .searchFocused($isSearching)
        .onSubmit(of: .search) { isFocused = true }
        .background { Button(text("Find"), action: find).keyboardShortcut("f").hidden() }
        .toolbar { filters }
    }

    @ViewBuilder private var emptyState: some View {
        if let message = model.message {
            ContentUnavailableView(text("Nothing to Show"), systemImage: "exclamationmark.magnifyingglass", description: Text(message))
        } else if let page = model.page, page.total == 0 {
            if let search = model.query.text {
                ContentUnavailableView(
                    text("No results for “\(search)”"), systemImage: "magnifyingglass",
                    description: Text(text("Check the spelling or try another search."))
                )
            } else if model.showsHidden {
                ContentUnavailableView(
                    model.hiddenCount == 0 ? text("Nothing is hidden") : text("No hidden files match this view"),
                    systemImage: LibraryFilter.hidden.symbol
                )
            } else {
                ContentUnavailableView(text("No Media"), systemImage: "photo.on.rectangle.angled")
            }
        }
    }

    private var statusBar: some View {
        HStack {
            if let page = model.page {
                Text(text("\(page.total) items"))
                Text(text("\(page.videoMatches) videos") + " · " + text("\(page.photoMatches) photos")).foregroundStyle(.secondary)
            }
            if model.picked.isMultiple { Text(text("\(model.picked.ids.count) files selected")) }
            Spacer()
            Text(text("Read-only")).foregroundStyle(.secondary)
        }
        .font(.caption)
        .monospacedDigit()
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(.bar)
    }

    @ToolbarContentBuilder private var filters: some ToolbarContent {
        ToolbarItem {
            Menu(text("Sort and Filter"), systemImage: "line.3.horizontal.decrease") {
                Picker(text("Sort"), selection: $model.sort) {
                    Text(text("Automatic")).tag(CollectionSort?.none)
                    Text(text("Best Match")).tag(CollectionSort?.some(.relevance))
                    Text(text("Newest First")).tag(CollectionSort?.some(.capturedDescending))
                    Text(text("Oldest First")).tag(CollectionSort?.some(.capturedAscending))
                    Text(text("Name")).tag(CollectionSort?.some(.nameAscending))
                }
                .pickerStyle(.inline)
                if let ratings = model.facets?.ratings, !ratings.isEmpty {
                    Picker(text("Rating"), selection: Binding(get: { model.minimumRating }, set: model.setMinimumRating)) {
                        Text(text("Any")).tag(Int?.none)
                        ForEach(ratings, id: \.self) { rating in
                            Text(counted(model.label(for: .rating(rating.minimum)), rating.count)).tag(Int?.some(rating.minimum))
                        }
                    }
                }
                Toggle(text("Match Word Beginnings"), isOn: $model.isBroadSearch)
                Toggle(text("Hide Unavailable Files"), isOn: $model.hidesUnavailable)
                Toggle(counted(text("Hidden Files"), model.hiddenCount), isOn: $model.showsHidden)
            }
        }
    }

    private func counted(_ title: String, _ count: Int?) -> String {
        count.map { "\(title) (\(text.number($0)))" } ?? title
    }

    private func click(on item: CollectionItem) -> some Gesture {
        func click(_ modifiers: EventModifiers, _ select: @escaping (MediaID) -> Void) -> some Gesture {
            TapGesture().modifiers(modifiers).onEnded {
                isPlainClick = modifiers.isEmpty
                select(item.id)
                isFocused = true
            }
        }
        return click(.shift, model.extendSelection)
            .exclusively(before: click(.command, model.toggleSelection))
            .exclusively(before: click([]) { model.selection = $0 })
    }

    private func open(_ item: CollectionItem) {
        guard isPlainClick else { return }
        model.selection = item.id
        model.isPreviewing = true
    }

    private func move(_ press: KeyPress) -> KeyPress.Result {
        let offset = switch press.key {
        case .leftArrow: -1
        case .rightArrow: 1
        case .upArrow: -columnCount
        case .downArrow: columnCount
        case .home: -model.items.count
        default: model.items.count
        }
        model.moveSelection(by: offset, extending: press.modifiers.contains(.shift) && !model.isPreviewing)
        return .handled
    }

    private func find() {
        model.isPreviewing = false
        isSearching = true
    }
}
