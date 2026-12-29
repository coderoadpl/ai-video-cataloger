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

const trailingParts = (path: string): string[] => {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return segments.map((_, index) => segments.slice(segments.length - 1 - index).join('/'));
};

export const folderOptionLabels = (
  folders: readonly Pick<LibraryFolderFacetLike, 'folderId' | 'displayName' | 'currentPath'>[],
): Map<string, string> => {
  const groups = new Map<string, { folderId: string; parent: string; parts: string[] }[]>();
  for (const { folderId, displayName, currentPath } of folders) {
    const parent = parentPathOf(currentPath);
    const group = groups.get(displayName) ?? [];
    group.push({ folderId, parent, parts: trailingParts(parent) });
    groups.set(displayName, group);
  }

  const labels = new Map<string, string>();
  for (const [displayName, group] of groups) {
    const occurrences = new Map<string, number>();
    for (const part of group.flatMap((entry) => entry.parts)) {
      occurrences.set(part, (occurrences.get(part) ?? 0) + 1);
    }
    for (const { folderId, parent, parts } of group) {
      const qualifier = group.length === 1 ? '' : parts.find((part) => occurrences.get(part) === 1) ?? parent;
      labels.set(folderId, qualifier.length === 0 ? displayName : `${displayName} — ${qualifier}`);
    }
  }
  return labels;
};
