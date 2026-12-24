import AVCCore
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

public enum SyntheticArtwork {
    private static let gridWidth = 480
    private static let previewWidth = 1600
    private static let faceWidth = 256

    public static func create(in home: CatalogHome, files: Int) async throws -> Int {
        let library = try await CatalogLibrary(home: home)
        var query = CollectionQuery()
        query.limit = files
        var targets: [(path: String, width: Int)] = []
        for item in try await library.page(query).items {
            switch item.artwork {
            case .photo(let fingerprint, _, _, _):
                targets.append(("\(home.photoThumbnails)/\(fingerprint).grid.jpg", gridWidth))
                targets.append(("\(home.photoProxies)/\(fingerprint).jpg", previewWidth))
            case .video(let folder, let fileName, _):
                guard let mirror = FolderIdentity.mirrorIDs(for: folder).first else { continue }
                let stem = (fileName as NSString).deletingPathExtension
                targets.append(("\(home.readOnlyFolderMirrors)/\(mirror)/thumbnails/\(stem).grid.jpg", gridWidth))
            }
        }
        targets += try await library.people().prefix(files).compactMap(\.coverCropPath).map { ($0, faceWidth) }
        for (index, target) in targets.enumerated() {
            try write(image(seed: index, width: target.width), to: target.path)
        }
        return targets.count
    }

    private static func image(seed: Int, width: Int) throws -> CGImage {
        let height = width == faceWidth ? width : width * 2 / 3
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              )
        else { throw SyntheticCatalogError(description: "cannot create an image context") }
        var random = SplitMix64(state: UInt64(seed))
        func color() -> CGColor {
            CGColor(srgbRed: 0.2 + 0.7 * random.unit(), green: 0.2 + 0.7 * random.unit(), blue: 0.3 + 0.7 * random.unit(), alpha: 1)
        }
        let size = CGSize(width: width, height: height)
        if let gradient = CGGradient(colorsSpace: space, colors: [color(), color()] as CFArray, locations: nil) {
            context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
        }
        for _ in 0..<4 {
            let radius = size.height * (0.1 + 0.25 * random.unit())
            context.setFillColor(color().copy(alpha: 0.55) ?? color())
            context.fillEllipse(in: CGRect(
                x: size.width * random.unit() - radius, y: size.height * random.unit() - radius,
                width: radius * 2, height: radius * 2
            ))
        }
        guard let image = context.makeImage() else { throw SyntheticCatalogError(description: "cannot render an image") }
        return image
    }

    private static func write(_ image: CGImage, to path: String) throws {
        let url = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw SyntheticCatalogError(description: "cannot write \(url.lastPathComponent)")
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw SyntheticCatalogError(description: "cannot write \(url.lastPathComponent)")
        }
    }
}
