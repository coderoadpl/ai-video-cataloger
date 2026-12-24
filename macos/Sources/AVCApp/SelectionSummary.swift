import AVCCore
import SwiftUI

struct SelectionSummary: View {
    @Bindable var model: LibraryModel
    private var text: Localization { model.text }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(text("\(model.picked.ids.count) files selected")).font(.headline)
                LabeledSection(text("Selected Files")) { MetadataGrid(rows: rows) }
                ViewThatFits(in: .horizontal) {
                    HStack { actions }
                    VStack(alignment: .leading) { actions }
                }
                if let revealed = model.revealed { notice(revealed) }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .confirmationDialog(
            text("Open \(model.pendingReveal?.folderCount ?? 0) Finder windows?"),
            isPresented: Binding { model.pendingReveal != nil } set: { if !$0 { model.pendingReveal = nil } },
            presenting: model.pendingReveal
        ) { plan in
            Button(text("Reveal in Finder")) { model.reveal(plan) }
            Button(text("Cancel"), role: .cancel) {}
        } message: { _ in
            Text(text("The selected files are in different folders, and Finder opens a window for each one."))
        }
    }

    @ViewBuilder private var actions: some View {
        Button(text("Reveal in Finder"), systemImage: "folder") { Task { await model.revealSelection() } }.fixedSize()
        Button(text("Clear Selection")) { model.selection = nil }.fixedSize()
    }

    private var rows: [(String, String)] {
        let videos = model.picked.ids.count { $0.media == .video }
        var rows = [
            (text("Videos"), text.number(videos)),
            (text("Photos"), text.number(model.picked.ids.count - videos)),
        ]
        if let totals = model.totals {
            rows.append((text("Total size"), text.bytes(totals.bytes)))
            if totals.filesWithDuration > 0 {
                let duration = Duration.seconds(totals.durationSeconds).formatted(.time(pattern: .hourMinuteSecond))
                let isPartial = totals.filesWithDuration < videos
                rows.append((text("Total duration"), isPartial ? text("\(duration) (\(totals.filesWithDuration) of \(videos) videos)") : duration))
            }
        }
        return rows
    }

    @ViewBuilder private func notice(_ plan: RevealPlan) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if plan.paths.isEmpty {
                Label(text("None of the selected files can be shown in Finder"), systemImage: "info.circle")
            }
            if plan.offline > 0 {
                Label(text("Skipped \(plan.offline) files on drives that are not connected"), systemImage: "externaldrive.badge.xmark")
            }
            if plan.missing > 0 {
                Label(text("Skipped \(plan.missing) files missing from their folders"), systemImage: "questionmark.folder")
            }
        }
        .font(.callout)
        .foregroundStyle(.secondary)
    }
}
