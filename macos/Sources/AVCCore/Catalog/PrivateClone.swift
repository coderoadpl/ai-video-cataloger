import Foundation

final class PrivateClone {
    private static let prefix = "avc-native-"

    // deinit does not run at process exit, and a clone is a full copy of the user's library.
    private static let processCleanup: Void = {
        removeAbandoned()
        atexit { PrivateClone.removeAll { $0 == getpid() } }
    }()

    private let directory: URL
    let database: String

    init(of path: String) throws {
        Self.processCleanup
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(Self.prefix)\(getpid())-\(UUID().uuidString)", isDirectory: true)
        database = directory.appendingPathComponent((path as NSString).lastPathComponent).path
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        try FileManager.default.copyItem(atPath: path, toPath: database)
        if FileManager.default.fileExists(atPath: path + "-wal") {
            try FileManager.default.copyItem(atPath: path + "-wal", toPath: database + "-wal")
        } else {
            try Data().write(to: URL(fileURLWithPath: database + "-wal"))
        }
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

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
