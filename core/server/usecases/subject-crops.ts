import { appError, faceCropFileName, ok, type AppError, type FaceObsIdParts, type Result, type SubjectKind } from '@core/domain/index.js';

import type { FileSystemPort, GlobalCatalogStore } from '../ports.js';

const CROP_DIRECTORY: Record<SubjectKind, string> = { face: 'faces', pet: 'pets' };

export interface SubjectCropDeps {
  fs: FileSystemPort;
  globalCatalog: GlobalCatalogStore;
}

export const reanchorFaceCropPath = (currentCatalogDir: string, stored: string): string => {
  if (stored.startsWith(currentCatalogDir)) return stored;
  const marker = '/.ai-video-cataloger/';
  const markerIndex = stored.indexOf(marker);
  if (markerIndex === -1) return stored;
  const suffix = stored.slice(markerIndex + marker.length);
  return `${currentCatalogDir}/${suffix}`;
};

const cropRoot = (deps: SubjectCropDeps, kind: SubjectKind): string =>
  deps.fs.join(deps.fs.dirname(deps.globalCatalog.databasePath()), CROP_DIRECTORY[kind], 'obs');

export const isCropOfKind = (deps: SubjectCropDeps, kind: SubjectKind, stored: string): boolean =>
  reanchorFaceCropPath(deps.fs.dirname(deps.globalCatalog.databasePath()), stored).startsWith(`${cropRoot(deps, kind)}/`);

export const prepareObservationCropPath = async (
  deps: SubjectCropDeps,
  kind: SubjectKind,
  parts: FaceObsIdParts,
): Promise<Result<string, AppError>> => {
  const directory = deps.fs.join(cropRoot(deps, kind), parts.fingerprint);
  const ensured = await deps.fs.ensureDirectory(directory);
  if (!ensured.ok) return ensured;
  return ok(deps.fs.join(directory, faceCropFileName(parts)));
};

export const deleteCropPaths = async (fs: FileSystemPort, cropPaths: readonly string[]): Promise<Result<number, AppError>> => {
  let deleted = 0;
  for (const cropPath of cropPaths) {
    const result = await fs.deleteFile(cropPath);
    if (!result.ok) return result;
    deleted += 1;
  }
  return ok(deleted);
};

export const appliedFailure = (
  error: AppError,
  phase: 'durability' | 'cleanup',
  cleanup?: { cropPathsDeleted: number; cropPathsPending: number },
): Result<never, AppError> => ({
  ok: false,
  error: appError(error.code, error.message, { applied: true, phase, ...cleanup }),
});

export const cleanupObservationCrops = async (
  deps: SubjectCropDeps,
  cropPaths: readonly string[],
): Promise<Result<number, AppError>> => {
  const currentCatalogDir = deps.fs.dirname(deps.globalCatalog.databasePath());
  let count = 0;
  for (const cropPath of cropPaths) {
    const deleted = await deleteCropPaths(deps.fs, [reanchorFaceCropPath(currentCatalogDir, cropPath)]);
    if (!deleted.ok) return appliedFailure(deleted.error, 'cleanup', { cropPathsDeleted: count, cropPathsPending: cropPaths.length - count });
    count += deleted.value;
    const completed = await deps.globalCatalog.completeFaceCropCleanup(cropPath);
    if (!completed.ok) return appliedFailure(completed.error, 'cleanup', { cropPathsDeleted: count, cropPathsPending: cropPaths.length - count + 1 });
  }
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  return ok(count);
};
