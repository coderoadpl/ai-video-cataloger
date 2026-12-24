import AVCCore
import AVCSynthetic
import AVFoundation
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import SQLite3
import Testing
import UniformTypeIdentifiers

enum Originals {
    static let videoSeconds = 20

    static func create(for home: CatalogHome, in directory: URL, files: Int) async throws {
        try execute(
            [("folders", "current_path"), ("photo_folders", "current_path"), ("photos", "current_path"), ("photo_paths", "current_path")]
                .map { table, column in
                    let database = table.hasPrefix("photo") ? home.photosDatabase : home.catalogDatabase
                    return (database, "UPDATE \(table) SET \(column) = replace(\(column), '/synthetic/library', '\(directory.path)')")
                }
        )
        let library = try await CatalogLibrary(home: home)
        for media in [MediaScope.video, .photo] {
            var query = CollectionQuery()
            query.media = media
            query.limit = files
            for item in try await library.page(query).items {
                let url = URL(fileURLWithPath: item.artwork.originalPath)
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                if media == .video { try await writeVideo(to: url) } else { try writeImage(to: url, type: .jpeg) }
            }
        }
    }

    static func writeImage(to url: URL, type: UTType, width: Int = 1200, height: Int = 800) throws {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 0.2, green: 0.5, blue: 0.7, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let destination = try #require(CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, try #require(context.makeImage()), nil)
        try #require(CGImageDestinationFinalize(destination))
    }

    static func writeVideo(to url: URL) async throws {
        let size = CGSize(width: 320, height: 180)
        let writer = try AVAssetWriter(url: url, fileType: url.pathExtension.lowercased() == "mov" ? .mov : .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: size.width, AVVideoHeightKey: size.height,
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        try #require(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        for frame in 0..<(videoSeconds) {
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, nil, &buffer)
            try #require(adaptor.append(try #require(buffer), withPresentationTime: CMTime(value: Int64(frame), timescale: 1)))
        }
        input.markAsFinished()
        writer.endSession(atSourceTime: CMTime(value: Int64(videoSeconds), timescale: 1))
        await writer.finishWriting()
        try #require(writer.status == .completed)
    }

    static func isOpen(_ url: URL) -> Bool {
        let wanted = url.resolvingSymlinksInPath().path
        return (0..<getdtablesize()).contains { descriptor in
            var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
            guard fcntl(descriptor, F_GETPATH, &buffer) != -1 else { return false }
            let path = String(decoding: buffer.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
            return URL(fileURLWithPath: path).resolvingSymlinksInPath().path == wanted
        }
    }

    private static func execute(_ updates: [(database: String, sql: String)]) throws {
        for (database, sql) in updates {
            var writer: OpaquePointer?
            defer { sqlite3_close_v2(writer) }
            try #require(sqlite3_open_v2(database, &writer, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK)
            try #require(sqlite3_exec(writer, sql, nil, nil, nil) == SQLITE_OK)
        }
    }
}

final class ScratchDirectory: Sendable {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("avc-originals-\(UUID().uuidString)")

    init() throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    deinit { try? FileManager.default.removeItem(at: url) }

    func file(_ name: String) -> URL { url.appendingPathComponent(name) }
}
