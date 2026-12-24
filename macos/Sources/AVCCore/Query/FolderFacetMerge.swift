import Foundation

enum FolderFacetMerge {
    static func merge(_ folders: [FolderFacet], with photos: PhotoFacets) -> [FolderFacet] {
        var merged = folders
        var indexByPath = Dictionary(folders.enumerated().map { ($1.currentPath, $0) }, uniquingKeysWith: { _, last in last })
        let roots = photos.roots.sorted { $0.utf16.count > $1.utf16.count }
        for photoFolder in photos.folders {
            if let index = indexByPath[photoFolder.path] {
                merged[index].count += photoFolder.count
                merged[index].media = .both
            } else {
                indexByPath[photoFolder.path] = merged.count
                merged.append(FolderFacet(
                    folderId: photoFolder.folderID,
                    displayName: displayName(of: photoFolder.path, root: roots.first { photoFolder.path.isInside($0) }),
                    currentPath: photoFolder.path,
                    count: photoFolder.count,
                    media: .photo
                ))
            }
        }
        return merged
    }

    static func sorted(_ folders: [FolderFacet]) -> [FolderFacet] {
        folders.sorted { left, right in
            let names = left.displayName.localeOrder(relativeTo: right.displayName)
            if names != .orderedSame { return names == .orderedAscending }
            return left.currentPath.localeOrder(relativeTo: right.currentPath) == .orderedAscending
        }
    }

    private static func displayName(of path: String, root: String?) -> String {
        if let root, path != root, path.isInside(root) {
            return String(path.dropFirst(root == "/" ? 1 : root.count + 1))
        }
        let name = (path as NSString).lastPathComponent
        return name.isEmpty ? path : name
    }
}
