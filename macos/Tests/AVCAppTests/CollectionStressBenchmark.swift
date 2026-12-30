@testable import AVCApp
@testable import AVCCore
import AVCSynthetic
import Darwin
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers

private struct HostSnapshot: Encodable {
    let cpuCount: Int
    let physicalMemoryBytes: UInt64
    let loadBefore: [Double]
    let loadAfter: [Double]
    let processCPUSeconds: Double

    static func loadAverages() -> [Double] {
        var averages = [Double](repeating: 0, count: 3)
        let count = getloadavg(&averages, 3)
        return count == 3 ? averages.map { ($0 * 100).rounded() / 100 } : []
    }

    static func processCPU() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        let user = Double(usage.ru_utime.tv_sec) + Double(usage.ru_utime.tv_usec) / 1_000_000
        let sys = Double(usage.ru_stime.tv_sec) + Double(usage.ru_stime.tv_usec) / 1_000_000
        return ((user + sys) * 1000).rounded() / 1000
    }
}

private struct MemoryReading: Encodable {
    let physFootprintBytes: UInt64
    let residentBytes: UInt64

    static func current() -> MemoryReading {
        var vmInfo = task_vm_info_data_t()
        var vmCount = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<integer_t>.stride)
        let vmStatus = withUnsafeMutablePointer(to: &vmInfo) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(vmCount)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &vmCount)
            }
        }
        let footprint = vmStatus == KERN_SUCCESS ? vmInfo.phys_footprint : 0

        var basic = mach_task_basic_info()
        var basicCount = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.stride / MemoryLayout<integer_t>.stride)
        let basicStatus = withUnsafeMutablePointer(to: &basic) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(basicCount)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &basicCount)
            }
        }
        let resident = basicStatus == KERN_SUCCESS ? basic.resident_size : 0
        return MemoryReading(physFootprintBytes: footprint, residentBytes: resident)
    }
}

private struct TimingStats: Encodable {
    let name: String
    let rows: Int
    let repetitions: Int
    let medianMs: Double
    let iqrMs: Double
    let minMs: Double
    let maxMs: Double
    let p95Ms: Double
    let samplesMs: [Double]
    let peakFootprintBytes: UInt64
    let steadyFootprintBytes: UInt64

    static func from(name: String, rows: Int, samples: [Double], peakFootprint: UInt64, steadyFootprint: UInt64) -> TimingStats {
        let sorted = samples.sorted()
        func pct(_ p: Double) -> Double {
            guard !sorted.isEmpty else { return 0 }
            let idx = min(sorted.count - 1, max(0, Int((p * Double(sorted.count)).rounded(.up)) - 1))
            return (sorted[idx] * 100).rounded() / 100
        }
        let q25 = pct(0.25)
        let q75 = pct(0.75)
        return TimingStats(
            name: name,
            rows: rows,
            repetitions: sorted.count,
            medianMs: pct(0.50),
            iqrMs: ((q75 - q25) * 100).rounded() / 100,
            minMs: ((sorted.first ?? 0) * 100).rounded() / 100,
            maxMs: ((sorted.last ?? 0) * 100).rounded() / 100,
            p95Ms: pct(0.95),
            samplesMs: samples.map { ($0 * 100).rounded() / 100 },
            peakFootprintBytes: peakFootprint,
            steadyFootprintBytes: steadyFootprint
        )
    }
}

private struct ScaleReport: Encodable {
    let targetItems: Int
    let videos: Int
    let photos: Int
    let folders: Int
    let seedMs: Double
    let catalogBytes: Int64
    let photosBytes: Int64
    let scenarios: [TimingStats]
    let modelPassFootprintsBytes: [UInt64]
    let modelPeakFootprintBytes: UInt64
}

private struct ThumbnailPassReport: Encodable {
    let label: String
    let imageCount: Int
    let cacheImageLimit: Int
    let cacheByteLimit: Int
    let passes: [PassEntry]

    struct PassEntry: Encodable {
        let pass: Int
        let elapsedMs: Double
        let decodes: Int
        let cachedEntries: Int
        let cachedBytes: Int
        let peakFootprintBytes: UInt64
        let steadyFootprintBytes: UInt64
    }
}

private struct FullBenchReport: Encodable {
    let timestampISO: String
    let buildConfiguration: String
    let seed: UInt64
    let repetitions: Int
    let host: HostSnapshot
    let scales: [ScaleReport]
    let thumbnailMemory: [ThumbnailPassReport]
}

