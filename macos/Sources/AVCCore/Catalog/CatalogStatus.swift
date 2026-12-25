public struct CatalogStatus: Sendable {
    public let revision: [Int]
    public let hasPhotos: Bool
    public let catalogFailure: (any Error)?
    public let photosFailure: (any Error)?
}
