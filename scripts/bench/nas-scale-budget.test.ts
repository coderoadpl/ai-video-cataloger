import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  appError,
  err,
  ok,
  type AppError,
  type CatalogAnalysis,
  type CatalogFile,
  type CatalogFolder,
  type Result,
} from '@core/domain/index.js';
import type {
  DirectoryEntry,
  FileStat,
  FileSystemPort,
  PhotoFolderRecord,
  PhotoRecord,
  PhotoSightingRecord,
} from '@core/server/index.js';

import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { buildApp } from '../../apps/server/src/app.js';
import { createDeps, type AppDeps } from '../../apps/server/src/composition.js';
import { scaledTimeout } from '../../test/helpers/gate-timeout.js';

const BENCH = process.env.AVC_NAS_SCALE_BENCH === '1';

const ONLINE_MOUNT = '/Volumes/test-volume-1';
const OFFLINE_MOUNT = '/Volumes/test-volume-2';
const TOTAL_FOLDERS = 500;
const ONLINE_FOLDERS = 460;
const PARENT_GROUPS = 20;
const NAS_DELAY_MS = 12;
const NAS_HASH_DELAY_MS = 25;
const NAS_WORKER_SLOTS = 4;

const SHAPE = BENCH
  ? { photos: 80_000, videos: 10_000 }
  : { photos: 1_500, videos: 1_000 };

interface NasOpCounts {
  exists: number;
  isFile: number;
  isDirectory: number;
  listDirectory: number;
  stat: number;
  readTextFile: number;
  partialContentHash: number;
  total: number;
}

const emptyCounts = (): NasOpCounts => ({
  exists: 0,
  isFile: 0,
  isDirectory: 0,
  listDirectory: 0,
  stat: 0,
  readTextFile: 0,
  partialContentHash: 0,
  total: 0,
});

interface SimulatedNasState {
  onlineMountAvailable: boolean;
  offlineMountAvailable: boolean;
  readonly groupChildren: Map<string, DirectoryEntry[]>;
  readonly folderFiles: Map<string, DirectoryEntry[]>;
  readonly thumbFiles: Map<string, DirectoryEntry[]>;
  readonly manifests: Map<string, string>;
  readonly fileHashes: Map<string, string>;
  readonly existingDirs: Set<string>;
  readonly existingFiles: Set<string>;
}

const isUnderMount = (targetPath: string, mountRoot: string): boolean =>
  targetPath === mountRoot || targetPath.startsWith(`${mountRoot}/`);

