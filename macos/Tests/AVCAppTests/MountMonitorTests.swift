@testable import AVCApp
import AVCCore
import Foundation
import Synchronization
import Testing

@Suite("Mount scan publication", .serialized)
struct MountMonitorTests {
    private static let path = "/synthetic/removable/file.jpg"
    private static let mounted = MountTable(mounts: [.init(path: "/synthetic/removable", isLocal: true)])
    private static let unmounted = MountTable(mounts: [])
    private static let frozenTime = ContinuousClock.now

    @Test func scanCanInvalidateItsOwnEpochWithoutHoldingStateLock() async throws {
        let owner = Mutex<MountMonitor?>(nil)
        let calls = Mutex(0)
        let monitor = MountMonitor(scan: {
            let number = calls.withLock { $0 += 1; return $0 }
            if number == 1 {
                guard let monitor = owner.withLock({ $0 }), monitor.stateLockIsAvailable else {
                    return Self.unmounted
                }
                monitor.refresh()
                return Self.mounted
            }
            return Self.unmounted
        }, now: { Self.frozenTime })
        owner.withLock { $0 = monitor }
        defer { owner.withLock { $0 = nil } }
        #expect(try await read(monitor).state(ofPath: Self.path) == .local)
        #expect(try await read(monitor).state(ofPath: Self.path) == .offline)
        #expect(calls.withLock { $0 } == 2)
    }

    @MainActor
    @Test func refreshReturnsDuringScanAndCoalescesOneHundredInvalidations() async throws {
        let entered = MountSignal()
        let joinedAfterRefresh = MountSignal()
        let gate = MountGate()
        let waiting = Mutex(0)
        let counts = Mutex((calls: 0, active: 0, peak: 0))
        let monitor = MountMonitor(scan: {
            let number = counts.withLock {
                $0.calls += 1
                $0.active += 1
                $0.peak = max($0.peak, $0.active)
                return $0.calls
            }
            defer { counts.withLock { $0.active -= 1 } }
            if number == 1 {
                entered.signal()
                gate.wait()
                return Self.mounted
            }
            return Self.unmounted
        }, now: { Self.frozenTime }, onWait: {
            let number = waiting.withLock { $0 += 1; return $0 }
            if number == 2 { joinedAfterRefresh.signal() }
        })
        defer { gate.open() }
        let earlier = Task { try await read(monitor) }
        try await entered.wait()
        let unlocked = monitor.stateLockIsAvailable
        if !unlocked {
            gate.open()
            _ = try await earlier.value
        }
        try #require(unlocked, "The suspended scan holds the lock needed by refresh")
        for _ in 0..<100 { monitor.refresh() }
        let later = Task { try await read(monitor) }
        try await joinedAfterRefresh.wait()
        #expect(counts.withLock { $0.calls } == 1)
        gate.open()
        #expect(try await earlier.value.state(ofPath: Self.path) == .local)
        #expect(try await later.value.state(ofPath: Self.path) == .offline)
        #expect(try await read(monitor).state(ofPath: Self.path) == .offline)
        #expect(counts.withLock { $0.calls } == 2)
        #expect(counts.withLock { $0.peak } == 1)
    }

    @MainActor
    @Test func invalidatedCompletionIsNotCachedWhileFollowUpIsSuspended() async throws {
        let firstEntered = MountSignal()
        let secondEntered = MountSignal()
        let observed = MountSignal()
        let firstGate = MountGate()
        let secondGate = MountGate()
        let calls = Mutex(0)
        let observation = Mutex((enabled: false, joined: Bool?.none))
        let monitor = MountMonitor(scan: {
            let number = calls.withLock { $0 += 1; return $0 }
            if number == 1 {
                firstEntered.signal()
                firstGate.wait()
                return Self.mounted
            }
            secondEntered.signal()
            secondGate.wait()
            return Self.unmounted
        }, now: { Self.frozenTime }, onWait: {
            let enabled = observation.withLock {
                guard $0.enabled else { return false }
                if $0.joined == nil { $0.joined = true }
                return true
            }
            if enabled { observed.signal() }
        })
        defer { firstGate.open(); secondGate.open() }
        let earlier = Task { try await read(monitor) }
        try await firstEntered.wait()
        try #require(monitor.stateLockIsAvailable, "The suspended scan holds the lock needed by refresh")
        monitor.refresh()
        firstGate.open()
        #expect(try await earlier.value.state(ofPath: Self.path) == .local)
        try await secondEntered.wait()
        observation.withLock { $0.enabled = true }
        let later = Task {
            let table = try await read(monitor)
            observation.withLock { if $0.joined == nil { $0.joined = false } }
            observed.signal()
            return table
        }
        try await observed.wait()
        #expect(observation.withLock { $0.joined } == true)
        secondGate.open()
        #expect(try await later.value.state(ofPath: Self.path) == .offline)
        #expect(calls.withLock { $0 } == 2)
    }

