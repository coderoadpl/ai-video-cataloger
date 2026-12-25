public struct CatalogStatus: Equatable, Sendable {
    public let revision: [Int]
    public let hasPhotos: Bool
    public let catalogFailure: (any Error)?
    public let photosFailure: (any Error)?

    public static func == (left: Self, right: Self) -> Bool {
        left.revision == right.revision && left.hasPhotos == right.hasPhotos
            && left.catalogFailure?.localizedDescription == right.catalogFailure?.localizedDescription
            && left.photosFailure?.localizedDescription == right.photosFailure?.localizedDescription
    }
}