const createNasLatencyFs = (
  baseFs: FileSystemPort,
  state: SimulatedNasState,
): { fs: FileSystemPort; resetCounts: () => void; snapshotCounts: () => NasOpCounts } => {
  let counts = emptyCounts();
  let active = 0;
  const queue: (() => void)[] = [];

  const withSlot = async <T>(delayMs: number, work: () => T): Promise<T> => {
    if (active >= NAS_WORKER_SLOTS) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
      });
    }
    active += 1;
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      return work();
    } finally {
      active -= 1;
      const next = queue.shift();
      if (next !== undefined) next();
    }
  };

  const isSimulated = (targetPath: string): boolean =>
    isUnderMount(targetPath, ONLINE_MOUNT) || isUnderMount(targetPath, OFFLINE_MOUNT);

  const isMounted = (targetPath: string): boolean => {
    if (isUnderMount(targetPath, ONLINE_MOUNT)) return state.onlineMountAvailable;
    if (isUnderMount(targetPath, OFFLINE_MOUNT)) return state.offlineMountAvailable;
    return false;
  };

  const record = (key: keyof Omit<NasOpCounts, 'total'>): void => {
    counts[key] += 1;
    counts.total += 1;
  };

  const wrapped: FileSystemPort = {
    cwd: () => baseFs.cwd(),
    resolve: (value) => baseFs.resolve(value),
    dirname: (value) => baseFs.dirname(value),
    basename: (value) => baseFs.basename(value),
    basenameWithoutExtension: (value) => baseFs.basenameWithoutExtension(value),
    extname: (value) => baseFs.extname(value),
    join: (...segments) => baseFs.join(...segments),
    writeTextFile: (targetPath, content) => baseFs.writeTextFile(targetPath, content),
    ensureDirectory: (targetPath) => baseFs.ensureDirectory(targetPath),
    linkFile: (sourcePath, targetPath) => baseFs.linkFile(sourcePath, targetPath),
    copyFile: (sourcePath, targetPath) => baseFs.copyFile(sourcePath, targetPath),
    renamePath: (sourcePath, targetPath) => baseFs.renamePath(sourcePath, targetPath),
    replaceSqliteDatabase: (sourcePath, targetPath) => baseFs.replaceSqliteDatabase(sourcePath, targetPath),
    syncFile: (targetPath) => baseFs.syncFile(targetPath),
    syncDirectory: (targetPath) => baseFs.syncDirectory(targetPath),
    deleteFile: (targetPath) => baseFs.deleteFile(targetPath),
    deletePath: (targetPath) => baseFs.deletePath(targetPath),
    fullContentHash: (targetPath) => baseFs.fullContentHash(targetPath),
    isWritable: (targetPath) => baseFs.isWritable(targetPath),
    tempDirectory: () => baseFs.tempDirectory(),
    homeDirectory: () => baseFs.homeDirectory(),
    exists: async (targetPath): Promise<Result<boolean, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.exists(targetPath);
      record('exists');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok(false);
        return ok(
          targetPath === ONLINE_MOUNT
          || targetPath === OFFLINE_MOUNT
          || state.existingDirs.has(targetPath)
          || state.existingFiles.has(targetPath),
        );
      });
    },
    isDirectory: async (targetPath): Promise<Result<boolean, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.isDirectory(targetPath);
      record('isDirectory');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok(false);
        return ok(targetPath === ONLINE_MOUNT || state.existingDirs.has(targetPath));
      });
    },
    isFile: async (targetPath): Promise<Result<boolean, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.isFile(targetPath);
      record('isFile');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok(false);
        return ok(state.existingFiles.has(targetPath));
      });
    },
    listDirectory: async (targetPath): Promise<Result<DirectoryEntry[], AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.listDirectory(targetPath);
      record('listDirectory');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok([]);
        return ok(
          state.groupChildren.get(targetPath)
          ?? state.thumbFiles.get(targetPath)
          ?? state.folderFiles.get(targetPath)
          ?? [],
        );
      });
    },
    stat: async (targetPath): Promise<Result<FileStat, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.stat(targetPath);
      record('stat');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath) || !state.existingFiles.has(targetPath)) {
          return err(appError('file_not_found', `missing simulated file: ${targetPath}`));
        }
        return ok({ size: 20_000_000, mtimeMs: 1_700_000_000_000 });
      });
    },
    readTextFile: async (targetPath): Promise<Result<string | null, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.readTextFile(targetPath);
      record('readTextFile');
      return withSlot(NAS_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok(null);
        return ok(state.manifests.get(targetPath) ?? null);
      });
    },
    partialContentHash: async (targetPath): Promise<Result<string | null, AppError>> => {
      if (!isSimulated(targetPath)) return baseFs.partialContentHash(targetPath);
      record('partialContentHash');
      return withSlot(NAS_HASH_DELAY_MS, () => {
        if (!isMounted(targetPath)) return ok(null);
        return ok(state.fileHashes.get(targetPath) ?? null);
      });
    },
  };

  return {
    fs: wrapped,
    resetCounts: () => {
      counts = emptyCounts();
    },
    snapshotCounts: () => ({ ...counts }),
  };
};

const isoAt = (index: number): string => new Date(Date.UTC(2020, 0, 1) + index * 60_000).toISOString();

const folderIdFor = (index: number): string =>
  `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`;

const folderPathFor = (index: number): string => {
  const group = `group-${String(index % PARENT_GROUPS).padStart(2, '0')}`;
  const name = `folder-${String(index).padStart(3, '0')}`;
  const mount = index < ONLINE_FOLDERS ? ONLINE_MOUNT : OFFLINE_MOUNT;
  return `${mount}/${group}/${name}`;
};

