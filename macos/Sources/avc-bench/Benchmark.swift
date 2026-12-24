import AVCCore
import Foundation

struct Measurement {
    let name: String
    let result: Int
    let cold: Double
    let first: Double
    let uncached: Double?
    let p50: Double
    let p95: Double
}

struct Benchmark {
    private static let maximumOpenings = 5

    let home: CatalogHome
    let iterations: Int
    let isDisposable: Bool
    let only: String?

    func run() async throws -> [Measurement] {
        var measurements: [Measurement] = []
        let openings = Scenario.openings.filter(isWanted)
        for scenario in openings { measurements.append(try await measureOpening(scenario, "Electron closed")) }
        if isDisposable {
            for path in [home.catalogDatabase, home.photosDatabase] {
                try Data().write(to: URL(fileURLWithPath: path + "-wal"))
            }
            for scenario in openings { measurements.append(try await measureOpening(scenario, "Electron running")) }
        }
        for scenario in Scenario.all.filter(isWanted) { measurements.append(try await measure(scenario)) }
        return measurements
    }

    private func isWanted(_ scenario: Scenario) -> Bool {
        only.map(scenario.name.localizedCaseInsensitiveContains) ?? true
    }

    private func measureOpening(_ scenario: Scenario, _ condition: String) async throws -> Measurement {
        var result = 0
        func open() async throws -> Double {
            try await milliseconds { result = try await scenario.run(CatalogLibrary(home: home)) }
        }
        evictDatabases()
        let cold = try await open()
        let first = try await open()
        let samples = try await samples(min(iterations, Self.maximumOpenings)) { try await open() }
        return Measurement(
            name: "\(scenario.name), \(condition)", result: result, cold: cold, first: first, uncached: nil,
            p50: Self.percentile(0.5, of: samples), p95: Self.percentile(0.95, of: samples)
        )
    }

    private func measure(_ scenario: Scenario) async throws -> Measurement {
        var result = 0
        func sample(_ library: CatalogLibrary) async throws -> Double {
            try await milliseconds { result = try await scenario.run(library) }
        }
        evictDatabases()
        let cold = try await sample(CatalogLibrary(home: home))
        let library = try await CatalogLibrary(home: home)
        let first = try await sample(library)
        let uncached = try await samples(iterations) {
            await library.dropCachedResults()
            return try await sample(library)
        }
        _ = try await sample(library)
        let warm = try await samples(iterations) { try await sample(library) }
        return Measurement(
            name: scenario.name, result: result, cold: cold, first: first, uncached: Self.percentile(0.5, of: uncached),
            p50: Self.percentile(0.5, of: warm), p95: Self.percentile(0.95, of: warm)
        )
    }

    private func samples(_ count: Int, _ sample: () async throws -> Double) async throws -> [Double] {
        var samples: [Double] = []
        for _ in 0..<count { samples.append(try await sample()) }
        return samples.sorted()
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

    private static func percentile(_ share: Double, of sorted: [Double]) -> Double {
        sorted[max(0, Int((share * Double(sorted.count)).rounded(.up)) - 1)]
    }
}
