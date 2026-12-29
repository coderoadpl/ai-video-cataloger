import type { LibraryMedia } from './media.js';

export interface LibraryFolderFacetLike {
  folderId: string;
  displayName: string;
  currentPath: string;
  count: number;
  media?: 'video' | 'photo' | 'both' | undefined;
}

export interface OfferedLibraryFoldersOptions {
  media: LibraryMedia;
  selectedFolderId: string | null;
  hiddenActive: boolean;
}

export const offeredLibraryFolders = <T extends LibraryFolderFacetLike>(
  folders: readonly T[],
  options: OfferedLibraryFoldersOptions,
): T[] =>
  folders.filter((folder) => {
    if (folder.folderId === options.selectedFolderId) return true;
    if (options.media !== 'all') {
      const folderMedia = folder.media ?? 'video';
      if (folderMedia !== 'both' && folderMedia !== options.media) return false;
    }
    return options.hiddenActive || folder.count > 0;
  });

const parentPathOf = (currentPath: string): string => {
  const trimmed = currentPath.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  if (slash < 0) return '';
  if (slash === 0) return '/';
  const parent = trimmed.slice(0, slash).replace(/\/+$/, '');
  return parent.length === 0 ? '/' : parent;
};

const pathSegments = (path: string): string[] =>
  path.split('/').filter((segment) => segment.length > 0);

interface FolderPathParts {
  folderId: string;
  displayName: string;
  parent: string;
  segments: string[];
}

const distinguishingQualifier = (
  current: FolderPathParts,
  index: number,
  group: readonly FolderPathParts[],
): string => {
  for (let depth = 1; depth <= current.segments.length; depth += 1) {
    const suffix = current.segments.slice(current.segments.length - depth).join('/');
    const collides = group.some((other, otherIndex) => {
      if (otherIndex === index || other.segments.length < depth) return false;
      return other.segments.slice(other.segments.length - depth).join('/') === suffix;
    });
    if (!collides) return suffix;
  }
  return current.parent;
};

export const folderOptionLabels = (
  folders: readonly Pick<LibraryFolderFacetLike, 'folderId' | 'displayName' | 'currentPath'>[],
): Map<string, string> => {
  const groups = new Map<string, FolderPathParts[]>();
  for (const folder of folders) {
    const parent = parentPathOf(folder.currentPath);
    const entry: FolderPathParts = {
      folderId: folder.folderId,
      displayName: folder.displayName,
      parent,
      segments: pathSegments(parent),
    };
    const existing = groups.get(folder.displayName);
    if (existing === undefined) groups.set(folder.displayName, [entry]);
    else existing.push(entry);
  }

  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length === 1) {
      const [only] = group;
      if (only !== undefined) labels.set(only.folderId, only.displayName);
      continue;
    }
    for (const [index, entry] of group.entries()) {
      const qualifier = distinguishingQualifier(entry, index, group);
      labels.set(
        entry.folderId,
        qualifier.length === 0 ? entry.displayName : `${entry.displayName} — ${qualifier}`,
      );
    }
  }
  return labels;
};