@Suite("Collection stress benchmark", .serialized, .enabled(if: ProcessInfo.processInfo.environment["AVC_COLLECTION_BENCH"] == "1"))
struct CollectionStressBenchmark {
    private static func env(_ key: String) -> String? {
        ProcessInfo.processInfo.environment[key]
    }

    private static var scales: [Int] {
        guard let raw = env("AVC_COLLECTION_BENCH_SCALES"), !raw.isEmpty else {
            return [1_000, 10_000, 100_000]
        }
        let parsed = raw.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }.filter { $0 > 0 }
        return parsed.isEmpty ? [1_000, 10_000, 100_000] : parsed
    }

    private static var repetitions: Int {
        max(1, env("AVC_COLLECTION_BENCH_REPS").flatMap(Int.init) ?? 5)
    }

    private static var seedValue: UInt64 {
        env("AVC_COLLECTION_BENCH_SEED").flatMap(UInt64.init) ?? 20_261_229
    }

    private static var thumbnailCount: Int {
        max(150, env("AVC_COLLECTION_BENCH_THUMBS").flatMap(Int.init) ?? 600)
    }

    private static var buildConfiguration: String {
        #if DEBUG
        "debug"
        #else
        "release"
        #endif
    }

    private static func measure(
        name: String, repetitions: Int,
        beforeEach: () async throws -> Void = {},
        body: () async throws -> Int
    ) async throws -> TimingStats {
        try await beforeEach()
        _ = try await body()
        var samples: [Double] = []
        var rows = 0
        var peak: UInt64 = MemoryReading.current().physFootprintBytes
        for _ in 0..<repetitions {
            try await beforeEach()
            let start = ContinuousClock.now
            rows = try await body()
            let ms = start.duration(to: .now) / .milliseconds(1)
            samples.append(ms)
            peak = max(peak, MemoryReading.current().physFootprintBytes)
        }
        let steady = MemoryReading.current().physFootprintBytes
        return TimingStats.from(name: name, rows: rows, samples: samples, peakFootprint: peak, steadyFootprint: steady)
    }

    private static func fileSize(_ path: String) -> Int64 {
        (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int64) ?? 0
    }

    @Test func runCollectionStressAndMemoryBenchmark() async throws {
        let loadBefore = HostSnapshot.loadAverages()
        let cpuStart = HostSnapshot.processCPU()
        let reps = Self.repetitions
        let seed = Self.seedValue
        var scaleReports: [ScaleReport] = []

        for scale in Self.scales {
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("avc-stress-bench-\(scale)-\(UUID().uuidString)", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }
            let home = CatalogHome(homeDirectory: tempDir.path)

            var profile = SyntheticProfile.small
            profile.videos = scale * 4 / 10
            profile.photos = scale - profile.videos
            profile.folders = max(20, min(400, scale / 25))
            profile.people = max(10, min(500, scale / 100))
            profile.faceObservations = min(50_000, scale)
            profile.transcriptWords = 24
            profile.descriptionWords = 16
            profile.minutesBetweenFiles = 19

            let seedStart = ContinuousClock.now
            try SyntheticCatalog.create(in: home, profile: profile)
            try Originals.execute([
                (
                    home.catalogDatabase,
                    """
                    UPDATE files SET file_name = 'Łódź_zażółć_東京_' || file_name WHERE rowid IN (1, 2, 3);
                    UPDATE search_documents SET description = description || ' zażółć 東京 benchmarkneedle' WHERE docid = 1;
                    INSERT INTO search_documents_fts(search_documents_fts) VALUES ('rebuild');
                    """
                ),
            ])
            let seedMs = seedStart.duration(to: .now) / .milliseconds(1)
            let catalogBytes = Self.fileSize(home.catalogDatabase)
            let photosBytes = Self.fileSize(home.photosDatabase)

            var scenarios: [TimingStats] = []
            scenarios.append(try await Self.measure(name: "open_catalog", repetitions: min(reps, 3)) {
                let lib = try await CatalogLibrary(home: home)
                return try await lib.page(CollectionQuery()).total
            })

            let library = try await CatalogLibrary(home: home)
            let initialFacets = try await library.facets()
            let pickedFolder = initialFacets.folders[Int(seed % UInt64(max(1, initialFacets.folders.count)))].folderId

            scenarios.append(try await Self.measure(name: "facets_uncached", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                try await library.facets().folders.count
            })

            scenarios.append(try await Self.measure(name: "page1_newest_uncached", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.limit = 200
                return try await library.page(q).items.count
            })

            scenarios.append(try await Self.measure(name: "page1_name_uncached", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.sort = .nameAscending
                q.limit = 200
                return try await library.page(q).items.count
            })

            scenarios.append(try await Self.measure(name: "filter_folder_uncached", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.filters.folderID = pickedFolder
                q.limit = 200
                return try await library.page(q).total
            })

            scenarios.append(try await Self.measure(name: "filter_tag_and_rating_uncached", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.filters.tags = ["beach"]
                q.filters.minimumRating = 3
                q.limit = 200
                return try await library.page(q).total
            })

            scenarios.append(try await Self.measure(name: "search_unicode_selective", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.text = "benchmarkneedle"
                q.limit = 200
                return try await library.page(q).total
            })

            scenarios.append(try await Self.measure(name: "search_common_ranked", repetitions: reps, beforeEach: {
                await library.dropCachedResults()
            }) {
                var q = CollectionQuery()
                q.text = "sunset"
                q.sort = .relevance
                q.limit = 200
                return try await library.page(q).total
            })

            scenarios.append(try await Self.measure(name: "scroll_20_pages", repetitions: reps) {
                var q = CollectionQuery()
                q.limit = 200
                var cursor: CollectionCursor?
                var count = 0
                for _ in 0..<20 {
                    let page = try await library.page(q, after: cursor)
                    count += page.items.count
                    cursor = page.nextCursor
                    if cursor == nil { break }
                }
                return count
            })

            scenarios.append(try await Self.measure(name: "select_all_identifiers_and_totals", repetitions: min(reps, 3)) {
                let ids = try await library.identifiers(matching: CollectionQuery())
                let totals = try await library.totals(of: ids)
                #expect(totals.files == ids.count)
                return totals.files
            })

            let (passFootprints, peakModelFootprint) = try await Self.measureModelFullScrollPasses(home: home, scale: scale)

            scaleReports.append(ScaleReport(
                targetItems: scale,
                videos: profile.videos,
                photos: profile.photos,
                folders: profile.folders,
                seedMs: (seedMs * 100).rounded() / 100,
                catalogBytes: catalogBytes,
                photosBytes: photosBytes,
                scenarios: scenarios,
                modelPassFootprintsBytes: passFootprints,
                modelPeakFootprintBytes: peakModelFootprint
            ))
        }

        let thumbReports = try await Self.measureThumbnailMemoryPasses()
        let loadAfter = HostSnapshot.loadAverages()
        let cpuElapsed = max(0, HostSnapshot.processCPU() - cpuStart)

        let full = FullBenchReport(
            timestampISO: Date().formatted(.iso8601),
            buildConfiguration: Self.buildConfiguration,
            seed: seed,
            repetitions: reps,
            host: HostSnapshot(
                cpuCount: ProcessInfo.processInfo.activeProcessorCount,
                physicalMemoryBytes: ProcessInfo.processInfo.physicalMemory,
                loadBefore: loadBefore,
                loadAfter: loadAfter,
                processCPUSeconds: (cpuElapsed * 1000).rounded() / 1000
            ),
            scales: scaleReports,
            thumbnailMemory: thumbReports
        )

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let json = try encoder.encode(full)
        if let outPath = Self.env("AVC_COLLECTION_BENCH_OUT"), !outPath.isEmpty {
            let outURL = URL(fileURLWithPath: outPath)
            try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try json.write(to: outURL)
        }
        print("AVC_COLLECTION_BENCH_JSON_BEGIN")
        print(String(decoding: json, as: UTF8.self))
        print("AVC_COLLECTION_BENCH_JSON_END")
    }

    @MainActor
    private static func measureModelFullScrollPasses(home: CatalogHome, scale: Int) async throws -> ([UInt64], UInt64) {
        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()

        var passFootprints: [UInt64] = []
        var peak: UInt64 = MemoryReading.current().physFootprintBytes
        let passes = scale >= 100_000 ? 2 : 3
        for _ in 0..<passes {
            model.media = .all
            await model.reloadCollection()
            let total = try #require(model.page?.total)
            while model.page?.nextCursor != nil {
                let previous = model.items.count
                await model.loadMoreIfNeeded(at: previous - 1)
                try #require(model.items.count > previous && model.items.count <= total)
                if model.items.count % 2_000 == 0 {
                    peak = max(peak, MemoryReading.current().physFootprintBytes)
                }
            }
            #expect(model.items.count == total)
            peak = max(peak, MemoryReading.current().physFootprintBytes)
            passFootprints.append(MemoryReading.current().physFootprintBytes)
            model.media = .video
            await model.reloadCollection()
        }
        return (passFootprints, peak)
    }

    private static func measureThumbnailMemoryPasses() async throws -> [ThumbnailPassReport] {
        let ephemeralScratch: ScratchDirectory?
        let baseURL: URL
        if let customDir = Self.env("AVC_COLLECTION_BENCH_MEDIA_DIR"), !customDir.isEmpty {
            ephemeralScratch = nil
            baseURL = URL(fileURLWithPath: customDir, isDirectory: true)
            try FileManager.default.createDirectory(at: baseURL, withIntermediateDirectories: true)
        } else {
            let scratch = try ScratchDirectory()
            ephemeralScratch = scratch
            baseURL = scratch.url
        }
        defer { withExtendedLifetime(ephemeralScratch) {} }
        let home = CatalogHome(homeDirectory: baseURL.appendingPathComponent("thumb-bench-home").path)
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)

        let totalImages = Self.thumbnailCount
        let samplePath = baseURL.appendingPathComponent("template-480.jpg")
        if !FileManager.default.fileExists(atPath: samplePath.path) {
            try Originals.writeImage(to: samplePath, type: .jpeg, width: 480, height: 320)
        }
        let templateBytes = try Data(contentsOf: samplePath)

        let refs = try (0..<totalImages).map { index -> ArtworkReference in
            let fp = "thumb_\(index)"
            let url = URL(fileURLWithPath: "\(home.photoThumbnails)/\(fp).grid.jpg")
            if !FileManager.default.fileExists(atPath: url.path) {
                try templateBytes.write(to: url)
            }
            return .photo(fingerprint: fp, originalPath: "", hasThumbnail: false, hasProxy: false)
        }

        let configs: [(label: String, limits: ImagePipeline.Limits)] = [
            ("default_256mb_2000", ImagePipeline.Limits(bytes: 256 << 20, images: 2_000)),
            ("tight_16mb_120", ImagePipeline.Limits(bytes: 16 << 20, images: 120)),
        ]
        let table = MountTable(mounts: [.init(path: "/", isLocal: true)])
        var reports: [ThumbnailPassReport] = []

        for config in configs {
            let decodes = Atomic(0)
            let pipeline = ImagePipeline(home: home, mounts: { table }, limits: config.limits, decode: { path, size in
                _ = decodes.add(1, ordering: .sequentiallyConsistent)
                return ImageDecoder.decode(path: path, maximumPixelSize: size)
            })
            var entries: [ThumbnailPassReport.PassEntry] = []
            for pass in 1...3 {
                let beforeDecodes = decodes.load(ordering: .sequentiallyConsistent)
                let start = ContinuousClock.now
                var peak = MemoryReading.current().physFootprintBytes
                for chunkStart in stride(from: 0, to: refs.count, by: 24) {
                    let chunkEnd = min(chunkStart + 24, refs.count)
                    await withTaskGroup(of: Void.self) { group in
                        for ref in refs[chunkStart..<chunkEnd] {
                            group.addTask {
                                #expect(await pipeline.image(for: ref, size: .grid, maximumPixelSize: 480)?.width == 480)
                            }
                        }
                    }
                    if chunkStart % 240 == 0 {
                        peak = max(peak, MemoryReading.current().physFootprintBytes)
                    }
                }
                let elapsedMs = start.duration(to: .now) / .milliseconds(1)
                let passDecodes = decodes.load(ordering: .sequentiallyConsistent) - beforeDecodes
                let cached = refs.compactMap { pipeline.cachedImage(for: $0, size: .grid, maximumPixelSize: 480) }
                let cachedBytes = cached.reduce(0) { $0 + $1.bytesPerRow * $1.height }
                #expect(cached.count <= config.limits.images)
                #expect(cachedBytes <= config.limits.bytes)
                #expect(pipeline.activeFlightCount == 0)
                let steady = MemoryReading.current().physFootprintBytes
                peak = max(peak, steady)
                entries.append(.init(
                    pass: pass,
                    elapsedMs: (elapsedMs * 100).rounded() / 100,
                    decodes: passDecodes,
                    cachedEntries: cached.count,
                    cachedBytes: cachedBytes,
                    peakFootprintBytes: peak,
                    steadyFootprintBytes: steady
                ))
            }
            reports.append(ThumbnailPassReport(
                label: config.label,
                imageCount: totalImages,
                cacheImageLimit: config.limits.images,
                cacheByteLimit: config.limits.bytes,
                passes: entries
            ))
        }
        return reports
    }
}
