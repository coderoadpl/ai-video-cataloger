import AVCCore
import AVFoundation
import Testing
@testable import AVCApp

@MainActor
@Suite("Playback releases the files it opens")
struct PlaybackTests {
    @Test func playsPausesAndReleasesTheFile() async throws {
        let scratch = try ScratchDirectory()
        let clip = scratch.file("clip.mp4")
        try await Originals.writeVideo(to: clip)
        let before = try FileManager.default.contentsOfDirectory(atPath: scratch.url.path)
        let playback = PlaybackController()

        await playback.play(clip)
        #expect(playback.state == .ready)
        #expect(playback.codec == "H.264")
        #expect(playback.player.rate == 1)
        #expect(Originals.isOpen(clip))
        playback.togglePlayback()
        #expect(playback.player.rate == 0)
        playback.togglePlayback()
        #expect(playback.player.rate == 1)

        playback.release()
        #expect(playback.state == .idle)
        #expect(playback.player.currentItem == nil)
        #expect(playback.url == nil && playback.codec == nil)
        try await closes(clip)
        #expect(try FileManager.default.contentsOfDirectory(atPath: scratch.url.path) == before)
    }

    @Test func anotherClipReplacesTheFirst() async throws {
        let scratch = try ScratchDirectory()
        let (first, second) = (scratch.file("first.mp4"), scratch.file("second.mov"))
        try await Originals.writeVideo(to: first)
        try await Originals.writeVideo(to: second)
        let playback = PlaybackController()
        await playback.play(first)
        await playback.play(second)
        #expect(playback.url == second)
        #expect(playback.state == .ready)
        try await closes(first)
        playback.release()
        try await closes(second)
    }

    @Test func aCancelledRequestNeverStarts() async throws {
        let scratch = try ScratchDirectory()
        let clip = scratch.file("clip.mp4")
        try await Originals.writeVideo(to: clip)
        let playback = PlaybackController()
        let request = Task { await playback.play(clip) }
        request.cancel()
        await request.value
        #expect(playback.player.currentItem == nil)
        #expect(playback.state != .ready)
    }

    @Test func unreadableFilesAreReportedAsUnplayable() async throws {
        let scratch = try ScratchDirectory()
        let broken = scratch.file("broken.mp4")
        try Data("not a video".utf8).write(to: broken)
        let playback = PlaybackController()
        for url in [broken, scratch.file("absent.mp4")] {
            await playback.play(url)
            #expect(playback.state == .unplayable)
            #expect(playback.player.currentItem == nil)
        }
    }

    @Test func onlyTheUnmountedVolumeIsReleased() async throws {
        let scratch = try ScratchDirectory()
        let clip = scratch.file("clip.mp4")
        try await Originals.writeVideo(to: clip)
        let playback = PlaybackController()
        await playback.play(clip)
        playback.releaseFiles(onVolume: URL(fileURLWithPath: scratch.url.path + "-other"))
        #expect(playback.state == .ready)
        playback.releaseFiles(onVolume: scratch.url)
        #expect(playback.state == .idle)
        try await closes(clip)
    }

    @Test(arguments: [true, false])
    func aClipOpenedThroughALinkIsReleasedWithItsVolume(linksTheFolder: Bool) async throws {
        let scratch = try ScratchDirectory()
        let (link, clip) = try await linkedClip(in: scratch, linksTheFolder: linksTheFolder)
        let playback = PlaybackController()
        await playback.play(link)
        #expect(playback.url == link)
        for other in ["Vol", "Vol22"] {
            playback.releaseFiles(onVolume: scratch.file(other))
            #expect(playback.state == .ready)
        }
        #expect(Originals.isOpen(clip))
        playback.releaseFiles(onVolume: scratch.file("Vol2"))
        #expect(playback.state == .idle)
        #expect(playback.player.currentItem == nil)
        try await closes(clip)
    }

    @Test func aLinkedClipStillOpeningIsReleasedWithItsVolume() async throws {
        let scratch = try ScratchDirectory()
        let (link, clip) = try await linkedClip(in: scratch, linksTheFolder: true)
        let playback = PlaybackController()
        let request = Task { await playback.play(link) }
        while playback.url == nil { await Task.yield() }
        playback.releaseFiles(onVolume: scratch.file("Vol2"))
        await request.value
        #expect(playback.state == .idle)
        #expect(playback.player.currentItem == nil)
        try await closes(clip)
    }

    @Test func aClipIsReleasedWithTheVolumeReportedByTheSystem() async throws {
        let scratch = try ScratchDirectory()
        let clip = scratch.file("clip.mp4")
        try await Originals.writeVideo(to: clip)
        let volume = try #require(try clip.resourceValues(forKeys: [.volumeURLKey]).volume)
        let playback = PlaybackController()
        await playback.play(clip)
        playback.releaseFiles(onVolume: volume)
        #expect(playback.state == .idle)
        try await closes(clip)
    }

    @Test func theUnmountingVolumeIsNeverResolvedOnDisk() async throws {
        let scratch = try ScratchDirectory()
        let (link, clip) = try await linkedClip(in: scratch, linksTheFolder: false)
        let alias = scratch.file("alias")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: scratch.file("Vol2"))
        let playback = PlaybackController()
        await playback.play(link)
        playback.releaseFiles(onVolume: alias)
        #expect(playback.state == .ready)
        playback.releaseFiles(onVolume: scratch.file("Vol2"))
        #expect(playback.state == .idle)
        try await closes(clip)
    }

    @Test(arguments: [
        ("/Volumes/Media", true), ("/Volumes/Links", true), ("/Volumes/Med", false), ("/Volumes/Media 1", false),
    ])
    func volumesAreMatchedAgainstThePathsRecordedAtOpening(volume: String, isMatch: Bool) {
        let location = FileLocation(
            originalPath: "/Volumes/Links/clip.mp4", resolvedPath: "/Volumes/media/clip.mp4", volumePath: "/Volumes/Media"
        )
        #expect(location.isOn(URL(filePath: volume, directoryHint: .isDirectory)) == isMatch)
    }

    private func linkedClip(in scratch: ScratchDirectory, linksTheFolder: Bool) async throws -> (link: URL, clip: URL) {
        for name in ["Vol", "Vol2", "Vol22", "links"] {
            try FileManager.default.createDirectory(at: scratch.file(name), withIntermediateDirectories: true)
        }
        let clip = scratch.file("Vol2/clip.mp4")
        try await Originals.writeVideo(to: clip)
        let link = scratch.file(linksTheFolder ? "links/folder" : "links/clip.mp4")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: linksTheFolder ? scratch.file("Vol2") : clip)
        return (linksTheFolder ? link.appendingPathComponent("clip.mp4") : link, clip)
    }

    private func closes(_ url: URL) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while Originals.isOpen(url) {
            guard ContinuousClock.now < deadline else { throw Timeout(expectation: "\(url.lastPathComponent) closes") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
