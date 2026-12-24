import AVCCore
import SwiftUI

struct SidebarView: View {
    private static let tagLimit = 40

    @Bindable var model: LibraryModel
    private var text: Localization { model.text }

    var body: some View {
        List(selection: $model.sidebarSelection) {
            Section(text("Library")) {
                row(.section(.collection), text("All Media"), "photo.on.rectangle.angled", count: nil)
                row(.section(.people), text("People"), "person.2", count: model.people.count)
                row(.section(.map), text("Map"), "map", count: model.mapTotals.map { $0.locatedFiles + $0.locatedPhotos })
                row(.filter(.hidden), text("Hidden Files"), LibraryFilter.hidden.symbol, count: model.hiddenCount)
            }
            if let facets = model.facets {
                Section(text("Folders")) {
                    OutlineGroup(model.folders, children: \.children) { folder in
                        folderRow(folder)
                    }
                }
                section(text("Years"), facets.years) { row(.filter(.year($0.year)), $0.year, "calendar", count: $0.count) }
                section(text("Places"), facets.places) { row(.filter(.place($0.name)), $0.name, "mappin.and.ellipse", count: $0.count) }
                section(text("Tags"), Array(facets.tags.prefix(Self.tagLimit))) { row(.filter(.tag($0.name)), $0.name, "tag", count: $0.count) }
            }
        }
        .listStyle(.sidebar)
    }

    private func section<Facet: Hashable>(
        _ title: String, _ facets: [Facet], @ViewBuilder content: @escaping (Facet) -> some View
    ) -> some View {
        Section(title) { ForEach(facets, id: \.self) { content($0) } }
    }

    private func row(_ item: SidebarItem, _ title: String, _ symbol: String, count: Int?) -> some View {
        Label(title, systemImage: symbol)
            .badge(count ?? 0)
            .tag(item)
    }

    @ViewBuilder private func folderRow(_ folder: FolderNode) -> some View {
        let label = Label(folder.name, systemImage: "folder").badge(folder.totalCount).help(folder.path)
        if let facet = folder.facet {
            label.tag(SidebarItem.filter(.folder(facet.folderId)))
        } else {
            label.foregroundStyle(.secondary).selectionDisabled()
        }
    }
}
