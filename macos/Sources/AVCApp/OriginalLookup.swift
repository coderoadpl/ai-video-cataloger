import AVCCore
import Observation
import SwiftUI

@MainActor
@Observable
final class OriginalLookup {
    struct Request: Hashable {
        let artwork: ArtworkReference
        let mounts: Int
        var catalog: Int?
    }

    private nonisolated static let queue = OperationQueue.userInitiated(concurrency: 8)

    private let patience: Duration
    private var request: Request?
    private var found: OriginalAvailability?
    private var patienceTimer: Task<Void, Never>?
    private(set) var lastFound: OriginalAvailability?
    private(set) var isSlow = false

    init(patience: Duration = .milliseconds(150)) { self.patience = patience }

    var looksAvailable: Bool {
        switch lastFound {
        case .available, nil: !isSlow
        case .volumeOffline, .missing: false
        }
    }

    func path(for wanted: Request) -> String? {
        if wanted == request, case .available(let path) = found { path } else { nil }
    }

    func resolve(_ wanted: Request, with resolver: ArtworkResolver) async {
        (request, found) = (wanted, nil)
        patienceTimer?.cancel()
        patienceTimer = Task { [patience] in
            try? await Task.sleep(for: patience)
            if !Task.isCancelled { (lastFound, isSlow) = (nil, true) }
        }
        let result = await Self.check(wanted.artwork, with: resolver)
        guard let result, !Task.isCancelled, request == wanted else { return }
        patienceTimer?.cancel()
        (found, lastFound, isSlow) = (result, result, false)
    }

    private nonisolated static func check(_ artwork: ArtworkReference, with resolver: ArtworkResolver) async -> OriginalAvailability? {
        let request = CancellableRequest()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                queue.addOperation { continuation.resume(returning: request.isActive ? resolver.original(of: artwork) : nil) }
            }
        } onCancel: {
            request.cancel()
        }
    }
}

struct FileCheckIndicator: View {
    let text: Localization

    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text(text("Checking the file…")).lineLimit(1)
        }
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text("Checking the file…"))
    }
}
