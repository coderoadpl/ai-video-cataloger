import AVCCore
import AVCSynthetic
import Foundation

@main
struct BenchCommand {
    private static let usage = """
    Usage:
      avc-bench seed --home <empty-directory> [--size small|large] [--artwork <files>]
      avc-bench run [--home <directory>] [--iterations 30] [--only <scenario text>]

    `run` without --home seeds a temporary 65,000-file catalog and removes it afterwards.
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
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent("avc-bench-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: directory) }
            let temporary = CatalogHome(homeDirectory: directory.path)
            try seed(temporary, .large)
            try await report(temporary, iterations: max(1, iterations), isDisposable: true, only: option("--only"))
        default:
            print(usage)
        }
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
