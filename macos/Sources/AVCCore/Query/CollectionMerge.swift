import Foundation

enum CollectionMerge {
    struct Merged {
        var items: [CollectionItem] = []
        var videosConsumed = 0
        var photosConsumed = 0
    }

    static func merge(
        videos: [CollectionItem], photos: [CollectionItem], limit: Int, sort: CollectionSort, cursor: CollectionCursor
    ) -> Merged {
        var merged = Merged()
        merged.items.reserveCapacity(min(limit, videos.count + photos.count))
        while merged.items.count < limit {
            let video = videos.indices.contains(merged.videosConsumed) ? videos[merged.videosConsumed] : nil
            let photo = photos.indices.contains(merged.photosConsumed) ? photos[merged.photosConsumed] : nil
            let videoRank = cursor.video.offset + merged.videosConsumed
            let photoRank = cursor.photo.offset + merged.photosConsumed
            switch (video, photo) {
            case (nil, nil):
                return merged
            case (let video?, let photo?) where sort == .relevance ? videoRank <= photoRank : videoComesFirst(video, photo, sort):
                merged.items.append(video)
                merged.videosConsumed += 1
            case (let video?, nil):
                merged.items.append(video)
                merged.videosConsumed += 1
            case (_, let photo?):
                merged.items.append(photo)
                merged.photosConsumed += 1
            }
        }
        return merged
    }

    private static func videoComesFirst(_ video: CollectionItem, _ photo: CollectionItem, _ sort: CollectionSort) -> Bool {
        let primary: ComparisonResult = switch sort {
        case .nameAscending: video.displayName.byteOrder(relativeTo: photo.displayName)
        case .capturedAscending: captureOrder(video.capturedAt, photo.capturedAt, newestFirst: false)
        case .capturedDescending, .relevance: captureOrder(video.capturedAt, photo.capturedAt, newestFirst: true)
        }
        if primary != .orderedSame { return primary == .orderedAscending }
        return video.fileName.byteOrder(relativeTo: photo.fileName) != .orderedDescending
    }

    private static func captureOrder(_ left: String?, _ right: String?, newestFirst: Bool) -> ComparisonResult {
        switch (left, right) {
        case (nil, nil): .orderedSame
        case (nil, _): .orderedDescending
        case (_, nil): .orderedAscending
        case (let left?, let right?):
            newestFirst ? right.byteOrder(relativeTo: left) : left.byteOrder(relativeTo: right)
        }
    }
}
