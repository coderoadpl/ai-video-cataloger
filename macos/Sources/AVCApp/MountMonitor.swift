import AVCCore
import Foundation
import Synchronization

final class MountMonitor: Sendable {
    static let shared = MountMonitor()

    private struct Reading {
        let table: MountTable
        let takenAt: ContinuousClock.Instant
    }

    private static let lifetime = Duration.seconds(2)
    private let reading = Mutex<Reading?>(nil)

    func refresh() {
        reading.withLock { $0 = nil }
    }

    @Sendable func current() -> MountTable {
        reading.withLock { reading in
            if let reading, ContinuousClock.now - reading.takenAt < Self.lifetime { return reading.table }
            let table = MountTable.current()
            reading = Reading(table: table, takenAt: .now)
            return table
        }
    }
}
