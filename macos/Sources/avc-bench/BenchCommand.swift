import AVCCore
import AVCSynthetic
import Foundation

@main
struct BenchCommand {
    private static let usage = """
    Usage:
      avc-bench seed --home <empty-directory> [--size small|large] [--artwork <files>]
      avc-bench run [--home <directory>] [--iterations 30] [--only <scenario text>]
      avc-bench live [--home <synthetic-directory>] [--seconds 30]

    Without --home, `run` and `live` seed a temporary 65,000-file catalog and remove it afterwards.
    `live` changes the catalog in --home from a second process, and refuses one that is not synthetic.
    """

    static func main() async {
        do {
            try await run(Array(CommandLine.arguments.dropFirst()))
        } catch {
            FileHandle.standardError.write(Data("avc-bench: \(error)\n".utf8))
            exit(1)
        }
    }

    private static func run(_ arguments: [String]) async throws {
        func option(_ name: String) -> String? {
            guard let index = arguments.firstIndex(of: name), arguments.indices.contains(index + 1) else { return nil }
            return arguments[index + 1]
        }
        let home = option("--home").map(CatalogHome.init(homeDirectory:))
        switch arguments.first {
        case "seed":
            guard let home else { return print(usage) }
            try seed(home, option("--size") == "small" ? .small : .large)
            if let files = option("--artwork").flatMap(Int.init) {
                print("Rendered \(try await SyntheticArtwork.create(in: home, files: files)) images")
            }
        case "run":
            let iterations = option("--iterations").flatMap(Int.init) ?? 30
            if let home { return try await report(home, iterations: max(1, iterations), isDisposable: false, only: option("--only")) }
            try await withTemporaryCatalog {
                try await report($0, iterations: max(1, iterations), isDisposable: true, only: option("--only"))
            }
        case "live":
            let seconds = max(1, option("--seconds").flatMap(Int.init) ?? 30)
            if let home {
                try await SyntheticCatalog.requireSynthetic(home)
                return try await LiveBenchmark(home: home, seconds: seconds).run()
            }
            try await withTemporaryCatalog { try await LiveBenchmark(home: $0, seconds: seconds).run() }
        case "write":
            guard let home, let seconds = option("--seconds").flatMap(Int.init) else { return print(usage) }
            print(try await SyntheticActivity.hideVideos(in: home, every: .milliseconds(250), for: .seconds(seconds)))
        default:
            print(usage)
        }
    }

    private static func withTemporaryCatalog(_ body: (CatalogHome) async throws -> Void) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("avc-bench-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let home = CatalogHome(homeDirectory: directory.path)
        try seed(home, .large)
        try await body(home)
    }

    private static func seed(_ home: CatalogHome, _ profile: SyntheticProfile) throws {
        guard !FileManager.default.fileExists(atPath: home.root) else { throw SeedRefusal.homeAlreadyHasCatalog }
        let elapsed = try ContinuousClock().measure { try SyntheticCatalog.create(in: home, profile: profile) }
        print("Seeded \(profile.files) files (\(profile.videos) videos, \(profile.photos) photos) in \(elapsed.formatted())")
    }

    private static func report(_ home: CatalogHome, iterations: Int, isDisposable: Bool, only: String?) async throws {
        for path in [home.catalogDatabase, home.photosDatabase] {
            let size = try FileManager.default.attributesOfItem(atPath: path)[.size] as? Int64 ?? 0
            PageCache.evict(path)
            let resident = PageCache.residentShare(path).formatted(.percent.precision(.fractionLength(0)))
            print("\((path as NSString).lastPathComponent): \(size.formatted(.byteCount(style: .file))), \(resident) cached after eviction")
        }
        let measurements = try await Benchmark(home: home, iterations: iterations, isDisposable: isDisposable, only: only).run()
        print("\n| Scenario | Rows | Cold ms | First ms | Uncached P50 ms | Warm P50 ms | Warm P95 ms |\n|---|---:|---:|---:|---:|---:|---:|")
        for entry in measurements {
            let numbers = [entry.cold, entry.first, entry.uncached, entry.p50, entry.p95].map { value in
                value.map { String(format: "%.2f", $0) } ?? "–"
            }
            print("| \(entry.name) | \(entry.result) | \(numbers.joined(separator: " | ")) |")
        }
    }
}

enum SeedRefusal: Error, CustomStringConvertible {
    case homeAlreadyHasCatalog

    var description: String { "refusing to seed: the directory already contains a catalog" }
}
