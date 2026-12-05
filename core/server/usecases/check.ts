import { appError, ok, type AppError, type Result } from '@core/domain/index.js';

import type { FileSystemPort } from '../ports.js';
import { readFolderMarker } from './folder-identity.js';

export interface CheckDeps {
  fs: FileSystemPort;
}

export interface CheckOutput {
  hasNestedDatabases: boolean;
  nestedPaths: string[];
  ownNestedPaths: string[];
  basePath: string;
  scannedDirectories: number;
}

export const checkNestedDatabases = async (
  deps: CheckDeps,
  input: { folder: string },
): Promise<Result<CheckOutput, AppError>> => {
  const basePath = deps.fs.resolve(input.folder);
  const exists = await deps.fs.exists(basePath);
  if (!exists.ok) return exists;
  if (!exists.value) return { ok: false, error: appError('folder_not_found', `Folder not found: ${basePath}`) };

  const directory = await deps.fs.isDirectory(basePath);
  if (!directory.ok) return directory;
  if (!directory.value) return { ok: false, error: appError('not_a_directory', `Not a directory: ${basePath}`) };

  const accumulator: CheckOutput = {
    hasNestedDatabases: false,
    nestedPaths: [],
    ownNestedPaths: [],
    basePath,
    scannedDirectories: 0,
  };
  const scanned = await scanDirectory(deps.fs, basePath, true, accumulator);
  if (!scanned.ok) return scanned;
  accumulator.hasNestedDatabases = accumulator.nestedPaths.length > 0;
  return ok(accumulator);
};

const OWN_CATALOG_ARTIFACT_NAMES: ReadonlySet<string> = new Set([
  'catalog.db',
  'catalog.db-wal',
  'catalog.db-shm',
  'catalog.db-journal',
  'catalog.ndjson',
  'config.json',
  'artifacts',
  'variants',
  'thumbnails',
]);

const hasOwnCatalogArtifact = async (
  fs: FileSystemPort,
  catalogDirectoryPath: string,
): Promise<Result<boolean, AppError>> => {
  const entries = await fs.listDirectory(catalogDirectoryPath);
  if (!entries.ok) return ok(false);
  return ok(entries.value.some((entry) => OWN_CATALOG_ARTIFACT_NAMES.has(entry.name)));
};

const scanDirectory = async (
  fs: FileSystemPort,
  currentPath: string,
  isRoot: boolean,
  accumulator: CheckOutput,
): Promise<Result<undefined, AppError>> => {
  const entries = await fs.listDirectory(currentPath);
  if (!entries.ok) return ok(undefined);

  for (const entry of entries.value) {
    if (entry.kind !== 'directory') continue;
    if (entry.name === '.ai-video-cataloger') {
      if (isRoot) continue;
      const marker = await readFolderMarker(fs, currentPath);
      if (!marker.ok) return marker;
      if (marker.value !== null) {
        accumulator.ownNestedPaths.push(entry.path);
        continue;
      }
      const ownArtifact = await hasOwnCatalogArtifact(fs, entry.path);
      if (!ownArtifact.ok) return ownArtifact;
      if (ownArtifact.value) accumulator.ownNestedPaths.push(entry.path);
      else accumulator.nestedPaths.push(entry.path);
      continue;
    }
    if (entry.name.startsWith('.')) continue;
    if (entry.name === 'node_modules' || entry.name === '__pycache__') continue;

    accumulator.scannedDirectories += 1;
    const child = await scanDirectory(fs, entry.path, false, accumulator);
    if (!child.ok) return child;
  }

  return ok(undefined);
};