    @Test func concurrentCallersShareOneScan() async throws {
        let waiting = MountSignal(count: 8)
        let gate = MountGate()
        let calls = Mutex(0)
        let monitor = MountMonitor(scan: {
            calls.withLock { $0 += 1 }
            gate.wait()
            return Self.mounted
        }, now: { Self.frozenTime }, onWait: { waiting.signal() })
        defer { gate.open() }
        let readers = (0..<8).map { _ in Task { try await read(monitor) } }
        try await waiting.wait()
        #expect(calls.withLock { $0 } <= 1)
        gate.open()
        for reader in readers {
            #expect(try await reader.value.state(ofPath: Self.path) == .local)
        }
        #expect(calls.withLock { $0 } == 1)
    }

    @Test func waiterReturnsItsScanEvenWhenCacheWouldExpireBeforeResumption() async throws {
        let timeReads = Mutex(0)
        let calls = Mutex(0)
        let beginning = ContinuousClock.now
        let monitor = MountMonitor(scan: {
            calls.withLock { $0 += 1 }
            return Self.mounted
        }, now: {
            let tick = timeReads.withLock { $0 += 1; return min($0, 4) }
            return beginning + .seconds(tick * 3)
        })
        #expect(try await read(monitor).state(ofPath: Self.path) == .local)
        #expect(calls.withLock { $0 } == 1)
    }

    @Test func newCallerRescansAtExpiry() async throws {
        let instant = Mutex(Self.frozenTime)
        let calls = Mutex(0)
        let monitor = MountMonitor(scan: {
            let number = calls.withLock { $0 += 1; return $0 }
            return number == 1 ? Self.mounted : Self.unmounted
        }, now: { instant.withLock { $0 } })
        #expect(try await read(monitor).state(ofPath: Self.path) == .local)
        instant.withLock { $0 = Self.frozenTime + .milliseconds(1999) }
        #expect(try await read(monitor).state(ofPath: Self.path) == .local)
        instant.withLock { $0 = Self.frozenTime + .seconds(2) }
        #expect(try await read(monitor).state(ofPath: Self.path) == .offline)
        #expect(calls.withLock { $0 } == 2)
    }

    private func read(_ monitor: MountMonitor) async throws -> MountTable {
        let ready = MountSignal()
        let result = Mutex<MountTable?>(nil)
        // Every reader has to join before the gate opens. Blocking the shared pool can keep the last reader from starting.
        Thread.detachNewThread {
            let table = monitor.current()
            result.withLock { $0 = table }
            ready.signal()
        }
        try await ready.wait()
        return try #require(result.withLock { $0 })
    }
}

private final class MountGate: Sendable {
    private let completion = DispatchGroup()
    private let opened = Mutex(false)

    init() { completion.enter() }
    func wait() {
        if completion.wait(timeout: .now() + 120) == .timedOut {
            Issue.record("The test did not release a suspended mount scan")
        }
    }
    func open() {
        let first = opened.withLock { opened in
            if opened { return false }
            opened = true
            return true
        }
        if first { completion.leave() }
    }
}

private final class MountSignal: Sendable {
    private let remaining: Mutex<Int>
    private let completion = AsyncStream<Void>.makeStream()

    init(count: Int = 1) { remaining = Mutex(count) }
    func signal() {
        let last = remaining.withLock { remaining in
            guard remaining > 0 else { return false }
            remaining -= 1
            return remaining == 0
        }
        if last { completion.continuation.finish() }
    }
    func wait() async throws {
        let watchdog = Task {
            try await Task.sleep(for: .seconds(120))
            completion.continuation.finish()
        }
        defer { watchdog.cancel() }
        for await _ in completion.stream {}
        try #require(remaining.withLock { $0 } == 0, "Timed out waiting for a mount test signal")
    }
}
