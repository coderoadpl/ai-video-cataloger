import Foundation

public enum MountState: Sendable, Hashable {
    case local
    case remote
    case offline
}

public struct MountTable: Sendable {
    public struct Mount: Sendable, Hashable {
        let path: String
        let isLocal: Bool

        public init(path: String, isLocal: Bool) {
            self.path = path
            self.isLocal = isLocal
        }
    }

    static let volumesDirectory = "/" + "Volumes"

    private let mounts: [Mount]
    private let bootVolumeAliases: Set<String>

    public init(mounts: [Mount], bootVolumeAliases: Set<String> = []) {
        self.mounts = mounts.sorted { $0.path.utf8.count > $1.path.utf8.count }
        self.bootVolumeAliases = bootVolumeAliases
    }

    // MNT_NOWAIT returns the kernel's cached list. A stat on a path below a stale network
    // mount can block for minutes, so the state of a folder is decided from this list alone.
    public static func current() -> MountTable {
        let capacity = getfsstat(nil, 0, MNT_NOWAIT)
        guard capacity > 0 else { return MountTable(mounts: [Mount(path: "/", isLocal: true)]) }
        var entries = Array(repeating: statfs(), count: Int(capacity) + 8)
        let size = Int32(entries.count * MemoryLayout<statfs>.stride)
        let count = getfsstat(&entries, size, MNT_NOWAIT)
        let mounts = entries.prefix(Int(max(count, 0))).map { entry in
            Mount(path: entry.mountPath, isLocal: entry.f_flags & UInt32(MNT_LOCAL) != 0)
        }
        let mountPaths = Set(mounts.map(\.path))
        let volumeNames = (try? FileManager.default.contentsOfDirectory(atPath: volumesDirectory)) ?? []
        let aliases = volumeNames.map { volumesDirectory + "/" + $0 }.filter {
            !mountPaths.contains($0) && (try? FileManager.default.destinationOfSymbolicLink(atPath: $0)) == "/"
        }
        return MountTable(mounts: mounts, bootVolumeAliases: Set(aliases))
    }

    public func state(ofPath path: String) -> MountState {
        let path = path.precomposedStringWithCanonicalMapping
        if let volume = Self.volumeRoot(of: path), bootVolumeAliases.contains(volume) { return .local }
        guard let mount = mount(containing: path) else { return .offline }
        if mount.path == "/", Self.volumeRoot(of: path) != nil { return .offline }
        return mount.isLocal ? .local : .remote
    }

    func mountPath(ofPath path: String) -> String? {
        mount(containing: path.precomposedStringWithCanonicalMapping)?.path
    }

    private func mount(containing path: String) -> Mount? {
        mounts.first { path.isInside($0.path.precomposedStringWithCanonicalMapping) }
    }

    private static func volumeRoot(of path: String) -> String? {
        guard path.hasPrefix(volumesDirectory + "/") else { return nil }
        let name = path.dropFirst(volumesDirectory.count + 1).prefix { $0 != "/" }
        return name.isEmpty ? nil : volumesDirectory + "/" + name
    }
}

extension String {
    package func isInside(_ directory: String) -> Bool {
        directory == "/" || self == directory || hasPrefix(directory + "/")
    }
}

private extension statfs {
    var mountPath: String {
        withUnsafeBytes(of: f_mntonname) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
