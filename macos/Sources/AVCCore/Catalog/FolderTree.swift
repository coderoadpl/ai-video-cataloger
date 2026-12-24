import Foundation

public struct FolderNode: Sendable, Hashable, Identifiable {
    public let path: String
    public let name: String
    public let facet: FolderFacet?
    public let totalCount: Int
    public let children: [FolderNode]?

    public var id: String { path }

    public static func tree(from facets: [FolderFacet]) -> [FolderNode] {
        let root = Builder()
        for facet in facets {
            var node = root
            for component in facet.currentPath.split(separator: "/") {
                node = node.child(String(component))
            }
            node.facet = facet
        }
        return root.children.map { $1.build(name: $0, parent: "") }.sorted(by: precedes)
    }

    private static func precedes(_ left: FolderNode, _ right: FolderNode) -> Bool {
        left.name.localizedStandardCompare(right.name) == .orderedAscending
    }

    private final class Builder {
        var facet: FolderFacet?
        var children: [String: Builder] = [:]

        func child(_ name: String) -> Builder {
            if let existing = children[name] { return existing }
            let created = Builder()
            children[name] = created
            return created
        }

        func build(name: String, parent: String) -> FolderNode {
            let path = parent + "/" + name
            if facet == nil, children.count == 1, let (childName, child) = children.first {
                return child.build(name: childName, parent: path)
            }
            let nodes = children.map { $1.build(name: $0, parent: path) }.sorted(by: FolderNode.precedes)
            return FolderNode(
                path: path,
                name: name,
                facet: facet,
                totalCount: (facet?.count ?? 0) + nodes.reduce(0) { $0 + $1.totalCount },
                children: nodes.isEmpty ? nil : nodes
            )
        }
    }
}
