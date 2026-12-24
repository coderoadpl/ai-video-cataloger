import AVCCore
import SwiftUI

struct CollectionView: View {
    private nonisolated static let minimumCellWidth = 170.0
    private nonisolated static let spacing = 12.0

    @Bindable var model: LibraryModel
    @State private var columnCount = 1
    @FocusState private var isFocused: Bool
    @FocusState private var isSearching: Bool

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Self.spacing), count: columnCount), spacing: Self.spacing) {
                    ForEach(Array(model.items.enumerated()), id: \.element.id) { index, item in
                        MediaCell(item: item, images: model.images, isSelected: model.selection == item.id)
                            .onTapGesture(count: 2) { open(item) }
                            .simultaneousGesture(TapGesture().onEnded { select(item) })
                            .task { await model.loadMoreIfNeeded(at: index) }
                    }
                }
                .padding(Self.spacing)
            }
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
        .overlay { emptyState }
        .safeAreaInset(edge: .top, spacing: 0) { FilterBar(model: model) }
        .safeAreaInset(edge: .bottom, spacing: 0) { statusBar }
        .searchable(text: $model.searchText, prompt: "Search descriptions, transcripts, tags, places")
        .searchFocused($isSearching)
        .onSubmit(of: .search) { isFocused = true }
        .background { Button("Find", action: find).keyboardShortcut("f").hidden() }
        .toolbar { filters }
    }

    @ViewBuilder private var emptyState: some View {
        if let message = model.message {
            ContentUnavailableView("Nothing to Show", systemImage: "exclamationmark.magnifyingglass", description: Text(message))
        } else if let page = model.page, page.total == 0 {
            if let text = model.query.text {
                ContentUnavailableView.search(text: text)
            } else {
                ContentUnavailableView("No Media", systemImage: "photo.on.rectangle.angled")
            }
        }
    }

    private var statusBar: some View {
        HStack {
            if let page = model.page {
                Text("\(page.total) items")
                Text("\(page.videoMatches) videos · \(page.photoMatches) photos").foregroundStyle(.secondary)
            }
            Spacer()
            Text("Read-only").foregroundStyle(.secondary)
        }
        .font(.caption)
        .monospacedDigit()
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(.bar)
    }

    @ToolbarContentBuilder private var filters: some ToolbarContent {
        ToolbarItem {
            Menu("Sort and Filter", systemImage: "line.3.horizontal.decrease") {
                Picker("Sort", selection: $model.sort) {
                    Text("Automatic").tag(CollectionSort?.none)
                    Text("Best Match").tag(CollectionSort?.some(.relevance))
                    Text("Newest First").tag(CollectionSort?.some(.capturedDescending))
                    Text("Oldest First").tag(CollectionSort?.some(.capturedAscending))
                    Text("Name").tag(CollectionSort?.some(.nameAscending))
                }
                .pickerStyle(.inline)
                if let ratings = model.facets?.ratings, !ratings.isEmpty {
                    Picker("Rating", selection: Binding(get: { model.minimumRating }, set: model.setMinimumRating)) {
                        Text("Any").tag(Int?.none)
                        ForEach(ratings, id: \.self) { rating in
                            Text("\(model.label(for: .rating(rating.minimum))) (\(rating.count))").tag(Int?.some(rating.minimum))
                        }
                    }
                }
                Toggle("Match Word Beginnings", isOn: $model.isBroadSearch)
                Toggle("Hide Unavailable Files", isOn: $model.hidesUnavailable)
            }
        }
    }

    private func select(_ item: CollectionItem) {
        model.selection = item.id
        isFocused = true
    }

    private func open(_ item: CollectionItem) {
        select(item)
        model.isPreviewing = true
    }

    private func move(_ press: KeyPress) -> KeyPress.Result {
        switch press.key {
        case .leftArrow: model.moveSelection(by: -1)
        case .rightArrow: model.moveSelection(by: 1)
        case .upArrow: model.moveSelection(by: -columnCount)
        case .downArrow: model.moveSelection(by: columnCount)
        case .home: model.moveSelection(by: -model.items.count)
        default: model.moveSelection(by: model.items.count)
        }
        return .handled
    }

    private func find() {
        model.isPreviewing = false
        isSearching = true
    }
}
