import { appError, ok, type AppError, type Result } from '@core/domain/index.js';

import { mediaStopReason, type FileSystemPort, type GlobalCatalogStore, type MediaPort, type ThumbnailGeneration } from '../ports.js';
import { FRAME_FILE_NAME_PATTERN } from './artifact-store.js';
import { isNonEmptyFile, isSupportedVideoExtension, artifactPaths, thumbnailArtifactPath, GRID_THUMBNAIL_EDGE } from './shared.js';
import { discoverArtifactRootForWrite } from './artifact-root.js';

export const GRID_THUMBNAIL_GENERATION_VERSION = 1;

export const hasCurrentGridThumbnail = async (
  deps: { fs: FileSystemPort; globalCatalog?: GlobalCatalogStore | undefined },
  outputPath: string,
): Promise<Result<boolean, AppError>> => {
  if (deps.globalCatalog === undefined) return ok(false);
  const candidates = await deps.globalCatalog.listGridThumbnailCandidates([outputPath], GRID_THUMBNAIL_GENERATION_VERSION);
  if (!candidates.ok) return candidates;
  if (candidates.value.length > 0) return ok(false);
  return isNonEmptyFile(deps.fs, outputPath);
};

export interface ThumbnailDeps {
  fs: FileSystemPort;
  media: MediaPort;
}

export interface ThumbnailOutput {
  video: string;
  path: string;
  thumbnailPath: string;
  generated: boolean;
  skipped: boolean;
}

export const storedAnalysisFramePath = async (
  fs: FileSystemPort,
  framesDirectory: string,
): Promise<Result<string | null, AppError>> => {
  const isDirectory = await fs.isDirectory(framesDirectory);
  if (!isDirectory.ok) return isDirectory;
  if (!isDirectory.value) return ok(null);
  const entries = await fs.listDirectory(framesDirectory);
  if (!entries.ok) return entries;
  const framePaths = entries.value
    .filter((entry) => entry.kind === 'file' && FRAME_FILE_NAME_PATTERN.test(entry.name))
    .map((entry) => entry.path)
    .sort();
  return ok(framePaths[0] ?? null);
};

