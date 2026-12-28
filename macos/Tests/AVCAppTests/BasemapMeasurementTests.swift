import Foundation
import Testing
@testable import AVCApp

@MainActor
struct BasemapMeasurementTests {
    @Test func coldBasemapLoad() {
        let before = ContinuousClock.now
        let land = Basemap.land
        print("cold basemap load: \(before.duration(to: .now))")
        #expect(!land.isEmpty)
    }
}
