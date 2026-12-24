import AVCCore
import SwiftUI

struct FilterBar: View {
    @Bindable var model: LibraryModel
    private var text: Localization { model.text }

    var body: some View {
        HStack(spacing: 8) {
            Picker(text("Media"), selection: $model.media) {
                Text(label(text("All"), \.allMatches)).tag(MediaScope.all)
                Text(label(text("Videos"), \.videoMatches)).tag(MediaScope.video)
                Text(label(text("Photos"), \.photoMatches)).tag(MediaScope.photo)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    ForEach(model.filters, id: \.self, content: chip)
                }
            }
            .scrollIndicators(.never)
            if model.isNarrowed {
                Button(text("Reset")) { model.reset() }
                    .help(text("Show the whole library"))
            }
        }
        .controlSize(.small)
        .monospacedDigit()
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
    }

    private func label(_ title: String, _ matches: KeyPath<CollectionPage, Int>) -> String {
        model.page.map { "\(title)  \(text.number($0[keyPath: matches]))" } ?? title
    }

    private func chip(_ filter: LibraryFilter) -> some View {
        let name = model.label(for: filter)
        return Button { model.remove(filter) } label: {
            HStack(spacing: 5) {
                Image(systemName: filter.symbol).foregroundStyle(.secondary)
                Text(name)
                if let count = model.filterCounts[filter] {
                    Text(text.number(count)).foregroundStyle(.secondary)
                }
                Image(systemName: "xmark").imageScale(.small).foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .help(text("Remove this filter"))
        .accessibilityLabel(text("Remove filter \(name)"))
    }
}

extension CollectionPage {
    var allMatches: Int { videoMatches + photoMatches }
}
