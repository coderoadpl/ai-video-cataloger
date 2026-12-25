import Foundation

public struct FileStamp: Sendable, Hashable {
    private struct Version: Sendable, Hashable {
        let inode: UInt64
        let size: Int64
        let seconds: Int
        let nanoseconds: Int
    }

    public let path: String
    private let version: Version?
    public var exists: Bool { version != nil }

    public init(path: String) {
        self.path = path
        var info = stat()
        version = stat(path, &info) == 0
            ? Version(inode: info.st_ino, size: info.st_size, seconds: info.st_mtimespec.tv_sec, nanoseconds: info.st_mtimespec.tv_nsec)
            : nil
    }
}
