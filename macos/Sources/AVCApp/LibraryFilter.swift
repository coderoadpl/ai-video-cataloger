import AVCCore

enum LibraryFilter: Hashable, Codable {
    case folder(String)
    case tag(String)
    case year(String)
    case place(String)
    case person(String)
    case rating(Int)
    case hidden

    var isValid: Bool {
        if case .rating(let minimum) = self { (1...5).contains(minimum) } else { true }
    }

    var symbol: String {
        switch self {
        case .folder: "folder"
        case .tag: "tag"
        case .year: "calendar"
        case .place: "mappin.and.ellipse"
        case .person: "person"
        case .rating: "star"
        case .hidden: "eye.slash"
        }
    }

    func excludes(_ other: LibraryFilter) -> Bool {
        switch (self, other) {
        case (.folder, .folder), (.year, .year), (.place, .place), (.rating, .rating): true
        default: false
        }
    }

    func apply(to filters: inout CollectionFilters) {
        switch self {
        case .folder(let folderID): filters.folderID = folderID
        case .tag(let name): filters.tags.append(name)
        case .year(let year): (filters.capturedFrom, filters.capturedTo) = (year, year + "-12-31T23:59:59.999Z")
        case .place(let name): filters.place = name
        case .person(let personID): filters.people.append(personID)
        case .rating(let minimum): filters.minimumRating = minimum
        case .hidden: filters.hidden = .only
        }
    }
}
