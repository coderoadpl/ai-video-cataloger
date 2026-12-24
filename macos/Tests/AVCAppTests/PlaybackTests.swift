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

    private func closes(_ url: URL) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while Originals.isOpen(url) {
            guard ContinuousClock.now < deadline else { throw Timeout(expectation: "\(url.lastPathComponent) closes") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
