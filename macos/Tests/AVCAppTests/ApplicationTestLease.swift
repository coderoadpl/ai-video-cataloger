import AppKit
import Synchronization
import Testing

// A suspended MainActor test does not own NSApplication exclusively. Keep the
// entire hosted-window lifetime exclusive, including across different suites.
@MainActor
final class ApplicationTestLease {
    private static var held = false
    private static var waiting: [CheckedContinuation<ApplicationTestLease, Never>] = []
    private var released = false

    static func acquire() async -> ApplicationTestLease {
        NSApplication.shared.setActivationPolicy(.accessory)
        return await withCheckedContinuation { continuation in
            if held {
                waiting.append(continuation)
            } else {
                held = true
                continuation.resume(returning: ApplicationTestLease())
            }
        }
    }

    func release() {
        guard !released else { return }
        released = true
        if Self.waiting.isEmpty {
            Self.held = false
        } else {
            Self.waiting.removeFirst().resume(returning: ApplicationTestLease())
        }
    }
}

@MainActor
struct ApplicationTestLeaseTests {
    @Test func suspendedOwnersExcludeOtherSuitesAndReleaseIsIdempotent() async throws {
        let first = await ApplicationTestLease.acquire()
        defer { first.release() }
        var (entered, owners, mostOwners) = (0, 0, 0)
        let next = (0..<2).map { _ in
            Task {
                let lease = await ApplicationTestLease.acquire()
                defer { lease.release() }
                entered += 1
                owners += 1
                mostOwners = max(mostOwners, owners)
                try await Task.sleep(for: .milliseconds(50))
                owners -= 1
            }
        }
        try await Task.sleep(for: .milliseconds(50))
        #expect(entered == 0)
        first.release()
        first.release()
        for task in next { try await task.value }
        #expect(entered == 2 && mostOwners == 1)
    }

    @Test func closedWindowsLeaveTheDispatchThreadsFree() async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        for _ in 0..<80 {
            let window = HostedApp.window(size: CGSize(width: 300, height: 200), styleMask: [.titled, .resizable])
            window.orderBack(nil)
            window.close()
        }
        try await Task.sleep(for: .seconds(1))
        let ran = Atomic(false)
        DispatchQueue.global(qos: .utility).async { ran.store(true, ordering: .relaxed) }
        try await HostedApp.waitUntil("a dispatch thread is free") { ran.load(ordering: .relaxed) }
    }
}
