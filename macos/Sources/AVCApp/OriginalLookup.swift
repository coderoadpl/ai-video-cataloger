import AVCCore
import Observation
import SwiftUI
import Synchronization

@MainActor
@Observable
final class OriginalLookup {
    struct Request: Hashable {
        let artwork: ArtworkReference
        let mounts: Int
        var catalog: Int?
    }

    nonisolated static let checksPerVolume = 2
    // A check on a stalled disk cannot be interrupted, so it may only hold slots of its own volume.
    nonisolated static let queues = Mutex<[String: OperationQueue]>([:])

    private let patience: Duration
    private var request: Request?
    private var found: OriginalAvailability?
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
        async let _ = reportSlowCheck(of: wanted)
        let result = await Self.check(wanted.artwork, with: resolver)
        guard let result, !Task.isCancelled, request == wanted else { return }
        (found, lastFound, isSlow) = (result, result, false)
    }

    private func reportSlowCheck(of wanted: Request) async {
        try? await Task.sleep(for: patience)
        if !Task.isCancelled, request == wanted, found == nil { (lastFound, isSlow) = (nil, true) }
    }

    private nonisolated static func check(_ artwork: ArtworkReference, with resolver: ArtworkResolver) async -> OriginalAvailability? {
        let request = CancellableRequest<OriginalAvailability>()
        let volume = resolver.mountPath(of: artwork) ?? ""
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard request.attach(continuation) else { return }
                enqueue(onVolume: volume) {
                    guard request.isActive else { return }
                    request.complete(with: resolver.original(of: artwork))
                }
            }
        } onCancel: {
            request.cancel()
        }
    }

    private nonisolated static func enqueue(onVolume volume: String, _ check: @escaping @Sendable () -> Void) {
        // Added under the lock, so a queue that is still waiting for its first check never looks idle and gets dropped.
        queues.withLock { queues in
            if queues[volume] == nil {
                queues = queues.filter { $0.value.operationCount > 0 }
                queues[volume] = .userInitiated(concurrency: checksPerVolume)
            }
            queues[volume]?.addOperation(check)
        }
    }
}

extension URL {
    // `fileURLWithPath` reads the disk to tell folders from files, which would freeze the main thread on a stalled volume.
    static func original(atPath path: String) -> URL { URL(filePath: path, directoryHint: .notDirectory) }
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
