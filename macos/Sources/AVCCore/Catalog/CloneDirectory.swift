import Foundation

final class CloneDirectory: Sendable {
    private static let prefix = "avc-native-"

    // deinit does not run at process exit, and a clone is a full copy of the user's library.
    private static let processCleanup: Void = {
        removeAbandoned()
        atexit { CloneDirectory.removeAll { $0 == getpid() } }
    }()

    let url: URL

    init() throws {
        Self.processCleanup
        url = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(Self.prefix)\(getpid())-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
    }

    deinit { try? FileManager.default.removeItem(at: url) }

    static func removeAbandoned() {
        removeAll { kill($0, 0) == -1 && errno == ESRCH }
    }

    private static func removeAll(ownedBy matches: (pid_t) -> Bool) {
        let temporary = FileManager.default.temporaryDirectory
        for name in (try? FileManager.default.contentsOfDirectory(atPath: temporary.path)) ?? [] where name.hasPrefix(prefix) {
            guard let owner = name.dropFirst(prefix.count).split(separator: "-").first.flatMap({ pid_t($0) }), matches(owner)
            else { continue }
            try? FileManager.default.removeItem(at: temporary.appendingPathComponent(name, isDirectory: true))
        }
    }
}