const seedNasCatalog = async (home: string): Promise<SimulatedNasState> => {
  const state: SimulatedNasState = {
    onlineMountAvailable: true,
    offlineMountAvailable: false,
    groupChildren: new Map(),
    folderFiles: new Map(),
    thumbFiles: new Map(),
    manifests: new Map(),
    fileHashes: new Map(),
    existingDirs: new Set(),
    existingFiles: new Set(),
  };

  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const seededVideos = await catalog.withBatch(async () => {
    for (let index = 0; index < TOTAL_FOLDERS; index += 1) {
      const folderPath = folderPathFor(index);
      const groupPath = path.dirname(folderPath);
      const folderName = path.basename(folderPath);
      const folder: CatalogFolder = {
        folderId: folderIdFor(index),
        currentPath: folderPath,
        displayName: folderName,
        firstSeenAt: isoAt(0),
        lastSeenAt: isoAt(0),
      };
      const upsertedFolder = await catalog.upsertFolder(folder);
      if (!upsertedFolder.ok) return upsertedFolder;

      if (index < ONLINE_FOLDERS) {
        state.existingDirs.add(groupPath);
        state.existingDirs.add(folderPath);
        const sidecar = `${folderPath}/.ai-video-cataloger`;
        const thumbsDir = `${sidecar}/thumbnails`;
        state.existingDirs.add(sidecar);
        state.existingDirs.add(thumbsDir);
        const manifestPath = `${sidecar}/manifest.json`;
        state.existingFiles.add(manifestPath);
        state.manifests.set(manifestPath, JSON.stringify({ version: 1, folderId: folder.folderId }));

        const siblings = state.groupChildren.get(groupPath) ?? [];
        siblings.push({ name: folderName, path: folderPath, kind: 'directory' });
        state.groupChildren.set(groupPath, siblings);
        state.folderFiles.set(folderPath, []);
        state.thumbFiles.set(thumbsDir, []);
      }
    }

    // Concentrate the newest 200 videos into 8 online folders so a single collection page mirrors real trip browsing.
    for (let index = 0; index < SHAPE.videos; index += 1) {
      const isNewestPage = index >= SHAPE.videos - 200;
      const folderIndex = isNewestPage ? index % 8 : index % ONLINE_FOLDERS;
      const folderPath = folderPathFor(folderIndex);
      const fingerprint = `vid_${String(index).padStart(7, '0')}`;
      const origName = `clip-${String(index).padStart(6, '0')}.mp4`;
      const finalName = `wakacje-trip-${String(index).padStart(6, '0')}.mp4`;
      // Exercise all three real states: unapplied finalName (most), applied rename synced in DB, and 5% stale on-disk rename.
      const isStaleRename = index % 20 === 0;
      const isSyncedRename = !isStaleRename && index % 2 === 1;
      const dbFileName = isSyncedRename ? finalName : origName;
      const onDiskName = isStaleRename || isSyncedRename ? finalName : origName;
      const thumbBase = onDiskName.replace(/\.mp4$/, '');

      const file: CatalogFile = {
        fingerprint,
        folderId: folderIdFor(folderIndex),
        fileName: dbFileName,
        size: 20_000_000,
        durationS: 30,
        width: 1920,
        height: 1080,
        gpsLat: null,
        gpsLon: null,
        processedAt: isoAt(index),
        analyzer: 'harness',
        model: 'harness-1',
        missingAt: null,
        capturedAt: isoAt(index),
        capturedAtSource: 'container',
        gpsSource: null,
        gpsAccuracyM: null,
        gpsIntervalKind: null,
        gpsResolvedAt: null,
        place: null,
      };
      const upsertedFile = await catalog.upsertFile(file);
      if (!upsertedFile.ok) return upsertedFile;

      const analysis: CatalogAnalysis = {
        fingerprint,
        finalName,
        description: `wakacje video ${String(index)}`,
        transcript: '',
        language: 'pl',
        tags: ['wakacje', 'trip'],
      };
      const upsertedAnalysis = await catalog.upsertAnalysis(analysis);
      if (!upsertedAnalysis.ok) return upsertedAnalysis;

      const onDiskPath = `${folderPath}/${onDiskName}`;
      state.existingFiles.add(onDiskPath);
      state.fileHashes.set(onDiskPath, fingerprint);
      state.folderFiles.get(folderPath)?.push({ name: onDiskName, path: onDiskPath, kind: 'file' });

      const thumbsDir = `${folderPath}/.ai-video-cataloger/thumbnails`;
      const fullThumb = `${thumbsDir}/${thumbBase}.jpg`;
      const gridThumb = `${thumbsDir}/${thumbBase}.grid.jpg`;
      state.existingFiles.add(fullThumb);
      state.existingFiles.add(gridThumb);
      state.thumbFiles.get(thumbsDir)?.push(
        { name: `${thumbBase}.jpg`, path: fullThumb, kind: 'file' },
        { name: `${thumbBase}.grid.jpg`, path: gridThumb, kind: 'file' },
      );
    }
    return ok(undefined);
  });
  if (!seededVideos.ok) throw new Error(`seed videos failed: ${seededVideos.error.message}`);
  const flushedCatalog = await catalog.flush();
  if (!flushedCatalog.ok) throw new Error(`catalog flush failed: ${flushedCatalog.error.message}`);
  await catalog.dispose();

  const photos = new SqlitePhotosStore({ homeDirectory: home });
  const photoFolder: PhotoFolderRecord = {
    folderId: 'path-nas-0001',
    currentPath: `${ONLINE_MOUNT}/group-00/photos-root`,
    displayName: 'photos-root',
    firstSeenAt: isoAt(0),
    lastSeenAt: isoAt(0),
    defaultConfigId: null,
  };
  const configId = 'cfg_nas_0001';
  const seededPhotos = await photos.withBatch(async () => {
    const upsertedFolder = await photos.upsertFolder(photoFolder);
    if (!upsertedFolder.ok) return upsertedFolder;
    const upsertedConfig = await photos.upsertAnalysisConfig({
      configId,
      descriptorJson: '{"analyzer":"harness"}',
      label: 'harness',
      now: isoAt(0),
    });
    if (!upsertedConfig.ok) return upsertedConfig;
    for (let index = 0; index < SHAPE.photos; index += 1) {
      const fingerprint = `ph_${index.toString(16).padStart(16, '0')}`;
      const fileName = `shot-${String(index).padStart(6, '0')}.jpg`;
      const photo: PhotoRecord = {
        fingerprint,
        folderId: photoFolder.folderId,
        fileName,
        currentPath: `${photoFolder.currentPath}/${fileName}`,
        ext: 'jpg',
        size: 4_000_000,
        width: 6000,
        height: 4000,
        orientation: 1,
        cameraMake: null,
        cameraModel: null,
        lens: null,
        iso: null,
        fNumber: null,
        exposureTime: null,
        exifRating: null,
        capturedAt: isoAt(index),
        capturedAtSource: 'exif_offset',
        gpsLat: null,
        gpsLon: null,
        gpsSource: null,
        gpsAccuracyM: null,
        gpsIntervalKind: null,
        gpsResolvedAt: null,
        placeName: null,
        placeRegion: null,
        placeCountry: null,
        placeCountryCode: null,
        placeDistanceM: null,
        placeDataset: null,
        discoveredAt: isoAt(index),
        exifReadAt: isoAt(index),
        proxyState: 'done',
        proxyWidth: 2048,
        proxyHeight: 1365,
        thumbState: 'done',
        missingAt: null,
        selectedConfigId: null,
      };
      const upsertedPhoto = await photos.upsertPhoto(photo);
      if (!upsertedPhoto.ok) return upsertedPhoto;
      const sighting: PhotoSightingRecord = {
        fingerprint,
        currentPath: photo.currentPath,
        folderId: photoFolder.folderId,
        size: photo.size,
        mtimeMs: 1_700_000_000_000,
        lastSeenAt: isoAt(index),
      };
      const upsertedSighting = await photos.upsertSighting(sighting);
      if (!upsertedSighting.ok) return upsertedSighting;
    }
    return ok(undefined);
  });
  if (!seededPhotos.ok) throw new Error(`seed photos failed: ${seededPhotos.error.message}`);
  const flushedPhotos = await photos.flush();
  if (!flushedPhotos.ok) throw new Error(`photos flush failed: ${flushedPhotos.error.message}`);
  await photos.dispose();

  return state;
};

