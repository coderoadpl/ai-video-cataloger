import AVCCore
import Foundation

struct LiveBenchmark {
    private static let pollInterval = Duration.seconds(2)
    private static let queryInterval = Duration.milliseconds(100)
    private static let noticeable = 100.0
    private static let deadline = Duration.seconds(60)

    let home: CatalogHome
    let seconds: Int

    func run() async throws {
        let library = try await CatalogLibrary(home: home)
        let hiddenBefore = try await library.count(Self.hidden)
        let opened = library.status.revision
        let processorTimeBefore = Self.processorSeconds()

        async let latencies = queryLatencies(library)
        async let reloads: Void = reloadAfterChanges(library)
        let commits = try await writeFromAnotherProcess()
        let written = ContinuousClock.now
        while try await library.count(Self.hidden) != hiddenBefore + commits {
            guard written.duration(to: .now) < Self.deadline else { throw LiveFailure.neverCaughtUp }
            try await Task.sleep(for: Self.queryInterval)
        }
        let delay = written.duration(to: .now) / .seconds(1)
        let samples = try await latencies.sorted()
        try await reloads

        let snapshots = zip(library.status.revision, opened).map { $0 - $1 }.reduce(0, +)
        print("\n| Commits | Snapshots | Queries | P50 ms | P95 ms | Max ms | Over 100 ms | CPU s | Caught up after s |")
        print("|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
        let numbers = [
            Benchmark.percentile(0.5, of: samples), Benchmark.percentile(0.95, of: samples), samples.last ?? 0,
        ].map { String(format: "%.1f", $0) }.joined(separator: " | ")
        let processorTime = String(format: "%.1f", Self.processorSeconds() - processorTimeBefore)
        let slow = samples.count { $0 > Self.noticeable }
        print("| \(commits) | \(snapshots) | \(samples.count) | \(numbers) | \(slow) | \(processorTime) | \(String(format: "%.1f", delay)) |")
    }

    private static var hidden: CollectionQuery {
        var query = CollectionQuery()
        query.filters.hidden = .only
        return query
    }

    private func queryLatencies(_ library: CatalogLibrary) async throws -> [Double] {
        var samples: [Double] = []
        let start = ContinuousClock.now
        while start.duration(to: .now) < .seconds(seconds) {
            let begin = ContinuousClock.now
            _ = try await library.page(CollectionQuery())
            samples.append(begin.duration(to: .now) / .milliseconds(1))
            try await Task.sleep(for: Self.queryInterval)
        }
        return samples
    }

    private func reloadAfterChanges(_ library: CatalogLibrary) async throws {
        var known = library.status.revision
        let start = ContinuousClock.now
        while start.duration(to: .now) < .seconds(seconds) + Self.pollInterval * 8 {
            try await Task.sleep(for: Self.pollInterval)
            let current = await library.refresh().revision
            guard current != known else { continue }
            known = current
            _ = try await library.facets()
        }
    }

    private func writeFromAnotherProcess() async throws -> Int {
        let process = Process()
        process.executableURL = Bundle.main.executableURL
        process.arguments = ["write", "--home", home.homeDirectory, "--seconds", String(seconds)]
        let output = Pipe()
        process.standardOutput = output
        let status = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Int32, any Error>) in
            process.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
            do { try process.run() } catch { continuation.resume(throwing: error) }
        }
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        guard status == 0, let commits = Int(text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw LiveFailure.writerFailed(status)
        }
        return commits
    }

    private static func processorSeconds() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        return [usage.ru_utime, usage.ru_stime].reduce(0) { $0 + Double($1.tv_sec) + Double($1.tv_usec) / 1_000_000 }
    }
}

enum LiveFailure: Error, CustomStringConvertible {
    case neverCaughtUp
    case writerFailed(Int32)

    var description: String {
        switch self {
        case .neverCaughtUp: "the library never showed the last commit"
        case .writerFailed(let status): "the writing process ended with status \(status)"
        }
    }
}
