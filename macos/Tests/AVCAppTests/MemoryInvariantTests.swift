@testable import AVCApp
@testable import AVCCore
import AVCSynthetic
import Foundation
import Testing
import UniformTypeIdentifiers

@Suite("Cache limits and steady-state invariants across repeated passes")
struct MemoryInvariantTests {
    private static let localTable = MountTable(mounts: [.init(path: "/", isLocal: true)])

    @Test func repeatedThumbnailPassesRespectCountAndByteLimitsWithoutGrowth() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        try FileManager.default.createDirectory(atPath: home.photoThumbnails, withIntermediateDirectories: true)

        let templateURL = scratch.file("template.jpg")
        try Originals.writeImage(to: templateURL, type: .jpeg, width: 480, height: 320)
        let templateBytes = try Data(contentsOf: templateURL)

        let totalItems = 180
        let refs = try (0..<totalItems).map { index -> ArtworkReference in
            let name = "mem-\(index)"
            try templateBytes.write(to: URL(fileURLWithPath: "\(home.photoThumbnails)/\(name).grid.jpg"))
            return .photo(fingerprint: name, originalPath: "", hasThumbnail: false, hasProxy: false)
        }

        let countLimited = ImagePipeline(home: home, mounts: { Self.localTable }, limits: .init(bytes: 256 << 20, images: 24))
        var countPerPass: [Int] = []
        for _ in 0..<3 {
            for ref in refs {
                try #require(await countLimited.image(for: ref, size: .grid, maximumPixelSize: 480) != nil)
            }
            let cached = refs.compactMap { countLimited.cachedImage(for: $0, size: .grid, maximumPixelSize: 480) }
            #expect(cached.count <= 24)
            #expect(countLimited.activeFlightCount == 0)
            countPerPass.append(cached.count)
        }
        #expect(countPerPass.allSatisfy { $0 <= 24 })

        let byteCap = 6 << 20
        let byteLimited = ImagePipeline(home: home, mounts: { Self.localTable }, limits: .init(bytes: byteCap, images: 2_000))
        var bytesPerPass: [Int] = []
        for _ in 0..<3 {
            for ref in refs {
                try #require(await byteLimited.image(for: ref, size: .grid, maximumPixelSize: 480) != nil)
            }
            let cached = refs.compactMap { byteLimited.cachedImage(for: $0, size: .grid, maximumPixelSize: 480) }
            let totalBytes = cached.reduce(0) { $0 + $1.bytesPerRow * $1.height }
            #expect(totalBytes <= byteCap)
            #expect(cached.count < totalItems / 4)
            #expect(byteLimited.activeFlightCount == 0)
            bytesPerPass.append(totalBytes)
        }
        #expect(bytesPerPass.allSatisfy { $0 <= byteCap })
    }

    @MainActor
    @Test func repeatedFullCollectionScrollPassesResetModelStateAndBoundDatabaseCaches() async throws {
        let scratch = try ScratchDirectory()
        defer { withExtendedLifetime(scratch) {} }
        let home = CatalogHome(homeDirectory: scratch.url.path)
        var profile = SyntheticProfile.small
        profile.videos = 400
        profile.photos = 600
        profile.folders = 40
        profile.transcriptWords = 6
        profile.descriptionWords = 6
        try SyntheticCatalog.create(in: home, profile: profile)

        let model = LibraryModel(home: home, text: Localization(language: "en"))
        await model.open()
        await model.loadOverview()

        var passTotals: [Int] = []
        for pass in 0..<3 {
            model.media = pass == 1 ? .photo : .all
            await model.reloadCollection()
            let total = try #require(model.page?.total)
            while model.page?.nextCursor != nil {
                let previous = model.items.count
                await model.loadMoreIfNeeded(at: previous - 1)
                try #require(model.items.count > previous && model.items.count <= total)
            }
            #expect(model.items.count == total)
            #expect(Set(model.items.map(\.id)).count == total)
            passTotals.append(model.items.count)
        }
        #expect(passTotals[0] == passTotals[2])
        model.media = .video
        await model.reloadCollection()
        #expect(model.items.count == 200)

        let clone = try PrivateClone(of: home.catalogDatabase)
        let db = try CatalogDatabase(clone: clone, name: "catalog.db", supportedVersion: CatalogSchema.catalogVersion)
        for index in 0..<600 {
            _ = try db.cachedCount("SELECT COUNT(*) FROM files WHERE size > $min", ["$min": .integer(Int64(index))])
        }
        #expect(db.cachedCountEntries <= 512)
        for index in 0..<100 {
            _ = try db.reader.count("SELECT COUNT(*) FROM files WHERE size >= \(index)")
        }
        #expect(db.reader.cachedStatementCount <= 64)
    }
}
