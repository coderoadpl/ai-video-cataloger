import AVCCore
import Foundation

struct SavedState: Codable, Equatable {
    var section = LibrarySection.collection
    var filters: [LibraryFilter] = []
    var media = MediaScope.all
    var sort: CollectionSort?
    var isBroadSearch = false
    var hidesUnavailable = false
    var showsSidebar = true
    var showsInspector = true
    var windowFrame: CGRect?

    init() {}

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        func value<Value: Decodable>(_ key: CodingKeys, or fallback: Value) -> Value {
            (try? container.decode(Value.self, forKey: key)) ?? fallback
        }
        section = value(.section, or: section)
        filters = value(.filters, or: [Readable<LibraryFilter>]()).compactMap(\.value).filter(\.isValid)
        media = value(.media, or: media)
        sort = value(.sort, or: CollectionSort?.none)
        isBroadSearch = value(.isBroadSearch, or: isBroadSearch)
        hidesUnavailable = value(.hidesUnavailable, or: hidesUnavailable)
        showsSidebar = value(.showsSidebar, or: showsSidebar)
        showsInspector = value(.showsInspector, or: showsInspector)
        windowFrame = value(.windowFrame, or: CGRect?.none)
    }

    private struct Readable<Value: Decodable>: Decodable {
        let value: Value?

        init(from decoder: any Decoder) {
            value = try? Value(from: decoder)
        }
    }
}

struct SavedStateStore {
    static let key = "libraryState"

    let defaults: UserDefaults

    func load() -> SavedState {
        defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(SavedState.self, from: $0) } ?? SavedState()
    }

    func save(_ state: SavedState) {
        guard let data = try? JSONEncoder().encode(state) else { return }
        defaults.set(data, forKey: Self.key)
    }
}
