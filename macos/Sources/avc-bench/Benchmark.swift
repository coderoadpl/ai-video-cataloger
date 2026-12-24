import AVCCore
import Foundation

struct Measurement {
    let name: String
    let result: Int
    let cold: Double
    let p50: Double
    let p95: Double
}

struct Benchmark {
    let home: CatalogHome
    let iterations: Int
    let isDisposable: Bool

    func run() async throws -> [Measurement] {
        var measurements = [try await measureOpen("Open to first page, Electron closed")]
        if isDisposable {
            for path in [home.catalogDatabase, home.photosDatabase] {
                try Data().write(to: URL(fileURLWithPath: path + "-wal"))
            }
            measurements.append(try await measureOpen("Open to first page, Electron running"))
        }
        for scenario in Scenario.all { measurements.append(try await measure(scenario)) }
        return measurements
    }

    private func measureOpen(_ name: String) async throws -> Measurement {
        var result = 0
        func openAndShowFirstPage() async throws -> Double {
            try await milliseconds {
                result = try await CatalogLibrary(home: home).page(CollectionQuery()).items.count
            }
        }
        evictDatabases()
        let cold = try await openAndShowFirstPage()
        var samples: [Double] = []
        for _ in 0..<iterations { samples.append(try await openAndShowFirstPage()) }
        return measurement(name, result, cold: cold, samples)
    }

    private func measure(_ scenario: Scenario) async throws -> Measurement {
        evictDatabases()
        let library = try await CatalogLibrary(home: home)
        var result = 0
        let cold = try await milliseconds { result = try await scenario.run(library) }
        var samples: [Double] = []
        for _ in 0..<iterations {
            if scenario.dropsCachedCounts { await library.dropCachedCounts() }
            samples.append(try await milliseconds { result = try await scenario.run(library) })
        }
        return measurement(scenario.name, result, cold: cold, samples)
    }

    private func evictDatabases() {
        PageCache.evict(home.catalogDatabase)
        PageCache.evict(home.photosDatabase)
    }

    private func milliseconds(_ body: () async throws -> Void) async throws -> Double {
        let start = ContinuousClock.now
        try await body()
        return start.duration(to: .now) / .milliseconds(1)
    }

    private func measurement(_ name: String, _ result: Int, cold: Double, _ samples: [Double]) -> Measurement {
        let sorted = samples.sorted()
        func percentile(_ share: Double) -> Double { sorted[max(0, Int((share * Double(sorted.count)).rounded(.up)) - 1)] }
        return Measurement(name: name, result: result, cold: cold, p50: percentile(0.5), p95: percentile(0.95))
    }
}
