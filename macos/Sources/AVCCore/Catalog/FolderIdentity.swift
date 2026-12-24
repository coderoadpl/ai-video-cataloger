import Foundation

public enum FolderIdentity {
    public static func derivedID(forPath path: String) -> String {
        hashedID(of: path.precomposedStringWithCanonicalMapping)
    }

    public static func mirrorIDs(for folder: FolderReference) -> [String] {
        [
            folder.folderID,
            derivedID(forPath: folder.path),
            hashedID(of: folder.path.decomposedStringWithCanonicalMapping),
        ].uniqued()
    }

    private static func hashedID(of path: String) -> String {
        let hash = path.utf16.reduce(UInt32(2_166_136_261)) { ($0 ^ UInt32($1)) &* 16_777_619 }
        let hex = String(hash, radix: 16)
        return "path-" + String(repeating: "0", count: 8 - hex.count) + hex
    }
}
