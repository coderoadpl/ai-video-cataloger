import Testing
@testable import AVCApp

@MainActor
struct BasemapTests {
    @Test func theBundledLandCanBeDrawn() {
        #expect(!Basemap.land.isEmpty)
    }
}
