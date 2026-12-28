import Testing

// A suspended MainActor test does not own NSApplication exclusively. Keep the
// entire hosted-window lifetime exclusive, including across different suites.
@MainActor
final class ApplicationTestLease {
    private static var held = false
    private static var waiting: [CheckedContinuation<ApplicationTestLease, Never>] = []
    private var released = false

    static func acquire() async -> ApplicationTestLease {
        await withCheckedContinuation { continuation in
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
        var entered = false
        let next = Task {
            let app = try await HostedApp()
            defer { app.close() }
            entered = true
        }
        try await Task.sleep(for: .milliseconds(50))
        #expect(!entered)
        first.release()
        first.release()
        try await next.value
        #expect(entered)
    }
}
