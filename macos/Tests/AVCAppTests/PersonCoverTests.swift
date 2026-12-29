import AppKit
@testable import AVCCore
import SwiftUI
import Testing
@testable import AVCApp

@MainActor
struct PersonCoverTests {
    @Test func removedCoverClearsTheFaceButAnUnreadableCoverKeepsIt() async throws {
        let lease = await ApplicationTestLease.acquire()
        defer { lease.release() }
        let scratch = try ScratchDirectory()
        let path = scratch.file("face.jpg")
        try Originals.writeImage(to: path, type: .jpeg, width: 200, height: 200)
        let home = CatalogHome(homeDirectory: scratch.file("home").path)
        let images = ImagePipeline(home: home, mounts: { MountTable(mounts: [.init(path: "/", isLocal: true)]) })
        var person = PersonSummary(personID: "one", displayName: "Example", fallbackIndex: 0, videoCount: 1, photoCount: 0, faceCount: 1, coverCropPath: path.path)
        let controller = NSHostingController(rootView: PersonCell(person: person, images: images, text: Localization(language: "en"), revision: ArtworkRevision()))
        let window = NSWindow(contentViewController: controller)
        window.animationBehavior = .none
        window.isReleasedWhenClosed = false
        window.orderBack(nil)
        defer { window.close() }
        try await HostedApp.waitUntil("the cover is decoded") { images.cachedCrop(at: path.path) != nil }
        try await HostedApp.waitUntil("the placeholder leaves") { !AccessibleElement.shows("E", in: window) }
        person.coverCropPath = scratch.file("unreadable.jpg").path
        controller.rootView = PersonCell(person: person, images: images, text: Localization(language: "en"), revision: ArtworkRevision(catalog: 1))
        try await Task.sleep(for: .milliseconds(200))
        #expect(!AccessibleElement.shows("E", in: window))
        person.coverCropPath = nil
        controller.rootView = PersonCell(person: person, images: images, text: Localization(language: "en"), revision: ArtworkRevision(catalog: 2))
        try await HostedApp.waitUntil("the removed cover shows its placeholder") { AccessibleElement.shows("E", in: window) }
    }
}