let home: string;
let deps: AppDeps;
let honoApp: ReturnType<typeof buildApp>;
let nasState: SimulatedNasState;
let resetCounts: () => void;
let snapshotCounts: () => NasOpCounts;

const timedJson = async (url: string): Promise<{ ms: number; body: unknown; ops: NasOpCounts }> => {
  resetCounts();
  const startedAt = performance.now();
  const response = await honoApp.request(url);
  const body: unknown = await response.json();
  expect(response.status).toBe(200);
  return { ms: performance.now() - startedAt, body, ops: snapshotCounts() };
};

beforeAll(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'avc-nas-budget-'));
  nasState = await seedNasCatalog(home);
  const baseDeps = createDeps({ homeDirectory: home, processName: 'gui', version: 'nas-budget' });
  const wrapped = createNasLatencyFs(baseDeps.fs, nasState);
  resetCounts = wrapped.resetCounts;
  snapshotCounts = wrapped.snapshotCounts;
  deps = { ...baseDeps, fs: wrapped.fs };
  honoApp = buildApp(deps);
}, scaledTimeout(BENCH ? 900_000 : 120_000));

afterAll(async () => {
  await deps.globalCatalog.dispose();
  await deps.photos.dispose();
  await rm(home, { recursive: true, force: true });
});

