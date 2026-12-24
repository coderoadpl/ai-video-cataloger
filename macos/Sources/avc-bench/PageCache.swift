import Foundation

enum PageCache {
    // `purge` needs root. MS_INVALIDATE drops the clean pages of one file from the unified buffer cache.
    static func evict(_ path: String) {
        let descriptor = open(path, O_RDONLY)
        guard descriptor >= 0 else { return }
        defer { close(descriptor) }
        let size = Int(lseek(descriptor, 0, SEEK_END))
        guard size > 0, let mapping = mmap(nil, size, PROT_READ, MAP_SHARED, descriptor, 0), mapping != MAP_FAILED else { return }
        msync(mapping, size, MS_INVALIDATE)
        munmap(mapping, size)
    }

    static func residentShare(_ path: String) -> Double {
        let descriptor = open(path, O_RDONLY)
        guard descriptor >= 0 else { return 0 }
        defer { close(descriptor) }
        let size = Int(lseek(descriptor, 0, SEEK_END))
        guard size > 0, let mapping = mmap(nil, size, PROT_READ, MAP_SHARED, descriptor, 0), mapping != MAP_FAILED else { return 0 }
        defer { munmap(mapping, size) }
        let pageSize = Int(getpagesize())
        var residency = [CChar](repeating: 0, count: (size + pageSize - 1) / pageSize)
        guard mincore(mapping, size, &residency) == 0 else { return 0 }
        return Double(residency.count { $0 & 1 != 0 }) / Double(residency.count)
    }
}
