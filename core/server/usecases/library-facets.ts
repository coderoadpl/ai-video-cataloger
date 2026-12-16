import { ok, type AppError, type Result } from '@core/domain/index.js';

import type { FileSystemPort, GlobalCatalogStore, LibraryFacetFolder, LibraryFacetPerson, LibraryFacets, PhotosStore } from '../ports.js';
import { batchFoldersOnline, type FolderProbeCache } from './folder-probe-cache.js';

export interface LibraryFacetsDeps {
  globalCatalog: GlobalCatalogStore;
  photos: PhotosStore;
  fs: FileSystemPort;
  folderProbeCache?: FolderProbeCache | undefined;
}

export interface LibraryFacetsOutputFolder extends LibraryFacetFolder {
  online: boolean;
  media?: 'video' | 'photo' | 'both' | undefined;
}

export interface LibraryFacetsOutputPerson extends LibraryFacetPerson {
  fallbackIndex: number;
}

export interface LibraryFacetsOutput extends LibraryFacets {
  people: LibraryFacetsOutputPerson[];
  folders: LibraryFacetsOutputFolder[];
  counts: LibraryFacets['counts'] & { offlineFolders: number };
}

const sortPeopleFacet = (people: readonly LibraryFacetsOutputPerson[]): LibraryFacetsOutputPerson[] =>
  [...people].sort((left, right) => {
    if (left.displayName !== null && right.displayName !== null) return left.displayName.localeCompare(right.displayName);
    if (left.displayName !== null) return -1;
    if (right.displayName !== null) return 1;
    return left.fallbackIndex - right.fallbackIndex;
  });

const owningPhotoRootFor = (folderPath: string, sortedRoots: readonly string[]): string | null => {
  for (const root of sortedRoots) {
    if (folderPath === root || folderPath.startsWith(`${root}/`)) return root;
  }
  return null;
};

const photoFolderDisplayName = (fs: FileSystemPort, folderPath: string, owningRoot: string | null): string => {
  if (owningRoot !== null && folderPath.startsWith(`${owningRoot}/`)) {
    const relative = folderPath.slice(owningRoot.length + 1);
    if (relative.length > 0) return relative;
  }
  const base = fs.basename(folderPath);
  return base.length > 0 ? base : folderPath;
};

export const libraryFacets = async (
  deps: LibraryFacetsDeps,
): Promise<Result<LibraryFacetsOutput, AppError>> => {
  const hiddenPhotos = await deps.photos.countHidden();
  if (!hiddenPhotos.ok) return hiddenPhotos;
  const hiddenPhotoFingerprints = await deps.photos.listHiddenFingerprints();
  if (!hiddenPhotoFingerprints.ok) return hiddenPhotoFingerprints;
  const facets = await deps.globalCatalog.listLibraryFacets(hiddenPhotoFingerprints.value);
  if (!facets.ok) return facets;
  const photoTree = await deps.photos.listFolderTree();
  if (!photoTree.ok) return photoTree;
  const photoRoots = await deps.photos.listRoots();
  if (!photoRoots.ok) return photoRoots;

  const facetPeople = sortPeopleFacet(facets.value.people);
  const sortedPhotoRootPaths = [...new Set(photoRoots.value.map((entry) => entry.root))]
    .sort((left, right) => right.length - left.length);

  const probePaths: string[] = facets.value.folders.map((folder) => folder.currentPath);
  for (const root of sortedPhotoRootPaths) probePaths.push(root);
  const unrootedPhotoPaths: string[] = [];
  for (const entry of photoTree.value) {
    if (owningPhotoRootFor(entry.currentPath, sortedPhotoRootPaths) === null) {
      unrootedPhotoPaths.push(entry.currentPath);
    }
  }
  if (unrootedPhotoPaths.length <= 16) {
    probePaths.push(...unrootedPhotoPaths);
  }

  const onlineMap = await batchFoldersOnline(
    deps.fs,
    probePaths,
    deps.folderProbeCache,
  );
  if (!onlineMap.ok) return onlineMap;

  const folders: LibraryFacetsOutputFolder[] = facets.value.folders.map((folder) => ({
    ...folder,
    online: onlineMap.value.get(folder.currentPath) ?? false,
  }));
  const byPath = new Map<string, LibraryFacetsOutputFolder>(
    folders.map((folder) => [folder.currentPath, folder]),
  );

  for (const photoFolder of photoTree.value) {
    const existing = byPath.get(photoFolder.currentPath);
    if (existing !== undefined) {
      existing.count += photoFolder.photoCount;
      existing.media = 'both';
      continue;
    }
    const owningRoot = owningPhotoRootFor(photoFolder.currentPath, sortedPhotoRootPaths);
    const online = owningRoot !== null
      ? (onlineMap.value.get(owningRoot) ?? false)
      : (onlineMap.value.get(photoFolder.currentPath) ?? true);
    const entry: LibraryFacetsOutputFolder = {
      folderId: photoFolder.folderId,
      displayName: photoFolderDisplayName(deps.fs, photoFolder.currentPath, owningRoot),
      currentPath: photoFolder.currentPath,
      online,
      count: photoFolder.photoCount,
      media: 'photo',
    };
    folders.push(entry);
    byPath.set(photoFolder.currentPath, entry);
  }

  const offlineVideoFolders = folders.filter((folder) => folder.media !== 'photo' && !folder.online).length;
  const offlinePhotoRoots = sortedPhotoRootPaths.filter((root) => onlineMap.value.get(root) === false).length;

  return ok({
    ...facets.value,
    people: facetPeople,
    folders,
    counts: {
      ...facets.value.counts,
      hidden: facets.value.counts.hidden + hiddenPhotos.value,
      offlineFolders: offlineVideoFolders + offlinePhotoRoots,
    },
  });
};
