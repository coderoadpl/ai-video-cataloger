import AVCCore
import Foundation

extension LibraryModel {
    private static let foldersOpenedWithoutAsking = 10

    func toggleSelection(of id: MediaID) {
        picked.toggle(id, in: items.map(\.id))
    }

    func extendSelection(to id: MediaID) {
        picked.extend(to: id, in: items.map(\.id))
    }

    func selectAll() async {
        guard let library else { return }
        defer { updateNotices(from: library) }
        let requested = collectionKey
        do {
            let all = try await library.identifiers(matching: requested.query)
            guard isCurrent(requested) else { return }
            picked.selectAll(all, in: items.map(\.id))
        } catch {
            if isCurrent(requested) { report(error) }
        }
    }

    func loadTotals() async {
        guard let library, picked.isMultiple else {
            totals = nil
            return
        }
        defer { updateNotices(from: library) }
        do {
            let loaded = try await library.totals(of: Array(picked.ids))
            if !Task.isCancelled { totals = loaded }
        } catch {
            report(error)
        }
    }

    func revealSelection() async {
        guard let library else { return }
        defer { updateNotices(from: library) }
        let requested = picked
        do {
            let files = try await library.originals(of: Array(requested.ids))
            let plan = await Self.plan(files, artwork: images.artwork)
            guard requested == picked else { return }
            offer(plan)
        } catch {
            report(error)
        }
    }

    func offer(_ plan: RevealPlan) {
        if plan.folderCount > Self.foldersOpenedWithoutAsking { pendingReveal = plan } else { reveal(plan) }
    }

    func reveal(_ plan: RevealPlan) {
        if !plan.paths.isEmpty { showInFinder(plan.paths.map(URL.original(atPath:))) }
        revealed = plan
    }

    @concurrent private nonisolated static func plan(_ files: [OriginalFile], artwork: ArtworkResolver) async -> RevealPlan {
        RevealPlan(files: files, artwork: artwork)
    }
}
