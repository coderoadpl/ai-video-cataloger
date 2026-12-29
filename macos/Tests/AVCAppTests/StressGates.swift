import Foundation
import Synchronization

final class AsyncLatch: Sendable {
    private struct State {
        var remaining: Int
        var waiters: [CheckedContinuation<Void, Never>] = []
    }

    private let state: Mutex<State>

    init(count: Int = 1) {
        state = Mutex(State(remaining: max(0, count)))
    }

    func signal() {
        let toResume: [CheckedContinuation<Void, Never>] = state.withLock { state in
            guard state.remaining > 0 else { return [] }
            state.remaining -= 1
            guard state.remaining == 0 else { return [] }
            let waiters = state.waiters
            state.waiters.removeAll()
            return waiters
        }
        for waiter in toResume { waiter.resume() }
    }

    func wait() async {
        await withCheckedContinuation { continuation in
            let ready = state.withLock { state -> Bool in
                if state.remaining == 0 { return true }
                state.waiters.append(continuation)
                return false
            }
            if ready { continuation.resume() }
        }
    }
}

final class BlockingGate: Sendable {
    private let semaphore = DispatchSemaphore(value: 0)
    private let opened = Atomic(false)

    @discardableResult
    func wait(timeout: DispatchTimeInterval = .seconds(30)) -> Bool {
        if opened.load(ordering: .sequentiallyConsistent) { return true }
        return semaphore.wait(timeout: .now() + timeout) == .success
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
