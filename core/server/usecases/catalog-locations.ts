import { ok, type AppError, type CatalogPlace, type GpsSource, type Result, type TimelineIntervalKind } from '@core/domain/index.js';

import type { FileSystemPort, GlobalCatalogStore, PhotosStore } from '../ports.js';
import { batchFoldersOnline, type FolderProbeCache } from './folder-probe-cache.js';
import { photoArtifactsRoot, photoThumbPath } from './photo-artifacts.js';

export interface CatalogLocationsDeps {
  globalCatalog: GlobalCatalogStore;
  photos: PhotosStore;
  fs: FileSystemPort;
  folderProbeCache?: FolderProbeCache | undefined;
}

export interface CatalogLocationFolder {
  folderId: string;
  currentPath: string;
  displayName: string;
  online: boolean;
}

export interface CatalogLocation {
  fingerprint: string;
  media: 'video' | 'photo';
  fileName: string;
  finalName: string | null;
  thumbPath: string | null;
  lat: number;
  lon: number;
  missing: boolean;
  folderId: string;
  source: GpsSource | null;
  accuracyM: number | null;
  intervalKind: TimelineIntervalKind | null;
  place: CatalogPlace | null;
}

export interface CatalogLocationsOutput {
  totalFiles: number;
  locatedFiles: number;
  totalPhotos: number;
  locatedPhotos: number;
  folders: Record<string, CatalogLocationFolder>;
  locations: CatalogLocation[];
}

const NULL_ISLAND_EPSILON = 1e-6;

const isNullIsland = (lat: number, lon: number): boolean =>
  Math.abs(lat) < NULL_ISLAND_EPSILON && Math.abs(lon) < NULL_ISLAND_EPSILON;

export const catalogLocations = async (
  deps: CatalogLocationsDeps,
): Promise<Result<CatalogLocationsOutput, AppError>> => {
  const snapshot = await deps.globalCatalog.listLocations();
  if (!snapshot.ok) return snapshot;

  const photoSnapshot = await deps.photos.listPhotoLocations();
  if (!photoSnapshot.ok) return photoSnapshot;

  const validVideoRows = snapshot.value.rows.filter((row) => !isNullIsland(row.lat, row.lon));
  const validPhotoRows = photoSnapshot.value.rows.filter((row) => !isNullIsland(row.lat, row.lon));

  const uniqueFolderPaths = new Set<string>();
  for (const row of validVideoRows) uniqueFolderPaths.add(row.folder.currentPath);
  for (const row of validPhotoRows) uniqueFolderPaths.add(row.folder.currentPath);
  const onlineResult = await batchFoldersOnline(deps.fs, [...uniqueFolderPaths], deps.folderProbeCache);
  if (!onlineResult.ok) return onlineResult;
  const onlineByFolderPath = onlineResult.value;

  const locations: CatalogLocation[] = [];
  const folders: Record<string, CatalogLocationFolder> = {};
  const addFolder = (folder: { folderId: string; currentPath: string; displayName: string }): string => {
    const cached = folders[folder.folderId];
    if (cached !== undefined) return cached.folderId;
    folders[folder.folderId] = {
      folderId: folder.folderId,
      currentPath: folder.currentPath,
      displayName: folder.displayName,
      online: onlineByFolderPath.get(folder.currentPath) ?? false,
    };
    return folder.folderId;
  };
  for (const row of validVideoRows) {
    const folderId = addFolder(row.folder);
    locations.push({
      fingerprint: row.fingerprint,
      media: 'video',
      fileName: row.fileName,
      finalName: row.finalName,
      thumbPath: null,
      lat: row.lat,
      lon: row.lon,
      missing: row.missing,
      folderId,
      source: row.source,
      accuracyM: row.accuracyM,
      intervalKind: row.intervalKind,
      place: row.place,
    });
  }

  const artifactsRoot = photoArtifactsRoot(deps.fs, deps.photos);
  for (const row of validPhotoRows) {
    const folderId = addFolder(row.folder);
    locations.push({
      fingerprint: row.fingerprint,
      media: 'photo',
      fileName: row.fileName,
      finalName: null,
      thumbPath: row.thumbState === 'done' ? photoThumbPath(deps.fs, artifactsRoot, row.fingerprint) : null,
      lat: row.lat,
      lon: row.lon,
      missing: row.missing,
      folderId,
      source: row.source,
      accuracyM: row.accuracyM,
      intervalKind: row.intervalKind,
      place: row.place,
    });
  }

  return ok({
    totalFiles: snapshot.value.totalFiles,
    locatedFiles: validVideoRows.length,
    totalPhotos: photoSnapshot.value.totalPhotos,
    locatedPhotos: validPhotoRows.length,
    folders,
    locations,
  });
};