describe('NAS latency and syscall budgets across 500 folders', () => {
  it('resolves /api/library/facets across 500 NAS folders via parent batching and warm cache', async () => {
    deps.folderProbeCache?.invalidateAll();
    const cold = await timedJson('/api/library/facets');
    const parsed = z.object({
      ok: z.literal(true),
      data: z.object({
        folders: z.array(z.object({ folderId: z.string(), online: z.boolean() })),
        counts: z.object({ offlineFolders: z.number() }),
      }),
    }).parse(cold.body);

    expect(parsed.data.folders).toHaveLength(TOTAL_FOLDERS);
    expect(parsed.data.counts.offlineFolders).toBe(TOTAL_FOLDERS - ONLINE_FOLDERS);
    expect(cold.ops.exists).toBeLessThanOrEqual(4);
    expect(cold.ops.listDirectory).toBeLessThanOrEqual(PARENT_GROUPS);
    expect(cold.ops.isFile).toBe(0);
    expect(cold.ops.total).toBeLessThanOrEqual(PARENT_GROUPS + 4);
    expect(cold.ms).toBeLessThan(scaledTimeout(500));

    const warm = await timedJson('/api/library/facets');
    expect(warm.ops.total).toBe(0);
    expect(warm.ms).toBeLessThan(scaledTimeout(150));

    if (BENCH) {
      console.log(`NAS facets (${String(SHAPE.photos)} photos, ${String(SHAPE.videos)} videos, ${String(TOTAL_FOLDERS)} folders): cold=${cold.ms.toFixed(1)}ms (${String(cold.ops.total)} ops), warm=${warm.ms.toFixed(1)}ms (${String(warm.ops.total)} ops)`);
    }
  }, scaledTimeout(60_000));

  it('serves a 200-video collection page with mixed rename states without per-video isFile storms', async () => {
    deps.folderProbeCache?.invalidateAll();
    const url = '/api/library/collection?sort=captured_desc&media=video&hideUnavailable=false&hidden=exclude&limit=200';
    const cold = await timedJson(url);
    const parsed = z.object({
      ok: z.literal(true),
      data: z.object({
        items: z.array(z.object({
          media: z.literal('video'),
          thumbnailPath: z.string().nullable(),
          gridThumbnailPath: z.string().nullable(),
        })),
      }),
    }).parse(cold.body);

    expect(parsed.data.items).toHaveLength(200);
    expect(parsed.data.items.every((item) => item.thumbnailPath !== null && item.gridThumbnailPath !== null)).toBe(true);
    expect(cold.ops.isFile).toBe(0);
    expect(cold.ops.partialContentHash).toBeLessThanOrEqual(10);
    expect(cold.ops.total).toBeLessThanOrEqual(55);
    expect(cold.ms).toBeLessThan(scaledTimeout(600));

    const warm = await timedJson(url);
    expect(warm.ops.total).toBe(0);
    expect(warm.ms).toBeLessThan(scaledTimeout(150));

    if (BENCH) {
      console.log(`NAS collection video limit=200: cold=${cold.ms.toFixed(1)}ms (${String(cold.ops.total)} ops), warm=${warm.ms.toFixed(1)}ms (${String(warm.ops.total)} ops)`);
    }
  }, scaledTimeout(60_000));

  it('coalesces concurrent cold startup requests (collection + facets) without duplicating NAS probes', async () => {
    deps.folderProbeCache?.invalidateAll();
    resetCounts();
    const startedAt = performance.now();
    const [collectionResponse, facetsResponse] = await Promise.all([
      honoApp.request('/api/library/collection?sort=captured_desc&media=video&hideUnavailable=false&hidden=exclude&limit=200'),
      honoApp.request('/api/library/facets'),
    ]);
    const elapsedMs = performance.now() - startedAt;
    const ops = snapshotCounts();

    expect(collectionResponse.status).toBe(200);
    expect(facetsResponse.status).toBe(200);
    expect(ops.isFile).toBe(0);
    expect(ops.partialContentHash).toBeLessThanOrEqual(10);
    expect(ops.total).toBeLessThanOrEqual(75);
    expect(elapsedMs).toBeLessThan(scaledTimeout(700));
  }, scaledTimeout(60_000));

  it('keeps /api/search thumbnail resolution free of per-video isFile storms', async () => {
    deps.folderProbeCache?.invalidateAll();
    const cold = await timedJson('/api/search?query=wakacje&sort=captured_desc&limit=100&thumbnails=existing');
    const parsed = z.object({
      ok: z.literal(true),
      data: z.object({
        results: z.array(z.object({
          thumbnailPath: z.string().nullable(),
          gridThumbnailPath: z.string().nullable(),
        })),
      }),
    }).parse(cold.body);

    expect(parsed.data.results).toHaveLength(100);
    expect(parsed.data.results.every((entry) => entry.thumbnailPath !== null && entry.gridThumbnailPath !== null)).toBe(true);
    expect(cold.ops.isFile).toBe(0);
    expect(cold.ops.partialContentHash).toBeLessThanOrEqual(5);
    expect(cold.ops.total).toBeLessThanOrEqual(45);
  }, scaledTimeout(60_000));

  it('detects a disconnected NAS mount in 2 mount-root probes immediately after invalidateAll', async () => {
    nasState.onlineMountAvailable = false;
    try {
      deps.folderProbeCache?.invalidateAll();
      const afterUnmount = await timedJson('/api/library/facets');
      const parsed = z.object({
        ok: z.literal(true),
        data: z.object({
          counts: z.object({ offlineFolders: z.number() }),
        }),
      }).parse(afterUnmount.body);

      expect(parsed.data.counts.offlineFolders).toBe(TOTAL_FOLDERS);
      expect(afterUnmount.ops.exists).toBe(2);
      expect(afterUnmount.ops.listDirectory).toBe(0);
      expect(afterUnmount.ops.total).toBe(2);
    } finally {
      nasState.onlineMountAvailable = true;
      deps.folderProbeCache?.invalidateAll();
    }
  }, scaledTimeout(60_000));
});
