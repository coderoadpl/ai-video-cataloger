import Foundation

struct SourceSignature: Equatable, Sendable {
    private struct RegularFile: Equatable {
        let path: String
        let inode: UInt64
        let size: Int64
        let modifiedSeconds: Int
        let modifiedNanoseconds: Int
        let header: Data

        init?(resolving link: String, headerSize: Int) {
            path = URL(fileURLWithPath: link).resolvingSymlinksInPath().path
            var info = stat()
            guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return nil }
            inode = info.st_ino
            size = info.st_size
            modifiedSeconds = info.st_mtimespec.tv_sec
            modifiedNanoseconds = info.st_mtimespec.tv_nsec
            guard let handle = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { return nil }
            defer { try? handle.close() }
            do { header = try handle.read(upToCount: headerSize) ?? Data() }
            catch { return nil }
        }
    }

    private let database: RegularFile
    private let log: RegularFile?

    var databasePath: String { database.path }
    var logPath: String? { log?.path }

    init?(path: String) {
        guard let database = RegularFile(resolving: path, headerSize: 100) else { return nil }
        let logPath = database.path + "-wal"
        let log = RegularFile(resolving: logPath, headerSize: 32)
        guard log != nil || Self.isAbsent(logPath) else { return nil }
        self.database = database
        self.log = log
    }

    private static func isAbsent(_ path: String) -> Bool {
        var info = stat()
        return lstat(path, &info) == -1 && errno == ENOENT
    }
}
