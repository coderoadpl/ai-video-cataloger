import AVCCore
import Foundation

public enum SyntheticActivity {
    public static func hideVideos(in home: CatalogHome, every interval: Duration, for duration: Duration) async throws -> Int {
        try await SyntheticCatalog.requireSynthetic(home)
        let videos = try SQLiteWriter(path: home.catalogDatabase)
        let photos = try SQLiteWriter(path: home.photosDatabase)
        let end = ContinuousClock.now + duration
        var commits = 0
        while ContinuousClock.now < end {
            try videos.execute("""
                UPDATE files SET hidden_at = 1
                WHERE fingerprint = (SELECT fingerprint FROM files WHERE hidden_at IS NULL LIMIT 1)
                """)
            guard videos.changedRows > 0 else { break }
            commits += 1
            if commits % 4 == 0 { try photos.execute("UPDATE photos SET size = size + 1 WHERE rowid = 1") }
            try await Task.sleep(for: interval)
        }
        return commits
    }
}
