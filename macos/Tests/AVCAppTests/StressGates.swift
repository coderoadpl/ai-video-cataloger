import Foundation
import Synchronization
import Testing

final class AsyncLatch: Sendable {
    private let remaining: Mutex<Int>
    private let completion = AsyncStream<Void>.makeStream()

    init(count: Int = 1) {
        precondition(count > 0)
        remaining = Mutex(count)
    }

    func signal() {
        let ready = remaining.withLock { count in
            guard count > 0 else { return false }
            count -= 1
            return count == 0
        }
        if ready { completion.continuation.finish() }
    }

    func reached(within timeout: Duration) async -> Bool {
        let timer = Task {
            try await Task.sleep(for: timeout)
            completion.continuation.finish()
        }
        defer { timer.cancel() }
        for await _ in completion.stream {}
        return remaining.withLock { $0 == 0 }
    }

    func wait(sourceLocation: SourceLocation = #_sourceLocation) async throws {
        let ready = await reached(within: .seconds(20))
        try #require(ready, "Timed out waiting for the expected work to start", sourceLocation: sourceLocation)
    }
}

extension Task where Failure == Never {
    func completed(sourceLocation: SourceLocation = #_sourceLocation) async throws -> Success {
        let done = AsyncLatch()
        // A task group would wait forever for a child stuck on a lost continuation.
        Task<Void, Never> {
            _ = await self.value
            done.signal()
        }
        try await done.wait(sourceLocation: sourceLocation)
        return await value
    }
}

final class BlockingGate: Sendable {
    private let semaphore = DispatchSemaphore(value: 0)
    private let opened = Atomic(false)

    func wait(sourceLocation: SourceLocation = #_sourceLocation) {
        if opened.load(ordering: .sequentiallyConsistent) { return }
        if semaphore.wait(timeout: .now() + .seconds(30)) == .timedOut {
            Issue.record("Blocking gate timed out before release", sourceLocation: sourceLocation)
        }
    }

    func release(count: Int = 1) {
        for _ in 0..<count { semaphore.signal() }
    }

    func openAll(maxWaiters: Int = 128) {
        opened.store(true, ordering: .sequentiallyConsistent)
        release(count: maxWaiters)
    }
}

final class ConcurrencyTracker: Sendable {
    private struct State {
        var current = 0
        var peak = 0
        var total = 0
        var finished = 0
    }

    private let state = Mutex(State())

    var current: Int { state.withLock(\.current) }
    var peak: Int { state.withLock(\.peak) }
    var total: Int { state.withLock(\.total) }
    var finished: Int { state.withLock(\.finished) }

    func enter() -> Int {
        state.withLock { state in
            state.current += 1
            state.total += 1
            if state.current > state.peak { state.peak = state.current }
            return state.total
        }
    }

    func exit() {
        state.withLock { state in
            state.current -= 1
            state.finished += 1
        }
    }
}
