import { ok, type AppError, type CatalogPlace, type GpsSource, type Result, type TimelineIntervalKind } from '@core/domain/index.js';

import type { FileSystemPort, GlobalCatalogStore, PhotosStore } from '../ports.js';
import { photoArtifactsRoot, photoThumbPath } from './photo-artifacts.js';

export interface CatalogLocationsDeps {
  globalCatalog: GlobalCatalogStore;
  photos: PhotosStore;
  fs: FileSystemPort;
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

export const catalogLocations = async (
  deps: CatalogLocationsDeps,
): Promise<Result<CatalogLocationsOutput, AppError>> => {
  const snapshot = await deps.globalCatalog.listLocations();
  if (!snapshot.ok) return snapshot;

  const photoSnapshot = await deps.photos.listPhotoLocations();
  if (!photoSnapshot.ok) return photoSnapshot;

  const uniqueFolderPaths = new Set<string>();
  for (const row of snapshot.value.rows) uniqueFolderPaths.add(row.folder.currentPath);
  for (const row of photoSnapshot.value.rows) uniqueFolderPaths.add(row.folder.currentPath);
  const onlineChecks = await Promise.all([...uniqueFolderPaths].map(async (folderPath) => ({
    folderPath,
    exists: await deps.fs.exists(folderPath),
  })));
  const onlineByFolderPath = new Map<string, boolean>();
  for (const check of onlineChecks) {
    if (!check.exists.ok) return check.exists;
    onlineByFolderPath.set(check.folderPath, check.exists.value);
  }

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
  for (const row of snapshot.value.rows) {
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
  for (const row of photoSnapshot.value.rows) {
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
    locatedFiles: snapshot.value.rows.length,
    totalPhotos: photoSnapshot.value.totalPhotos,
    locatedPhotos: photoSnapshot.value.rows.length,
    folders,
    locations,
  });
};
