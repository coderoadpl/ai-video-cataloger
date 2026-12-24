import Foundation

public struct SyntheticProfile: Sendable {
    public var videos: Int
    public var photos: Int
    public var people: Int
    public var faceObservations: Int
    public var folders: Int
    public var transcriptWords: Int
    public var descriptionWords: Int
    public var minutesBetweenFiles: Int

    public var files: Int { videos + photos }

    public static let small = SyntheticProfile(
        videos: 70, photos: 90, people: 6, faceObservations: 90, folders: 4,
        transcriptWords: 40, descriptionWords: 12, minutesBetweenFiles: 60 * 24 * 5
    )

    public static let large = SyntheticProfile(
        videos: 25_000, photos: 40_000, people: 2_000, faceObservations: 60_000, folders: 400,
        transcriptWords: 1_200, descriptionWords: 60, minutesBetweenFiles: 97
    )
}