export const generateThumbnail = async (
  deps: ThumbnailDeps,
  input: {
    videoPath: string;
    force: boolean;
    priority?: 'foreground' | 'background' | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<Result<ThumbnailOutput, AppError>> => {
  const videoPath = deps.fs.resolve(input.videoPath);

  if (!isSupportedVideoExtension(deps.fs.extname(videoPath))) {
    return { ok: false, error: appError('invalid_file_type', `Unsupported video file type: ${videoPath}`) };
  }

  const root = await discoverArtifactRootForWrite(deps.fs, deps.fs.dirname(videoPath));
  if (!root.ok) return root;
  const thumbnailPath = thumbnailArtifactPath(deps.fs, root.value, videoPath);

  if (!input.force) {
    const existing = await isNonEmptyFile(deps.fs, thumbnailPath);
    if (!existing.ok) return existing;
    if (existing.value) {
      return ok({
        video: deps.fs.basename(videoPath),
        path: videoPath,
        thumbnailPath,
        generated: false,
        skipped: true,
      });
    }
  }

  const framesDir = artifactPaths(deps.fs, root.value, videoPath, null).framesDir;
  const framePath = await storedAnalysisFramePath(deps.fs, framesDir);
  if (!framePath.ok) return framePath;

  if (framePath.value !== null) {
    const thumbnail = await deps.media.thumbnailFromFrame({
      framePath: framePath.value,
      thumbnailPath,
      width: 128,
      height: 72,
      force: input.force,
      priority: input.priority ?? 'foreground',
      signal: input.signal,
    });
    if (!thumbnail.ok) return { ok: false, error: appError('thumbnail_error', thumbnail.error.message, thumbnail.error) };
    return ok({
      video: deps.fs.basename(videoPath),
      path: videoPath,
      thumbnailPath: thumbnail.value.path,
      generated: thumbnail.value.generated,
      skipped: thumbnail.value.skipped,
    });
  }

  const exists = await deps.fs.exists(videoPath);
  if (!exists.ok) return exists;
  if (!exists.value) return { ok: false, error: appError('file_not_found', `File not found: ${videoPath}`) };

  const file = await deps.fs.isFile(videoPath);
  if (!file.ok) return file;
  if (!file.value) return { ok: false, error: appError('not_a_file', `Not a file: ${videoPath}`) };

  const thumbnail = await deps.media.thumbnail({
    videoPath,
    thumbnailPath,
    seekPercent: 0.25,
    width: 128,
    height: 72,
    force: input.force,
    priority: input.priority ?? 'foreground',
    signal: input.signal,
  });
  if (!thumbnail.ok) return { ok: false, error: appError('thumbnail_error', thumbnail.error.message, thumbnail.error) };

  return ok({
    video: deps.fs.basename(videoPath),
    path: videoPath,
    thumbnailPath: thumbnail.value.path,
    generated: thumbnail.value.generated,
    skipped: thumbnail.value.skipped,
  });
};

export interface GridThumbnailCandidate {
  kind: 'frame' | 'proxy' | 'video' | 'original';
  path: string;
  seekPercent?: number;
}

export const stagedFrameCandidates = async (
  fs: FileSystemPort,
  catalogDirectory: string,
  fingerprint: string,
): Promise<Result<GridThumbnailCandidate[], AppError>> => {
  const framesRoot = fs.join(catalogDirectory, 'artifacts', 'frames', fingerprint);
  const isDirectory = await fs.isDirectory(framesRoot);
  if (!isDirectory.ok) return isDirectory;
  if (!isDirectory.value) return ok([]);
  const keyEntries = await fs.listDirectory(framesRoot);
  if (!keyEntries.ok) return keyEntries;

  let newest: { framePath: string; mtimeMs: number; key: string } | null = null;
  for (const entry of keyEntries.value) {
    if (entry.kind !== 'directory') continue;
    const framePath = await storedAnalysisFramePath(fs, entry.path);
    if (!framePath.ok) return framePath;
    if (framePath.value === null) continue;
    const stat = await fs.stat(framePath.value);
    if (!stat.ok) continue;
    if (
      newest === null
      || stat.value.mtimeMs > newest.mtimeMs
      || (stat.value.mtimeMs === newest.mtimeMs && entry.name > newest.key)
    ) {
      newest = { framePath: framePath.value, mtimeMs: stat.value.mtimeMs, key: entry.name };
    }
  }
  return ok(newest === null ? [] : [{ kind: 'frame', path: newest.framePath }]);
};

export interface EnsureGridThumbnailInput {
  videoPath: string;
  gridThumbnailPath: string;
  projectedFramePath: string | null;
  catalogDirectory: string;
  fingerprint: string | null;
  force: boolean;
  priority?: 'foreground' | 'background' | undefined;
  signal?: AbortSignal | undefined;
}

export const ensureGridThumbnail = async (
  deps: { fs: FileSystemPort; media: MediaPort; globalCatalog?: GlobalCatalogStore | undefined },
  input: EnsureGridThumbnailInput,
): Promise<Result<GridThumbnailOutput, AppError>> => {
  if (!input.force) {
    const cached = await hasCurrentGridThumbnail(deps, input.gridThumbnailPath);
    if (!cached.ok) return cached;
    if (cached.value) return ok({ path: input.gridThumbnailPath, generated: false, skipped: true, source: null });
  }
  const staged: Result<GridThumbnailCandidate[], AppError> = input.fingerprint === null
    ? ok([])
    : await stagedFrameCandidates(deps.fs, input.catalogDirectory, input.fingerprint);
  if (!staged.ok) return staged;
  const candidates: GridThumbnailCandidate[] = [
    ...(input.projectedFramePath === null ? [] : [{ kind: 'frame' as const, path: input.projectedFramePath }]),
    ...staged.value,
    { kind: 'video' as const, path: input.videoPath, seekPercent: 0.25 },
  ];
  return generateGridThumbnail(deps, {
    candidates,
    gridThumbnailPath: input.gridThumbnailPath,
    force: input.force,
    priority: input.priority,
    signal: input.signal,
  });
};

export interface GridThumbnailOutput extends ThumbnailGeneration {
  source: GridThumbnailCandidate['kind'] | null;
}

interface GridThumbnailSelection {
  candidate: GridThumbnailCandidate;
  edge: number;
}

const selectGridThumbnailSource = async (
  deps: { fs: FileSystemPort; media: MediaPort; globalCatalog?: GlobalCatalogStore | undefined },
  candidates: readonly GridThumbnailCandidate[],
  signal: AbortSignal | undefined,
): Promise<Result<GridThumbnailSelection | null, AppError>> => {
  let best: GridThumbnailSelection | null = null;
  let stoppedProbe: Result<never, AppError> | null = null;
  for (const candidate of candidates) {
    const exists = await deps.fs.exists(candidate.path);
    if (!exists.ok) return exists;
    if (!exists.value) continue;
    const probe = await deps.media.probe({ videoPath: candidate.path, signal });
    if (signal?.aborted === true && !probe.ok) return probe;
    if (!probe.ok) {
      if (mediaStopReason(probe.error) !== null) stoppedProbe ??= probe;
      continue;
    }
    const { width, height } = probe.value;
    const edge = width === null || height === null
      ? GRID_THUMBNAIL_EDGE
      : Math.min(GRID_THUMBNAIL_EDGE, width, height);
    if (edge === GRID_THUMBNAIL_EDGE) return ok({ candidate, edge });
    if (best === null || edge > best.edge) best = { candidate, edge };
  }
  return best === null && stoppedProbe !== null ? stoppedProbe : ok(best);
};

export const generateGridThumbnail = async (
  deps: { fs: FileSystemPort; media: MediaPort; globalCatalog?: GlobalCatalogStore | undefined },
  input: {
    candidates: readonly GridThumbnailCandidate[];
    gridThumbnailPath: string;
    force: boolean;
    priority?: 'foreground' | 'background' | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<Result<GridThumbnailOutput, AppError>> => {
  if (!input.force) {
    const cached = await hasCurrentGridThumbnail(deps, input.gridThumbnailPath);
    if (!cached.ok) return cached;
    if (cached.value) return ok({ path: input.gridThumbnailPath, generated: false, skipped: true, source: null });
  }
  const selection = await selectGridThumbnailSource(deps, input.candidates, input.signal);
  if (!selection.ok) return selection;

  if (selection.value === null) {
    const existing = await deps.fs.exists(input.gridThumbnailPath);
    if (!existing.ok) return existing;
    if (existing.value) {
      const removed = await deps.fs.deleteFile(input.gridThumbnailPath);
      if (!removed.ok) return removed;
    }
    return ok({ path: input.gridThumbnailPath, generated: false, skipped: true, source: null });
  }

  const { candidate: winner, edge } = selection.value;
  const isPrimary = input.candidates[0] === winner;
  const forceThis = input.force || !isPrimary || deps.globalCatalog !== undefined;

  const thumbnail = winner.kind === 'video'
    ? await deps.media.thumbnail({
      videoPath: winner.path,
      thumbnailPath: input.gridThumbnailPath,
      seekPercent: winner.seekPercent ?? 0.25,
      width: edge,
      height: edge,
      force: forceThis,
      fit: 'cover',
      priority: input.priority,
      signal: input.signal,
    })
    : await deps.media.thumbnailFromFrame({
      framePath: winner.path,
      thumbnailPath: input.gridThumbnailPath,
      width: edge,
      height: edge,
      force: forceThis,
      fit: 'cover',
      priority: input.priority,
      signal: input.signal,
    });
  if (!thumbnail.ok) return { ok: false, error: appError('thumbnail_error', thumbnail.error.message, thumbnail.error) };
  if (deps.globalCatalog !== undefined) {
    const stored = await deps.globalCatalog.recordGridThumbnail({
      outputPath: input.gridThumbnailPath, generationVersion: GRID_THUMBNAIL_GENERATION_VERSION,
      sourcePath: winner.path, sourceKind: winner.kind, primary: isPrimary,
    });
    if (!stored.ok) return stored;
  }
  return ok({ ...thumbnail.value, source: winner.kind });
};
