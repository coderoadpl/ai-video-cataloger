import AVCCore
import SwiftUI

struct FilterBar: View {
    @Bindable var model: LibraryModel

    var body: some View {
        HStack(spacing: 8) {
            Picker("Media", selection: $model.media) {
                Text(label("All", \.allMatches)).tag(MediaScope.all)
                Text(label("Videos", \.videoMatches)).tag(MediaScope.video)
                Text(label("Photos", \.photoMatches)).tag(MediaScope.photo)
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
                Button("Reset") { model.reset() }
                    .help("Show the whole library")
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
        model.page.map { "\(title)  \($0[keyPath: matches].formatted())" } ?? title
    }

    private func chip(_ filter: LibraryFilter) -> some View {
        let name = model.label(for: filter)
        return Button { model.remove(filter) } label: {
            HStack(spacing: 5) {
                Image(systemName: filter.symbol).foregroundStyle(.secondary)
                Text(name)
                if let count = model.filterCounts[filter] {
                    Text(count.formatted()).foregroundStyle(.secondary)
                }
                Image(systemName: "xmark").imageScale(.small).foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .help("Remove this filter")
        .accessibilityLabel("Remove filter \(name)")
    }
}

extension CollectionPage {
    var allMatches: Int { videoMatches + photoMatches }
}
