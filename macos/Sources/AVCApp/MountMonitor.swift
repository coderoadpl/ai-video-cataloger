import AVCCore
import Foundation
import Synchronization

final class MountMonitor: Sendable {
    static let shared = MountMonitor()

    private struct Reading {
        let table: MountTable
        let takenAt: ContinuousClock.Instant
    }

    private final class Flight: Sendable {
        let epoch: UInt64
        let completion = DispatchGroup()
        let result = Mutex<MountTable?>(nil)

        init(epoch: UInt64) {
            self.epoch = epoch
            completion.enter()
        }
    }

    private struct State {
        var epoch: UInt64 = 0
        var reading: Reading?
        var flight: Flight?
    }

    private enum Action {
        case cached(MountTable)
        case start(Flight)
        case join(Flight)
    }

    private static let lifetime = Duration.seconds(2)
    private let state = Mutex(State())
    private let queue = DispatchQueue(label: "avc.mount-scan", qos: .userInitiated)
    private let scan: @Sendable () -> MountTable
    private let now: @Sendable () -> ContinuousClock.Instant
    private let onWait: @Sendable () -> Void

    init(
        scan: @escaping @Sendable () -> MountTable = MountTable.current,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { .now },
        onWait: @escaping @Sendable () -> Void = {}
    ) {
        self.scan = scan
        self.now = now
        self.onWait = onWait
    }

    var stateLockIsAvailable: Bool { state.withLockIfAvailable { _ in true } ?? false }

    func refresh() {
        state.withLock {
            $0.epoch &+= 1
            $0.reading = nil
        }
    }

    @Sendable func current() -> MountTable {
        let requestedEpoch = state.withLock(\.epoch)
        while true {
            let sampledAt = now()
            let action = state.withLock { state in
                if let reading = state.reading, sampledAt - reading.takenAt < Self.lifetime {
                    return Action.cached(reading.table)
                }
                if let flight = state.flight { return Action.join(flight) }
                let flight = Flight(epoch: state.epoch)
                state.flight = flight
                return Action.start(flight)
            }
            let flight: Flight
            switch action {
            case .cached(let table): return table
            case .start(let started):
                flight = started
                queue.async { self.perform(started) }
            case .join(let running): flight = running
            }
            onWait()
            flight.completion.wait()
            // Later invalidations invalidate the cache, not a result sampled after this caller's entry epoch.
            if flight.epoch >= requestedEpoch, let table = flight.result.withLock({ $0 }) { return table }
        }
    }

    private func perform(_ initial: Flight) {
        var flight = initial
        while true {
            let table = scan()
            let takenAt = now()
            let next = state.withLock { state -> Flight? in
                if flight.epoch == state.epoch {
                    state.reading = Reading(table: table, takenAt: takenAt)
                    state.flight = nil
                    return nil
                }
                let next = Flight(epoch: state.epoch)
                state.flight = next
                return next
            }
            flight.result.withLock { $0 = table }
            flight.completion.leave()
            guard let next else { return }
            flight = next
        }
    }
}
