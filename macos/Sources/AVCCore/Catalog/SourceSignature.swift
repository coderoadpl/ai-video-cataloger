import Foundation

struct SourceSignature: Equatable, Sendable {
    private struct File: Equatable {
        let inode: UInt64
        let size: Int64
        let modifiedSeconds: Int
        let modifiedNanoseconds: Int

        init?(path: String) {
            var info = stat()
            guard stat(path, &info) == 0 else { return nil }
            inode = info.st_ino
            size = info.st_size
            modifiedSeconds = info.st_mtimespec.tv_sec
            modifiedNanoseconds = info.st_mtimespec.tv_nsec
        }
    }

    let resolvedPath: String
    private let database: File
    private let log: File?

    var logPath: String? { log == nil ? nil : resolvedPath + "-wal" }

    init?(path: String) {
        resolvedPath = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
        guard let database = File(path: resolvedPath) else { return nil }
        self.database = database
        log = File(path: resolvedPath + "-wal")
    }
}
