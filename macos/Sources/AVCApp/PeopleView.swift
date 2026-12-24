import AVCCore
import SwiftUI

struct PeopleView: View {
    let model: LibraryModel

    var body: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: 16)], spacing: 20) {
                ForEach(model.people) { person in
                    Button { model.sidebar = .person(person.personID) } label: { PersonCell(person: person, images: model.images) }
                        .buttonStyle(.plain)
                }
            }
            .padding(20)
        }
        .overlay {
            if model.people.isEmpty {
                ContentUnavailableView("No People", systemImage: "person.2", description: Text("Index faces in AI Video Cataloger to see people here."))
            }
        }
    }
}

private struct PersonCell: View {
    let person: PersonSummary
    let images: ImagePipeline
    @State private var face: CGImage?

    var body: some View {
        VStack(spacing: 6) {
            Circle()
                .fill(.quaternary)
                .overlay {
                    if let face {
                        Image(decorative: face, scale: 1).resizable().aspectRatio(contentMode: .fill)
                    } else {
                        Text(person.displayName?.first.map(String.init) ?? "\(person.fallbackIndex + 1)")
                            .font(.title).foregroundStyle(.secondary)
                    }
                }
                .clipShape(.circle)
                .frame(width: 96, height: 96)
            Text(person.label).lineLimit(1)
            Text("\(person.fileCount) files").font(.caption).foregroundStyle(.secondary)
        }
        .contentShape(.rect)
        .task(id: person.coverCropPath) {
            guard let path = person.coverCropPath else { return }
            face = await images.crop(at: path, maximumPixelSize: 192)
        }
    }
}
