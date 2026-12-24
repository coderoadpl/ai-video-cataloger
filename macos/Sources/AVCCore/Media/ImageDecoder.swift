import CoreGraphics
import Foundation
import ImageIO

public struct DecodedImage: Sendable {
    public let path: String
    public let image: CGImage
}

public enum ImageDecoder {
    public static func decode(firstOf paths: [String], maximumPixelSize: Int) -> DecodedImage? {
        for path in paths {
            if Task.isCancelled { return nil }
            if let image = decode(path: path, maximumPixelSize: maximumPixelSize) { return DecodedImage(path: path, image: image) }
        }
        return nil
    }

    private static func decode(path: String, maximumPixelSize: Int) -> CGImage? {
        let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, sourceOptions) else {
            return nil
        }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumPixelSize,
        ] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    }
}
