import AVCCore

struct GridSelection: Equatable {
    private(set) var primary: MediaID?
    private(set) var ids: Set<MediaID> = []
    private var anchor: MediaID?

    var isMultiple: Bool { ids.count > 1 }

    init(_ id: MediaID? = nil) {
        (primary, anchor) = (id, id)
        if let id { ids = [id] }
    }

    mutating func toggle(_ id: MediaID, in order: [MediaID]) {
        anchor = id
        if ids.insert(id).inserted {
            primary = id
        } else {
            ids.remove(id)
            settlePrimary(in: order)
        }
    }

    mutating func extend(to id: MediaID, in order: [MediaID]) {
        guard let anchor, let start = order.firstIndex(of: anchor), let end = order.firstIndex(of: id) else {
            self = GridSelection(id)
            return
        }
        ids = Set(order[min(start, end)...max(start, end)])
        primary = id
    }

    mutating func selectAll(_ all: [MediaID], in order: [MediaID]) {
        ids = Set(all)
        settlePrimary(in: order)
    }

    mutating func keep(only remaining: Set<MediaID>, in order: [MediaID]) {
        ids.formIntersection(remaining)
        settlePrimary(in: order)
    }

    private mutating func settlePrimary(in order: [MediaID]) {
        if let primary, ids.contains(primary) { return }
        primary = order.first(where: ids.contains) ?? ids.first
        if ids.count <= 1 { anchor = primary }
    }
}
