import { describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@core/domain/sha256.js';
import {
  appError,
  defaultGeminiNativeProvider,
  ok,
  photoFingerprintFromSha256,
  type AppError,
  type Result,
} from '@core/domain/index.js';
import type { JobExecutionContext, JobProgress } from '../ports.js';

import {
  FakeExifPort,
  FakePhotoMediaPort,
  InMemoryAnalyzer,
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFaceEngine,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
  InMemorySpendLedger,
} from '../../../test/server/usecases/test-fakes.js';
import {
  enqueuePhotoGridThumbs,
  enqueuePhotoProcess,
  enqueuePhotoProxies,
  enqueuePhotoScan,
  PHOTO_PROXY_CONCURRENCY,
  photosDetail,
  photosFolderTree,
  photosForget,
  photosList,
  photosSearch,
  photosStatus,
  photosTree,
  photosTreeFolder,
  photosVariantsDelete,
  photosVariantsFolderDefault,
  photosVariantsList,
  photosVariantsSelect,
  resolvePhotoAnalyzerOptions,
  runPhotoGridThumbsPass,
  runPhotoProcess,
  runPhotoProxiesPass,
  runPhotoScan,
  type PhotosDeps,
} from './photos.js';

class VanishingFileSystem extends InMemoryFileSystem {
  readonly vanishOnList = new Set<string>();

  override async listDirectory(value: string): ReturnType<InMemoryFileSystem['listDirectory']> {
    if (!this.vanishOnList.has(value)) return super.listDirectory(value);
    await this.deletePath(value);
    return ok([]);
  }
}

const buildDeps = (fs: InMemoryFileSystem = new InMemoryFileSystem('/work')): {
  deps: PhotosDeps;
  fs: InMemoryFileSystem;
  photos: InMemoryPhotosStore;
  exif: FakeExifPort;
  jobs: InMemoryJobs;
  photoMedia: FakePhotoMediaPort;
  media: InMemoryMedia;
  config: InMemoryConfig;
  analyzer: InMemoryAnalyzer;
  spendLedger: InMemorySpendLedger;
  downloads: InMemoryDownloads;
  globalCatalog: InMemoryGlobalCatalogStore;
} => {
  const photos = new InMemoryPhotosStore();
  const exif = new FakeExifPort();
  const jobs = new InMemoryJobs();
  const photoMedia = new FakePhotoMediaPort(fs);
  const media = new InMemoryMedia(fs);
  const config = new InMemoryConfig();
  const analyzer = new InMemoryAnalyzer();
  const spendLedger = new InMemorySpendLedger();
  const downloads = new InMemoryDownloads();
  const faceEngine = new InMemoryFaceEngine();
  const globalCatalog = new InMemoryGlobalCatalogStore();
  return {
    deps: { photos, fs, exif, jobs, photoMedia, media, config, analyzer, spendLedger, downloads, faceEngine, globalCatalog },
    fs,
    photos,
    exif,
    jobs,
    photoMedia,
    media,
    config,
    analyzer,
    spendLedger,
    downloads,
    globalCatalog,
  };
};

const fingerprintOf = (content: string): string => photoFingerprintFromSha256(sha256Hex(content));

const seedPhoto = async (photos: InMemoryPhotosStore, fingerprint: string, currentPath: string): Promise<void> => {
  const now = '2026-01-01T00:00:00.000Z';
  await photos.upsertFolder({
    folderId: 'folder-1',
    currentPath: '/work/photos',
    displayName: 'photos',
    firstSeenAt: now,
    lastSeenAt: now,
    defaultConfigId: null,
  });
  await photos.upsertPhoto({
    fingerprint,
    folderId: 'folder-1',
    fileName: currentPath.split('/').pop() ?? currentPath,
    currentPath,
    ext: 'jpg',
    size: 1,
    width: null,
    height: null,
    orientation: null,
    cameraMake: null,
    cameraModel: null,
    lens: null,
    iso: null,
    fNumber: null,
    exposureTime: null,
    exifRating: null,
    capturedAt: now,
    capturedAtSource: 'file_mtime',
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
    discoveredAt: now,
    exifReadAt: null,
    proxyState: 'pending',
    proxyWidth: null,
    proxyHeight: null,
    thumbState: 'pending',
    missingAt: null,
    selectedConfigId: null,
  });
  await photos.upsertSighting({
    fingerprint,
    currentPath,
    folderId: 'folder-1',
    size: 1,
    mtimeMs: 1,
    lastSeenAt: now,
  });
};

const seedAnalysisReadyPhoto = async (photos: InMemoryPhotosStore, fingerprint: string, currentPath: string): Promise<void> => {
  const now = '2026-01-01T00:00:00.000Z';
  await photos.upsertFolder({
    folderId: 'folder-1',
    currentPath: '/work/photos',
    displayName: 'photos',
    firstSeenAt: now,
    lastSeenAt: now,
    defaultConfigId: null,
  });
  await photos.upsertPhoto({
    fingerprint,
    folderId: 'folder-1',
    fileName: currentPath.split('/').pop() ?? currentPath,
    currentPath,
    ext: 'jpg',
    size: 1,
    width: null,
    height: null,
    orientation: null,
    cameraMake: null,
    cameraModel: null,
    lens: null,
    iso: null,
    fNumber: null,
    exposureTime: null,
    exifRating: null,
    capturedAt: now,
    capturedAtSource: 'file_mtime',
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
    discoveredAt: now,
    exifReadAt: now,
    proxyState: 'done',
    proxyWidth: 100,
    proxyHeight: 100,
    thumbState: 'done',
    missingAt: null,
    selectedConfigId: null,
  });
  await photos.upsertSighting({
    fingerprint,
    currentPath,
    folderId: 'folder-1',
    size: 1,
    mtimeMs: 1,
    lastSeenAt: now,
  });
};

const expectSightingsIntact = async (deps: PhotosDeps, contents: readonly string[]): Promise<void> => {
  for (const content of contents) {
    const fingerprint = fingerprintOf(content);
    const sightings = await deps.photos.listSightings(fingerprint);
    expect(sightings.ok && sightings.value).toHaveLength(1);
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.missingAt).toBeNull();
  }
};

const recordingProgress = (events: JobProgress[]): JobExecutionContext => ({
  signal: new AbortController().signal,
  reportProgress: (progress: JobProgress): Promise<Result<void, AppError>> => {
    events.push(progress);
    return Promise.resolve(ok(undefined));
  },
});

describe('runPhotoScan', () => {
  it('indexes new photos, deriving captured-at from file mtime when there is no EXIF', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    fs.addFile('/work/photos/b.jpg', { content: 'photo-b-bytes', mtimeMs: 2000, size: 13 });
    fs.addFile('/work/photos/notes.txt', { content: 'not a photo' });
    fs.addFile('/work/photos/._a.jpg', { content: 'apple double' });

    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      media: 'photo',
      filesTotal: 2,
      photosNew: 2,
      pathsSeen: 2,
      exifRead: 0,
      exifFailed: 2,
    });

    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ photos: 2, paths: 2 });
    expect(status.ok && status.value.durability).toEqual({ degraded: false, pendingWrites: false, lastErrorCode: null });
  });

  it('continues after a content hash read error and reports the failed file', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/corrupt.jpg', { content: 'corrupt' });
    fs.addFile('/work/photos/good.jpg', { content: 'good' });
    const fullContentHash = fs.fullContentHash.bind(fs);
    fs.fullContentHash = (filePath) => filePath === '/work/photos/corrupt.jpg'
      ? Promise.resolve({ ok: false, error: appError('read_error', 'Failed to hash corrupt entry') })
      : fullContentHash(filePath);
    const events: JobProgress[] = [];

    const result = await runPhotoScan(deps, { root: '/work/photos' }, recordingProgress(events));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      filesTotal: 2,
      photosNew: 1,
      pathsSeen: 1,
      readFailed: 1,
    });
    const run = photos.runs.get(result.value.runId);
    expect(run).toMatchObject({ filesDone: 1, filesFailed: 1 });
    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ photos: 1, paths: 1 });
    expect(events).toContainEqual(expect.objectContaining({
      step: 'photo-file-skipped',
      data: expect.objectContaining({ path: '/work/photos/corrupt.jpg', reason: 'read_failed' }),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      step: 'photo-run-summary',
      data: expect.objectContaining({ readFailed: 1 }),
    }));
  });

  it('skips the AppleDouble prefix, dotfiles, wrong extensions, and the catalog directory', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/.hidden.jpg', { content: 'hidden' });
    fs.addFile('/work/photos/notes.txt', { content: 'notes' });
    fs.addFile('/work/photos/.ai-video-cataloger/db.jpg', { content: 'internal' });

    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.filesTotal).toBe(1);
  });

  it('skips the video-analysis artifact directories (frames, transcripts, summaries) at every depth', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/frames/gotowanie/frame-001.jpg', { content: 'frame-1' });
    fs.addFile('/work/photos/frames/gotowanie/frame-002.jpg', { content: 'frame-2' });
    fs.addFile('/work/photos/transcripts/gotowanie.jpg', { content: 'not-really-but-named-like-one' });
    fs.addFile('/work/photos/summaries/gotowanie.jpg', { content: 'also-not-really' });
    fs.addFile('/work/photos/sub/frames/clip/frame-001.jpg', { content: 'nested-frame' });

    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.filesTotal).toBe(1);
    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ photos: 1, paths: 1 });
  });

  it('purges photos.db entries that were previously indexed under an artifact directory once the scanner skips it', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await seedPhoto(photos, fingerprintOf('junk-frame'), '/work/photos/frames/gotowanie/frame-001.jpg');
    fs.addFile('/work/photos/frames/gotowanie/frame-001.jpg', { content: 'junk-frame' });

    const before = await photosStatus(deps, {});
    expect(before.ok && before.value.counts).toMatchObject({ photos: 1, paths: 1 });

    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    const after = await photosStatus(deps, {});
    expect(after.ok && after.value.counts).toMatchObject({ photos: 1, paths: 1 });
    const junkPhoto = await deps.photos.getPhoto(fingerprintOf('junk-frame'));
    expect(junkPhoto.ok && junkPhoto.value).toBe(null);
  });

  it('re-scan fast path skips re-hashing an unchanged file', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    await runPhotoScan(deps, { root: '/work/photos' });
    const afterFirst = photos.photoRows.size;

    const second = await runPhotoScan(deps, { root: '/work/photos' });

    expect(second.ok).toBe(true);
    expect(second.ok && second.value.skippedUnchanged).toBe(1);
    expect(second.ok && second.value.photosNew).toBe(0);
    expect(photos.photoRows.size).toBe(afterFirst);
  });

  it('re-attaches the same fingerprint after a rename, reconciling the old sighting away', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deleteFile('/work/photos/a.jpg');
    fs.addFile('/work/photos/renamed.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.photosNew).toBe(0);

    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ photos: 1, paths: 1 });

    const fingerprint = fingerprintOf('photo-a-bytes');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.currentPath).toBe('/work/photos/renamed.jpg');
  });

  it('records a duplicate copy as a second sighting of the same photo, owner unchanged', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.addFile('/work/photos/copy-of-a.jpg', { content: 'photo-a-bytes', mtimeMs: 1000, size: 13 });
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.photosNew).toBe(0);
    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ photos: 1, paths: 2, duplicates: 1 });

    const fingerprint = fingerprintOf('photo-a-bytes');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.currentPath).toBe('/work/photos/a.jpg');
  });

  it('resolves an NFD path input to the same folder id as its NFC form', async () => {
    const { deps, fs, photos } = buildDeps();
    const nfc = '/work/photos-é';
    const nfd = '/work/photos-é';
    fs.addFile(`${nfc}/a.jpg`, { content: 'a' });

    await runPhotoScan(deps, { root: nfc });
    const nfcFolderId = [...photos.folders.values()][0]?.folderId;

    const other = new InMemoryFileSystem('/work');
    other.addFile(`${nfd}/b.jpg`, { content: 'b' });
    await runPhotoScan({ ...deps, fs: other }, { root: nfd });
    const nfdFolderId = [...photos.folders.values()].find((folder) => folder.currentPath === nfc)?.folderId;

    expect(nfdFolderId).toBe(nfcFolderId);
  });

  it('reports a warning step and falls through to file_mtime when EXIF reading fails', async () => {
    const { deps, fs, exif } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a', mtimeMs: 5000 });
    exif.setResult('/work/photos/a.jpg', { code: 'read_error', message: 'boom' });

    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.exifFailed).toBe(1);
    const fingerprint = fingerprintOf('a');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.capturedAtSource).toBe('file_mtime');
  });

  it('marks a photo missing when its only sighting disappears from the scanned root', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deleteFile('/work/photos/a.jpg');
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.missingMarked).toBe(1);
    const fingerprint = fingerprintOf('a');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.missingAt).not.toBeNull();
  });

  it('re-points the owner to a surviving sighting when only the owner path disappears', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a', mtimeMs: 1 });
    fs.addFile('/work/photos/copy-of-a.jpg', { content: 'a', mtimeMs: 1 });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deleteFile('/work/photos/a.jpg');
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.missingMarked).toBe(0);
    const fingerprint = fingerprintOf('a');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.currentPath).toBe('/work/photos/copy-of-a.jpg');
    expect(photo.ok && photo.value?.missingAt).toBeNull();
  });

  it('replaces the sighting and marks the superseded photo missing when a file is edited in place', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'original-bytes', mtimeMs: 1000, size: 14 });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.addFile('/work/photos/a.jpg', { content: 'edited-bytes', mtimeMs: 2000, size: 12 });
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.photosNew).toBe(1);

    const status = await photosStatus(deps, { root: '/work/photos' });
    expect(status.ok && status.value.counts).toMatchObject({ paths: 1, missing: 1 });

    const edited = await deps.photos.getPhoto(fingerprintOf('edited-bytes'));
    expect(edited.ok && edited.value?.currentPath).toBe('/work/photos/a.jpg');
    expect(edited.ok && edited.value?.missingAt).toBeNull();

    const superseded = await deps.photos.getPhoto(fingerprintOf('original-bytes'));
    expect(superseded.ok && superseded.value?.missingAt).not.toBeNull();
  });

  it('does not delete sightings under a subtree that fails to list', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/locked/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.markUnreadable('/work/photos/locked');
    const events: JobProgress[] = [];
    const result = await runPhotoScan(deps, { root: '/work/photos' }, recordingProgress(events));

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.missingMarked).toBe(0);
    expect(result.ok && result.value.folderReadErrors).toBe(1);

    const fingerprintB = fingerprintOf('b');
    const photoB = await deps.photos.getPhoto(fingerprintB);
    expect(photoB.ok && photoB.value?.missingAt).toBeNull();
    const sightings = await deps.photos.listSightings(fingerprintB);
    expect(sightings.ok && sightings.value).toHaveLength(1);

    expect(events.some((event) => event.step === 'photo-folder-skipped' && event.data?.path === '/work/photos/locked')).toBe(true);
  });

  it('fails folder_not_found and keeps every sighting when the root disappeared before the job ran', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deletePath('/work/photos');
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('folder_not_found');
    await expectSightingsIntact(deps, ['a']);
  });

  it('fails target_offline and keeps every sighting when a volume root is an unmounted empty stub', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/Volumes/test-volume-1/DCIM/a.jpg', { content: 'a' });
    fs.addFile('/Volumes/test-volume-1/DCIM/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/Volumes/test-volume-1/DCIM' });

    await fs.deletePath('/Volumes/test-volume-1');
    fs.addDirectory('/Volumes/test-volume-1/DCIM');
    fs.markVolumeUnmounted('/Volumes/test-volume-1');
    const events: JobProgress[] = [];
    const result = await runPhotoScan(deps, { root: '/Volumes/test-volume-1/DCIM' }, recordingProgress(events));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('target_offline');
    expect(events).toHaveLength(0);
    await expectSightingsIntact(deps, ['a', 'b']);
  });

  it('fails target_offline without reconciling when the volume unmounts during the scan', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/Volumes/test-volume-1/a.jpg', { content: 'a' });
    fs.addFile('/Volumes/test-volume-1/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/Volumes/test-volume-1' });

    fs.addFile('/Volumes/test-volume-1/c.jpg', { content: 'c' });
    await fs.deleteFile('/Volumes/test-volume-1/b.jpg');
    const unmountOnFirstFile: JobExecutionContext = {
      signal: new AbortController().signal,
      reportProgress: (progress) => {
        if (progress.step === 'photo-file') fs.markVolumeUnmounted('/Volumes/test-volume-1');
        return Promise.resolve(ok(undefined));
      },
    };
    const result = await runPhotoScan(deps, { root: '/Volumes/test-volume-1' }, unmountOnFirstFile);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('target_offline');
    await expectSightingsIntact(deps, ['a', 'b']);
  });

  it('treats a subfolder that vanishes between listing its parent and listing itself as unreadable', async () => {
    const fs = new VanishingFileSystem('/work');
    const { deps } = buildDeps(fs);
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/trip/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.vanishOnList.add('/work/photos/trip');
    const events: JobProgress[] = [];
    const result = await runPhotoScan(deps, { root: '/work/photos' }, recordingProgress(events));

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.folderReadErrors).toBe(1);
    expect(result.ok && result.value.missingMarked).toBe(0);
    expect(events.some((event) => event.step === 'photo-folder-skipped' && event.data?.path === '/work/photos/trip')).toBe(true);
    await expectSightingsIntact(deps, ['a', 'b']);
  });

  it('keeps reconciling a genuinely empty subfolder that is still on disk', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/trip/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deleteFile('/work/photos/trip/b.jpg');
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok && result.value).toMatchObject({ folderReadErrors: 0, missingMarked: 1, reconcileSkipped: null });
  });

  it('skips the reconcile pass when a root with sightings yields no candidate at all', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    await fs.deletePath('/work/photos');
    fs.addDirectory('/work/photos');
    const events: JobProgress[] = [];
    const result = await runPhotoScan(deps, { root: '/work/photos' }, recordingProgress(events));

    expect(result.ok && result.value).toMatchObject({ missingMarked: 0, reconcileSkipped: 'no_candidates' });
    expect(events.find((event) => event.step === 'photo-reconcile-skipped')?.data).toEqual({
      root: '/work/photos',
      reason: 'no_candidates',
      sightings: 2,
      vanished: 2,
    });
    await expectSightingsIntact(deps, ['a', 'b']);
  });

  it('skips the reconcile pass on a mass disappearance while some folders fail to read', async () => {
    const { deps, fs } = buildDeps();
    for (const name of ['a', 'b', 'c', 'e']) fs.addFile(`/work/photos/${name}.jpg`, { content: name });
    fs.addFile('/work/photos/locked/d.jpg', { content: 'd' });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.markUnreadable('/work/photos/locked');
    for (const name of ['b', 'c', 'e']) await fs.deleteFile(`/work/photos/${name}.jpg`);
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok && result.value).toMatchObject({
      folderReadErrors: 1,
      missingMarked: 0,
      reconcileSkipped: 'mass_disappearance',
    });
    await expectSightingsIntact(deps, ['a', 'b', 'c', 'd', 'e']);
  });

  it('still reconciles a minority disappearance while some folders fail to read', async () => {
    const { deps, fs } = buildDeps();
    for (const name of ['a', 'b', 'c', 'e']) fs.addFile(`/work/photos/${name}.jpg`, { content: name });
    fs.addFile('/work/photos/locked/d.jpg', { content: 'd' });
    await runPhotoScan(deps, { root: '/work/photos' });

    fs.markUnreadable('/work/photos/locked');
    await fs.deleteFile('/work/photos/b.jpg');
    const result = await runPhotoScan(deps, { root: '/work/photos' });

    expect(result.ok && result.value).toMatchObject({ folderReadErrors: 1, missingMarked: 1, reconcileSkipped: null });
  });

  it('aborts between batches and reports the cancellation as processing_error', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    const controller = new AbortController();
    controller.abort();

    const result = await runPhotoScan(deps, { root: '/work/photos' }, {
      signal: controller.signal,
      reportProgress: () => Promise.resolve({ ok: true, value: undefined }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('processing_error');
  });
});

describe('enqueuePhotoScan', () => {
  it('rejects a missing root before enqueueing a job', async () => {
    const { deps } = buildDeps();
    const result = await enqueuePhotoScan(deps, { root: '/work/missing' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('folder_not_found');
  });

  it('rejects a root on an unmounted volume as target_offline before enqueueing a job', async () => {
    const { deps, fs, jobs } = buildDeps();
    fs.addDirectory('/Volumes/test-volume-1');
    fs.markVolumeUnmounted('/Volumes/test-volume-1');
    const result = await enqueuePhotoScan(deps, { root: '/Volumes/test-volume-1' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('target_offline');
    const listed = await jobs.list();
    expect(listed.ok && listed.value).toHaveLength(0);
  });

  it('rejects a file root as not_a_directory', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/a.jpg', { content: 'a' });
    const result = await enqueuePhotoScan(deps, { root: '/work/a.jpg' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('not_a_directory');
  });

  it('enqueues and completes a scan job', async () => {
    const { deps, fs, jobs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    const enqueued = await enqueuePhotoScan(deps, { root: '/work/photos' });
    expect(enqueued.ok).toBe(true);
    if (!enqueued.ok) return;
    const record = await jobs.get(enqueued.value.jobId);
    expect(record.ok && record.value?.status).toBe('completed');
  });
});

describe('photosForget', () => {
  it('deletes every photo under a root with no surviving sightings elsewhere', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const forgotten = await photosForget(deps, { root: '/work/photos' });

    expect(forgotten.ok).toBe(true);
    expect(forgotten.ok && forgotten.value).toMatchObject({ pathsRemoved: 2, photosDeleted: 2, photosRepointed: 0 });
    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts.photos).toBe(0);
  });

  it('re-points the owner instead of deleting when a sighting survives outside the forgotten root', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a', mtimeMs: 1 });
    await runPhotoScan(deps, { root: '/work/photos' });
    fs.addFile('/work/backup/a.jpg', { content: 'a', mtimeMs: 1 });
    await runPhotoScan(deps, { root: '/work/backup' });

    const forgotten = await photosForget(deps, { root: '/work/photos' });

    expect(forgotten.ok).toBe(true);
    expect(forgotten.ok && forgotten.value).toMatchObject({ pathsRemoved: 1, photosDeleted: 0, photosRepointed: 1 });
    const fingerprint = fingerprintOf('a');
    const photo = await deps.photos.getPhoto(fingerprint);
    expect(photo.ok && photo.value?.currentPath).toBe('/work/backup/a.jpg');
  });

  it('deletes proxy and thumbnail artifacts for a deleted fingerprint, and keeps a surviving fingerprint\'s artifacts', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprintA = fingerprintOf('a');
    const fingerprintB = fingerprintOf('b');
    await fs.deleteFile(`/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintB}.jpg`);

    const forgotten = await photosForget(deps, { root: '/work/photos' });

    expect(forgotten.ok).toBe(true);
    if (!forgotten.ok) return;
    expect(forgotten.value.artifactPaths.sort()).toEqual([
      `/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprintA}.jpg`,
      `/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprintB}.jpg`,
      `/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintA}.jpg`,
      `/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintA}.grid.jpg`,
      `/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintB}.grid.jpg`,
    ].sort());
  });

  it('removes the forgotten root from reveal authorization roots', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const before = await deps.photos.listRoots();
    expect(before.ok && before.value.map((entry) => entry.root)).toContain('/work/photos');

    await photosForget(deps, { root: '/work/photos' });

    const after = await deps.photos.listRoots();
    expect(after.ok && after.value.map((entry) => entry.root)).not.toContain('/work/photos');
  });
});

describe('runPhotoProxiesPass', () => {
  it('is idempotent: a second non-force run skips the present artifacts and never calls the port again; force reprocesses', async () => {
    const { deps, fs, photoMedia } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });
    expect(photoMedia.calls.length).toBe(2);

    const second = await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    expect(second.ok).toBe(true);
    expect(second.ok && second.value).toMatchObject({ candidates: 2, generated: 0, skippedExisting: 2, failed: 0 });
    expect(photoMedia.calls.length).toBe(2);

    const forced = await runPhotoProxiesPass(deps, { root: '/work/photos', force: true });
    expect(forced.ok).toBe(true);
    expect(forced.ok && forced.value).toMatchObject({ candidates: 2, generated: 2, skippedExisting: 0 });
    expect(photoMedia.calls.length).toBe(4);
  });

  it('regenerates a proxy whose artifact file disappeared even though the row still says done', async () => {
    const { deps, fs, photoMedia } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');
    const deleted = await fs.deleteFile(`/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprint}.jpg`);
    expect(deleted.ok).toBe(true);

    const pass = await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });

    expect(pass.ok && pass.value).toMatchObject({ candidates: 1, generated: 1, skippedExisting: 0 });
    expect(photoMedia.calls.length).toBe(2);
    const restored = await fs.exists(`/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprint}.jpg`);
    expect(restored.ok && restored.value).toBe(true);
  });

  it('marks a per-candidate port failure with the failing code, without failing the whole pass', async () => {
    const { deps, photos, photoMedia } = buildDeps();
    await seedPhoto(photos, fingerprintOf('a'), '/work/photos/a.jpg');
    await seedPhoto(photos, fingerprintOf('b'), '/work/photos/b.jpg');
    photoMedia.failFor('/work/photos/a.jpg');

    const pass = await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    expect(pass.ok).toBe(true);
    expect(pass.ok && pass.value).toMatchObject({ candidates: 2, generated: 1, failed: 1 });

    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ proxied: 1, proxyFailed: 1 });
  });

  it('checkpoints every fifty generated proxies so a crash cannot cost a whole store batch of decodes', async () => {
    const { deps, photos } = buildDeps();
    for (let index = 0; index < 120; index += 1) {
      await seedPhoto(photos, `ph_${String(index).padStart(16, '0')}`, `/work/photos/${String(index)}.jpg`);
    }
    photos.checkpointCount = 0;

    const pass = await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });

    expect(pass.ok && pass.value.generated).toBe(120);
    expect(photos.checkpointCount).toBe(2);
  });

  it('records a thumb-step failure as a completed proxy with a null thumb', async () => {
    const { deps, photos, photoMedia } = buildDeps();
    await seedPhoto(photos, fingerprintOf('a'), '/work/photos/a.jpg');
    photoMedia.outcomeFor('/work/photos/a.jpg', { thumbWidth: null, thumbHeight: null });

    const pass = await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    expect(pass.ok && pass.value).toMatchObject({ candidates: 1, generated: 1, thumbFailed: 1, failed: 0 });

    const status = await photosStatus(deps, {});
    expect(status.ok && status.value.counts).toMatchObject({ proxied: 1, proxyFailed: 0 });
  });
});

describe('runPhotoGridThumbsPass', () => {
  it('walks the proxies directory and ensures a grid sibling for every fingerprint found', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const pass = await runPhotoGridThumbsPass(deps, { force: true });

    expect(pass.ok && pass.value).toMatchObject({ media: 'photo', candidates: 2, generated: 2, skipped: 0, failed: 0 });
    await expect(fs.exists(`/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintOf('a')}.grid.jpg`)).resolves.toEqual({
      ok: true,
      value: true,
    });
  });

  it('is a no-op without force once the grid sibling already exists, and regenerates with force', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const noop = await runPhotoGridThumbsPass(deps, { force: false });
    expect(noop.ok && noop.value).toMatchObject({ generated: 0, skipped: 1 });

    const forced = await runPhotoGridThumbsPass(deps, { force: true });
    expect(forced.ok && forced.value.generated).toBe(1);
  });

  it('skips existing .grid.jpg files on disk when force is false even without a matching grid_thumbnail_state path', async () => {
    const { deps, fs, media } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');
    fs.addFile(`/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprint}.grid.jpg`, { content: 'existing-grid' });
    const generate = vi.spyOn(media, 'thumbnailFromFrame');

    const pass = await runPhotoGridThumbsPass(deps, { force: false });

    expect(pass).toMatchObject({ ok: true, value: { candidates: 1, generated: 0, skipped: 1, failed: 0 } });
    expect(generate).not.toHaveBeenCalled();
  });

  it('regenerates an empty .grid.jpg found in the directory listing', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const gridPath = `/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprintOf('a')}.grid.jpg`;
    fs.addFile(gridPath, { size: 0 });

    const pass = await runPhotoGridThumbsPass(deps, { force: false });

    expect(pass).toMatchObject({ ok: true, value: { candidates: 1, generated: 1, skipped: 0, failed: 0 } });
    expect(await fs.stat(gridPath)).toMatchObject({ ok: true, value: { size: 9 } });
  });

  it('reports a cancellation instead of a failed photo when the last grid thumb is aborted', async () => {
    const { deps, fs, media } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const controller = new AbortController();
    vi.spyOn(media, 'thumbnailFromFrame').mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ ok: false, error: appError('processing_error', 'ffmpeg was cancelled') });
    });

    const pass = await runPhotoGridThumbsPass(deps, { force: true }, {
      signal: controller.signal,
      reportProgress: () => Promise.resolve(ok(undefined)),
    });

    expect(pass).toMatchObject({ ok: false, error: { message: 'Job cancelled' } });
  });

  it('reports zero candidates when no proxies exist yet, instead of an error', async () => {
    const { deps } = buildDeps();

    const pass = await runPhotoGridThumbsPass(deps, { force: false });

    expect(pass).toMatchObject({ ok: true, value: { candidates: 0, generated: 0, skipped: 0, failed: 0 } });
  });

  it('records a per-fingerprint media failure without failing the whole pass', async () => {
    const { deps, fs, media } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    media.failFromFrame = true;

    const pass = await runPhotoGridThumbsPass(deps, { force: true });

    expect(pass.ok && pass.value).toMatchObject({ candidates: 1, generated: 0, failed: 1 });
  });

  it('repairs a grid thumb from the original photo when the proxy is a degenerate sub-512 source', async () => {
    const { deps, fs, media } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    const fingerprint = fingerprintOf('a');
    const proxyPath = `/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprint}.jpg`;
    media.dimensions.set(proxyPath, { width: 128, height: 70 });
    media.dimensions.set('/work/photos/a.jpg', { width: 4000, height: 3000 });

    const pass = await runPhotoGridThumbsPass(deps, { force: true });

    expect(pass.ok && pass.value).toMatchObject({ candidates: 1, generated: 1, skipped: 0, failed: 0 });
    expect(media.thumbnailFromFrameInputs.at(-1)).toEqual(
      expect.objectContaining({ framePath: '/work/photos/a.jpg' }),
    );
  });

  it('generates a native-resolution grid thumb from a sub-512 proxy when the original is unreachable and caches it', async () => {
    const { deps, fs, media } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });
    const fingerprint = fingerprintOf('a');
    const proxyPath = `/home/.ai-video-cataloger/photo-artifacts/proxies/${fingerprint}.jpg`;
    const gridPath = `/home/.ai-video-cataloger/photo-artifacts/thumbs/${fingerprint}.grid.jpg`;
    media.dimensions.set(proxyPath, { width: 128, height: 70 });
    await fs.deleteFile('/work/photos/a.jpg');

    const pass = await runPhotoGridThumbsPass(deps, { force: true });

    expect(pass.ok && pass.value).toMatchObject({ candidates: 1, generated: 1, skipped: 0, failed: 0 });
    await expect(fs.exists(gridPath)).resolves.toEqual({ ok: true, value: true });
    expect(media.thumbnailFromFrameInputs.at(-1)).toMatchObject({
      framePath: proxyPath, width: 70, height: 70, fit: 'cover',
    });
    const probe = vi.spyOn(media, 'probe');
    const generate = vi.spyOn(media, 'thumbnailFromFrame');
    await expect(runPhotoGridThumbsPass(deps, { force: false })).resolves.toMatchObject({
      ok: true, value: { generated: 0, skipped: 1, failed: 0 },
    });
    expect(probe).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('enqueuePhotoGridThumbs', () => {
  it('enqueues and completes a photo_grid_thumbs job', async () => {
    const { deps, jobs, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    await runPhotoProxiesPass(deps, { root: '/work/photos', force: false });

    const enqueued = await enqueuePhotoGridThumbs(deps, { force: false });
    expect(enqueued.ok).toBe(true);
    if (!enqueued.ok) return;
    const record = await jobs.get(enqueued.value.jobId);
    expect(record).toMatchObject({ ok: true, value: { status: 'completed', kind: 'photo_grid_thumbs' } });
  });
});

describe('cancelling the proxies pass', () => {
  it.each([1, 20])('stops inside the last batch when the run is cancelled at photo %i of 20', async (cancelledPhoto) => {
    const { deps, fs, photoMedia, media } = buildDeps();
    for (let index = 0; index < 20; index += 1) fs.addFile(`/work/photos/${String(index)}.jpg`, { content: String(index) });
    await runPhotoScan(deps, { root: '/work/photos' });
    const proxiesBefore = photoMedia.calls.length;
    const controller = new AbortController();
    let started = 0;
    vi.spyOn(media, 'thumbnailFromFrame').mockImplementation(() => {
      started += 1;
      if (started === cancelledPhoto) controller.abort();
      return Promise.resolve(controller.signal.aborted
        ? { ok: false, error: appError('processing_error', 'FFmpeg was cancelled') }
        : ok({ path: '/thumb.jpg', generated: true, skipped: false }));
    });

    const pass = await runPhotoProxiesPass(deps, { root: '/work/photos', force: true }, {
      signal: controller.signal,
      reportProgress: () => Promise.resolve(ok(undefined)),
    });

    expect(pass).toMatchObject({ ok: false, error: { message: 'Job cancelled' } });
    expect(photoMedia.calls.length - proxiesBefore).toBeLessThan(cancelledPhoto + PHOTO_PROXY_CONCURRENCY);
  });
});

describe('photos scan auto-chains proxies', () => {
  it('folds a successful chained proxies pass into the scan summary', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/b.jpg', { content: 'b' });

    const result = await runPhotoScan(deps, { root: '/work/photos' });
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.proxies).toEqual({
      ran: true,
      generated: 2,
      skippedExisting: 0,
      failed: 0,
      skippedReason: null,
    });
  });

  it('folds a failed chained proxies pass as skippedReason "failed" without failing the scan', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    photos.listProxyCandidates = () => Promise.resolve({ ok: false, error: appError('internal', 'boom') });

    const result = await runPhotoScan(deps, { root: '/work/photos' });
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.proxies).toMatchObject({ ran: false, skippedReason: 'failed' });
  });
});

describe('enqueuePhotoProxies', () => {
  it('rejects a missing root before enqueueing a job', async () => {
    const { deps } = buildDeps();
    const result = await enqueuePhotoProxies(deps, { root: '/work/missing', force: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('folder_not_found');
  });

  it('enqueues and completes a proxies job', async () => {
    const { deps, fs, jobs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    const enqueued = await enqueuePhotoProxies(deps, { root: '/work/photos', force: false });
    expect(enqueued.ok).toBe(true);
    if (!enqueued.ok) return;
    const record = await jobs.get(enqueued.value.jobId);
    expect(record.ok && record.value?.status).toBe('completed');
  });
});

describe('photosFolderTree, photosTreeFolder', () => {
  it('groups counts by exact directory across roots, including nested folders', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/trip/b.jpg', { content: 'b' });
    fs.addFile('/work/photos/trip/c.jpg', { content: 'c' });
    fs.addFile('/other/photos/d.jpg', { content: 'd' });
    await runPhotoScan(deps, { root: '/work/photos' });
    await runPhotoScan(deps, { root: '/other/photos' });

    const tree = await photosFolderTree(deps);
    expect(tree.ok).toBe(true);
    if (!tree.ok) return;
    expect(tree.value.photoTotal).toBe(4);
    expect(tree.value.analysedTotal).toBe(0);
    expect(tree.value.folders).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/work/photos', root: '/work/photos', relativePath: '', depth: 0, photoCount: 1 }),
      expect.objectContaining({ path: '/work/photos/trip', root: '/work/photos', relativePath: 'trip', depth: 1, photoCount: 2 }),
      expect.objectContaining({ path: '/other/photos', root: '/other/photos', relativePath: '', depth: 0, photoCount: 1 }),
    ]));
  });

  it('counts and lists a duplicate fingerprint once in each folder where it is sighted', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'same-photo' });
    fs.addFile('/work/photos/trip/a-copy.jpg', { content: 'same-photo' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const tree = await photosFolderTree(deps);
    expect(tree.ok && tree.value.folders).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/work/photos', photoCount: 1 }),
      expect.objectContaining({ path: '/work/photos/trip', photoCount: 1 }),
    ]));

    const rootContents = await photosTreeFolder(deps, { folder: '/work/photos' });
    const tripContents = await photosTreeFolder(deps, { folder: '/work/photos/trip' });
    expect(rootContents.ok && rootContents.value.items).toHaveLength(1);
    expect(tripContents.ok && tripContents.value.items).toHaveLength(1);
  });

  it('marks a folder analysedCount once its photos have an analysis recorded', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/trip/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('b');
    await photos.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'harness · claude-code · en', now: '2026-01-01T00:00:00.000Z' });
    await photos.recordPhotoAnalysis({
      fingerprint,
      configId: 'cfg_aaaaaaaaaaaa',
      description: 'd',
      scene: 's',
      quality: 'q',
      language: 'en',
      analyzer: 'harness',
      model: 'claude-code',
      batchSize: 1,
      usageJson: null,
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const tree = await photosFolderTree(deps);
    expect(tree.ok && tree.value.analysedTotal).toBe(1);
    expect(tree.ok && tree.value.folders).toEqual([
      expect.objectContaining({ path: '/work/photos/trip', analysedCount: 1 }),
    ]);
  });

  it('folder contents returns only photos directly inside that folder, not descendants', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    fs.addFile('/work/photos/trip/b.jpg', { content: 'b' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const rootContents = await photosTreeFolder(deps, { folder: '/work/photos' });
    expect(rootContents.ok).toBe(true);
    expect(rootContents.ok && rootContents.value.items.map((item) => item.fingerprint)).toEqual([fingerprintOf('a')]);

    const subContents = await photosTreeFolder(deps, { folder: '/work/photos/trip' });
    expect(subContents.ok && subContents.value.items.map((item) => item.fingerprint)).toEqual([fingerprintOf('b')]);
    expect(subContents.ok && subContents.value.items[0]?.gridThumbPath).toBeDefined();
  });

  it('folder contents for an unknown folder returns an empty list', async () => {
    const { deps } = buildDeps();
    const contents = await photosTreeFolder(deps, { folder: '/work/nowhere' });
    expect(contents.ok && contents.value.items).toEqual([]);
  });
});

describe('photosTree, photosList, photosDetail', () => {
  it('tree lists scanned roots, list pages photos with artifact paths, detail composes proxy/thumb paths', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');

    const tree = await photosTree(deps);
    expect(tree.ok && tree.value.roots).toEqual([
      expect.objectContaining({ root: '/work/photos', photos: 1 }),
    ]);

    const list = await photosList(deps, { offset: 0, limit: 10 });
    expect(list.ok).toBe(true);
    const listedItem = list.ok ? list.value.items[0] : undefined;
    expect(listedItem?.fingerprint).toBe(fingerprint);
    expect(listedItem?.proxyPath).toContain(fingerprint);
    expect(listedItem?.gridThumbPath).toContain(fingerprint);

    const detail = await photosDetail(deps, { fingerprint });
    expect(detail.ok && detail.value?.proxyPath).toContain(fingerprint);
    expect(detail.ok && detail.value?.ownerPath).toBe('/work/photos/a.jpg');
    expect(detail.ok && detail.value?.gridThumbPath).toContain(fingerprint);

    const missing = await photosDetail(deps, { fingerprint: 'ph_ffffffffffffffff' });
    expect(missing.ok && missing.value).toBeNull();
  });

  it('detail composes the resolved analysis when a variant exists (P4)', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');
    await photos.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'harness · claude-code · en', now: '2026-01-01T00:00:00.000Z' });
    await photos.recordPhotoAnalysis({
      fingerprint,
      configId: 'cfg_aaaaaaaaaaaa',
      description: 'a red bicycle',
      scene: 'urban',
      quality: 'good',
      language: 'en',
      analyzer: 'harness',
      model: 'claude-code',
      batchSize: 1,
      usageJson: null,
      tags: ['bicycle'],
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const detail = await photosDetail(deps, { fingerprint });
    expect(detail.ok && detail.value?.analysis).toEqual({
      configId: 'cfg_aaaaaaaaaaaa',
      label: 'harness · claude-code · en',
      description: 'a red bicycle',
      scene: 'urban',
      quality: 'good',
      tags: ['bicycle'],
      batchSize: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      variantCount: 1,
      explicit: false,
    });
  });

  it('detail lists the people detected in the photo, the way video detail does', async () => {
    const { deps, fs, globalCatalog } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');
    await globalCatalog.upsertPerson({
      personId: 'person-1',
      displayName: 'Person One',
      kind: 'face',
      createdAt: '2026-01-01T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.1),
      exemplarCount: 1,
    });
    await globalCatalog.upsertFaceObservation({
      obsId: `${fingerprint}:face:1:1`,
      fingerprint,
      kind: 'face',
      frameTsS: null,
      bbox: { x: 0, y: 0, width: 10, height: 10 },
      embedding: Array.from({ length: 128 }, () => 0.1),
      quality: 0.9,
      personId: 'person-1',
      cropPath: null,
      media: 'photo',
    });

    const detail = await photosDetail(deps, { fingerprint });

    expect(detail.ok && detail.value?.people).toEqual([{ personId: 'person-1', kind: 'face', displayName: 'Person One', fallbackIndex: 0 }]);
  });

  it('detail reports no people for a photo nobody was detected in', async () => {
    const { deps, fs } = buildDeps();
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });

    const detail = await photosDetail(deps, { fingerprint: fingerprintOf('a') });

    expect(detail.ok && detail.value?.people).toEqual([]);
  });
});


describe('photosSearch (P4)', () => {
  it('reuses the video sanitizer (validation on empty query, quoted phrase intact), expands tag terms and composes thumb/proxy paths only when done', async () => {
    const { deps, fs, photos } = buildDeps();
    fs.addFile('/work/photos/vacation.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');

    const empty = await photosSearch(deps, { query: '', limit: 50, offset: 0 });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe('validation');

    const byFileName = await photosSearch(deps, { query: 'vacation', limit: 50, offset: 0 });
    expect(byFileName.ok).toBe(true);
    if (byFileName.ok) {
      expect(byFileName.value.results.map((row) => row.fingerprint)).toEqual([fingerprint]);
      expect(byFileName.value.results[0]?.thumbPath).toContain(fingerprint);
      expect(byFileName.value.results[0]?.proxyPath).toContain(fingerprint);
    }

    await photos.setProxyOutcome({ fingerprint, proxyState: 'failed', proxyWidth: null, proxyHeight: null, thumbState: 'failed' });
    const afterFailure = await photosSearch(deps, { query: 'vacation', limit: 50, offset: 0 });
    expect(afterFailure.ok && afterFailure.value.results[0]?.thumbPath).toBeNull();
    expect(afterFailure.ok && afterFailure.value.results[0]?.proxyPath).toBeNull();

    photos.photoTagAliases.set('bike', 'bicycle');
    await photos.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await photos.recordPhotoAnalysis({
      fingerprint,
      configId: 'cfg_aaaaaaaaaaaa',
      description: 'a red bicycle',
      scene: 'urban',
      quality: 'good',
      language: 'en',
      analyzer: 'harness',
      model: 'claude-code',
      batchSize: 1,
      usageJson: null,
      tags: ['bicycle'],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await photosSearch(deps, { query: 'bike', limit: 50, offset: 0 });
    expect(photos.lastSearchInput?.match).toContain('bicycle');

    const phrase = await photosSearch(deps, { query: '"red bicycle"', limit: 50, offset: 0 });
    expect(phrase.ok).toBe(true);
    expect(photos.lastSearchInput?.match).toBe('"red bicycle"');
  });
});

describe('photos variants use cases (P5)', () => {
  const seedTwoVariants = async (deps: PhotosDeps, photos: InMemoryPhotosStore, fs: InMemoryFileSystem): Promise<string> => {
    fs.addFile('/work/photos/a.jpg', { content: 'a' });
    await runPhotoScan(deps, { root: '/work/photos' });
    const fingerprint = fingerprintOf('a');
    await photos.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await photos.recordPhotoAnalysis({
      fingerprint, configId: 'cfg_aaaaaaaaaaaa', description: 'alpha', scene: 'urban', quality: 'good',
      language: 'en', analyzer: 'harness', model: 'claude-code', batchSize: 1, usageJson: null, tags: [], createdAt: '2026-01-01T00:00:00.000Z',
    });
    await photos.upsertAnalysisConfig({ configId: 'cfg_bbbbbbbbbbbb', descriptorJson: '{}', label: 'B', now: '2026-01-02T00:00:00.000Z' });
    await photos.recordPhotoAnalysis({
      fingerprint, configId: 'cfg_bbbbbbbbbbbb', description: 'beta', scene: 'urban', quality: 'good',
      language: 'en', analyzer: 'harness', model: 'claude-code', batchSize: 1, usageJson: null, tags: [], createdAt: '2026-01-02T00:00:00.000Z',
    });
    return fingerprint;
  };

  it('lists variants ordered newest-first with selected/explicit flags, and 404s an unknown fingerprint', async () => {
    const { deps, fs, photos } = buildDeps();
    const fingerprint = await seedTwoVariants(deps, photos, fs);

    const listed = await photosVariantsList(deps, { fingerprint });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.variants.map((variant) => variant.configId)).toEqual(['cfg_bbbbbbbbbbbb', 'cfg_aaaaaaaaaaaa']);
      expect(listed.value.selectedConfigId).toBe('cfg_bbbbbbbbbbbb');
    }

    const missing = await photosVariantsList(deps, { fingerprint: 'ph_ffffffffffffffff' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('file_not_found');
  });

  it('select rejects an unknown variant with variant_not_found, accepts null to clear', async () => {
    const { deps, fs, photos } = buildDeps();
    const fingerprint = await seedTwoVariants(deps, photos, fs);

    const unknown = await photosVariantsSelect(deps, { fingerprint, configId: 'cfg_ffffffffffff' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('variant_not_found');

    const selected = await photosVariantsSelect(deps, { fingerprint, configId: 'cfg_aaaaaaaaaaaa' });
    expect(selected.ok).toBe(true);
    const afterSelect = await photosVariantsList(deps, { fingerprint });
    expect(afterSelect.ok && afterSelect.value.selectedConfigId).toBe('cfg_aaaaaaaaaaaa');

    const cleared = await photosVariantsSelect(deps, { fingerprint, configId: null });
    expect(cleared.ok).toBe(true);
    const afterClear = await photosVariantsList(deps, { fingerprint });
    expect(afterClear.ok && afterClear.value.selectedConfigId).toBe('cfg_bbbbbbbbbbbb');
  });

  it('delete of the last variant leaves detail.analysis null, and 404s an unknown variant', async () => {
    const { deps, fs, photos } = buildDeps();
    const fingerprint = await seedTwoVariants(deps, photos, fs);

    const unknownVariant = await photosVariantsDelete(deps, { fingerprint, configId: 'cfg_ffffffffffff' });
    expect(unknownVariant.ok).toBe(false);
    if (!unknownVariant.ok) expect(unknownVariant.error.code).toBe('variant_not_found');

    const firstDelete = await photosVariantsDelete(deps, { fingerprint, configId: 'cfg_bbbbbbbbbbbb' });
    expect(firstDelete.ok && firstDelete.value.selectedConfigId).toBe('cfg_aaaaaaaaaaaa');

    const lastDelete = await photosVariantsDelete(deps, { fingerprint, configId: 'cfg_aaaaaaaaaaaa' });
    expect(lastDelete.ok && lastDelete.value.selectedConfigId).toBeNull();

    const detail = await photosDetail(deps, { fingerprint });
    expect(detail.ok && detail.value?.analysis).toBeNull();
  });

  it('folder-default re-materializes non-explicit photos in that folder', async () => {
    const { deps, fs, photos } = buildDeps();
    const fingerprint = await seedTwoVariants(deps, photos, fs);
    const folderDefaulted = await photosVariantsFolderDefault(deps, { folderId: `${fingerprint.length > 0 ? 'path-work-photos' : ''}`, configId: 'cfg_aaaaaaaaaaaa' });
    expect(folderDefaulted.ok).toBe(false);
    if (!folderDefaulted.ok) expect(folderDefaulted.error.code).toBe('folder_not_found');

    const photoRecord = await photos.getPhoto(fingerprint);
    const realFolderId = photoRecord.ok ? photoRecord.value?.folderId ?? '' : '';
    const applied = await photosVariantsFolderDefault(deps, { folderId: realFolderId, configId: 'cfg_aaaaaaaaaaaa' });
    expect(applied.ok).toBe(true);
    const listed = await photosVariantsList(deps, { fingerprint });
    expect(listed.ok && listed.value.selectedConfigId).toBe('cfg_aaaaaaaaaaaa');
  });
});

describe('resolvePhotoAnalyzerOptions', () => {
  it('defaults to the legacy claude harness provider and resolves an explicit provider from config', async () => {
    const { deps, config } = buildDeps();

    const defaulted = await resolvePhotoAnalyzerOptions(deps, '/work/photos');
    expect(defaulted.ok && defaulted.value.provider.family).toBe('harness');
    expect(defaulted.ok && defaulted.value.uiLanguage).toBe('en');

    await config.set({ kind: 'home' }, 'ui_language', 'pl');
    await config.set({ kind: 'folder', folder: '/work/photos' }, 'analyzer_provider', JSON.stringify({
      family: 'api', providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'openai', model: 'gpt-5.5', maxImageDetail: 'high',
    }));
    const resolved = await resolvePhotoAnalyzerOptions(deps, '/work/photos');
    expect(resolved.ok && resolved.value.provider).toMatchObject({ family: 'api', providerId: 'openai' });
    expect(resolved.ok && resolved.value.uiLanguage).toBe('pl');
  });
});

describe('runPhotoProcess', () => {
  it('retries a single-photo parse-shape failure once and records only the successful analysis', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [
      { kind: 'ok', rawResponse: '[{"index":1}]' },
      undefined,
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 1 });

    expect(result.ok && result.value).toMatchObject({ analysed: 1, failed: 0, splitRetries: 0 });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);
    expect([...photos.analyses.values()]).toEqual([
      expect.objectContaining({ fingerprint: 'ph_0000000000000001' }),
    ]);
    expect(photos.analysisErrors.size).toBe(0);
  });

  it('persists the intact parse-shape message after a single-photo retry also fails to parse', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [
      { kind: 'ok', rawResponse: '[{"index":1}]' },
      { kind: 'ok', rawResponse: '[{"index":1}]' },
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 1 });

    expect(result.ok && result.value).toMatchObject({ analysed: 0, failed: 1, splitRetries: 0 });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);
    expect(photos.analyses.size).toBe(0);
    expect([...photos.analysisErrors.values()]).toEqual([
      expect.objectContaining({
        fingerprint: 'ph_0000000000000001',
        code: 'processing_error',
        message: 'Photo batch response did not match the expected element shape',
      }),
    ]);
  });

  it('uses only one single-photo retry when an analyzer failure is followed by a parse failure', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [
      { kind: 'error', error: appError('processing_error', 'Local AI transient failure') },
      { kind: 'ok', rawResponse: '[{"index":1}]' },
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 1 });

    expect(result.ok && result.value).toMatchObject({ analysed: 0, failed: 1, splitRetries: 0 });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);
    expect([...photos.analysisErrors.values()]).toEqual([
      expect.objectContaining({ message: 'Photo batch response did not match the expected element shape' }),
    ]);
  });

  it('does not retry or persist a parse failure after cancellation', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [{ kind: 'ok', rawResponse: '[{"index":1}]' }];
    const controller = new AbortController();

    const result = await runPhotoProcess(
      deps,
      { root: '/work/photos', force: false, batchSize: 1 },
      {
        signal: controller.signal,
        reportProgress: (progress): Promise<Result<void, AppError>> => {
          if (progress.step === 'photo-analysis-batch-started') controller.abort();
          return Promise.resolve(ok(undefined));
        },
      },
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error' } });
    expect(analyzer.analyzePhotosCalls).toHaveLength(1);
    expect(photos.analysisErrors.size).toBe(0);
  });

  it('splits a multi-photo parse-shape failure and analyzes each half independently', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000002', '/work/photos/b.jpg');
    analyzer.photoCallScripts = [
      { kind: 'ok', rawResponse: '[{"index":1}]' },
      undefined,
      undefined,
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 2 });

    expect(result.ok && result.value).toMatchObject({ analysed: 2, failed: 0, splitRetries: 2 });
    expect(analyzer.analyzePhotosCalls.map((call) => call.items.length)).toEqual([2, 1, 1]);
    expect([...photos.analyses.values()].map((analysis) => analysis.batchSize)).toEqual([1, 1]);
    expect(photos.analysisErrors.size).toBe(0);
  });

  it('retries one retryable single-photo processing failure once and records only the successful analysis', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [
      { kind: 'error', error: appError('processing_error', 'Local AI transient failure') },
      undefined,
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 1 });

    expect(result.ok && result.value).toMatchObject({ analysed: 1, failed: 0, splitRetries: 0 });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);
    expect([...photos.analyses.values()].some((analysis) => analysis.fingerprint === 'ph_0000000000000001')).toBe(true);
    expect(photos.analysisErrors.size).toBe(0);
  });

  it('persists an exhausted single-photo retry and emits the unchanged failure event', async () => {
    const { deps, photos, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    analyzer.photoCallScripts = [
      { kind: 'error', error: appError('processing_error', 'Local AI transient failure') },
      { kind: 'error', error: appError('processing_error', 'Local AI retry exhausted') },
    ];
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(
      deps,
      { root: '/work/photos', force: false, batchSize: 1 },
      recordingProgress(events),
    );

    expect(result.ok && result.value).toMatchObject({ analysed: 0, failed: 1, splitRetries: 0 });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);
    expect(photos.analyses.size).toBe(0);
    expect([...photos.analysisErrors.values()]).toEqual([
      expect.objectContaining({
        fingerprint: 'ph_0000000000000001',
        code: 'processing_error',
        message: 'Local AI retry exhausted',
      }),
    ]);
    expect(events).toContainEqual(expect.objectContaining({
      step: 'photo-analysis-failed',
      data: expect.objectContaining({ fingerprint: 'ph_0000000000000001', code: 'processing_error' }),
    }));
  });

  it('splits a malformed batch, records actual batch_size provenance, and completes ok (P4)', async () => {
    const { deps, photos, analyzer } = buildDeps();
    for (let index = 1; index <= 4; index += 1) {
      await seedAnalysisReadyPhoto(photos, `ph_${String(index).padStart(16, '0')}`, `/work/photos/${String(index)}.jpg`);
    }
    analyzer.photoCallScripts = [
      { kind: 'ok', rawResponse: 'not an array' },
      { kind: 'ok', rawResponse: 'not an array' },
      undefined,
      { kind: 'ok', rawResponse: 'not an array' },
      { kind: 'ok', rawResponse: 'not an array' },
      undefined,
    ];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 4 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidates).toBe(4);
    expect(result.value.analysed).toBe(3);
    expect(result.value.failed).toBe(1);
    expect(result.value.splitRetries).toBe(4);
    const rowSizes = [...photos.analyses.values()].map((row) => row.batchSize).sort((left, right) => left - right);
    expect(rowSizes).not.toContain(4);
    expect(rowSizes.filter((size) => size === 1)).toHaveLength(1);
  });

  it('checkpoints the store after every analyzer batch so a crash loses at most one batch of paid analysis', async () => {
    const { deps, photos } = buildDeps();
    for (let index = 1; index <= 5; index += 1) {
      await seedAnalysisReadyPhoto(photos, `ph_${String(index).padStart(16, '0')}`, `/work/photos/${String(index)}.jpg`);
    }
    photos.checkpointCount = 0;

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: 2 });

    expect(result.ok && result.value.analysed).toBe(5);
    expect(photos.checkpointCount).toBe(3);
  });

  it('runs idempotently: a second run of the same config sees zero candidates, force overwrites, a different config adds a variant (P5)', async () => {
    const { deps, photos, config } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');

    const first = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.candidates).toBe(1);
    expect(first.value.analysed).toBe(1);
    const firstConfigId = first.value.configId;

    const second = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.candidates).toBe(0);
    expect(second.value.skippedExisting).toBe(1);
    expect(second.value.configId).toBe(firstConfigId);

    const forced = await runPhotoProcess(deps, { root: '/work/photos', force: true, batchSize: null });
    expect(forced.ok).toBe(true);
    if (!forced.ok) return;
    expect(forced.value.candidates).toBe(1);
    expect(forced.value.analysed).toBe(1);
    expect([...photos.analyses.values()].filter((row) => row.configId === firstConfigId)).toHaveLength(1);

    await config.set({ kind: 'folder', folder: '/work/photos' }, 'analyzer_provider', JSON.stringify({
      family: 'api', providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'openai', model: 'gpt-5.5', maxImageDetail: 'high',
    }));
    const differentProvider = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(differentProvider.ok).toBe(true);
    if (!differentProvider.ok) return;
    expect(differentProvider.value.configId).not.toBe(firstConfigId);
    expect(differentProvider.value.candidates).toBe(1);
    expect([...photos.analyses.values()].filter((row) => row.configId === firstConfigId)).toHaveLength(1);
    expect([...photos.analyses.values()].filter((row) => row.configId === differentProvider.value.configId)).toHaveLength(1);
  });

  it('reprocesses photo auto output and tag languages after the UI language changes', async () => {
    const { deps, photos, config, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await config.set({ kind: 'home' }, 'ui_language', 'en');

    const english = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    await config.set({ kind: 'home' }, 'ui_language', 'pl');
    const polish = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });

    expect(english.ok && polish.ok && polish.value.configId).toBe(english.ok ? english.value.configId : '');
    expect(polish.ok && polish.value.candidates).toBe(1);
    expect(analyzer.analyzePhotosCalls.map((entry) => entry.uiLanguage)).toEqual(['en', 'pl']);
  });

  it('reprocesses photos when only tag_language is auto and keeps explicit languages satisfied', async () => {
    const { deps, photos, config, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await config.set({ kind: 'folder', folder: '/work/photos' }, 'output_language', 'en');
    await config.set({ kind: 'folder', folder: '/work/photos' }, 'tag_language', 'auto');
    await config.set({ kind: 'home' }, 'ui_language', 'en');
    await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    await config.set({ kind: 'home' }, 'ui_language', 'pl');
    await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(analyzer.analyzePhotosCalls).toHaveLength(2);

    await config.set({ kind: 'folder', folder: '/work/photos' }, 'tag_language', 'pl');
    await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    await config.set({ kind: 'home' }, 'ui_language', 'en');
    await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(analyzer.analyzePhotosCalls).toHaveLength(3);
  });

  it('pauses when the monthly Gemini budget is exceeded, keeping already recorded rows and reporting budget_cap_reached (P6)', async () => {
    const { deps, photos, config, analyzer, spendLedger } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000002', '/work/photos/b.jpg');
    await config.set({ kind: 'folder', folder: '/work/photos' }, 'analyzer_provider', JSON.stringify(defaultGeminiNativeProvider()));
    await config.set({ kind: 'home' }, 'gemini_monthly_budget_usd', '1');
    const currentMonth = new Date().toISOString().slice(0, 7);
    spendLedger.entries.push({
      kind: 'estimate',
      provider: 'gemini',
      model: 'gemini-3.6-flash',
      pricingMode: 'interactive',
      promptTokens: 1_000_000,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      billedOutputTokens: 0,
      totalTokens: 1_000_000,
      inputPerMillionUsd: 10,
      outputPerMillionUsd: 0,
      estimatedCostUsd: 10,
      schemaVersion: 1,
      recordedAt: new Date().toISOString(),
      month: currentMonth,
      providerId: 'gemini',
      videoPath: '/work/photos/prior.jpg',
      runId: 'prior-run',
    });
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null }, recordingProgress(events));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('drive_run_aborted');
    expect(events.some((event) => event.step === 'budget_cap_reached')).toBe(true);
    expect(analyzer.analyzePhotosCalls).toHaveLength(0);
    expect(photos.analyses.size).toBe(0);
  });

  it('does not pause under the budget cap or when unset', async () => {
    const { deps, photos, config } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await config.set({ kind: 'home' }, 'gemini_monthly_budget_usd', '1000');

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });

    expect(result.ok).toBe(true);
  });

  it('fails with internal when a budget is set but no spend ledger dependency is available', async () => {
    const { fs, photos, jobs, photoMedia, media, exif, config, analyzer } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await config.set({ kind: 'home' }, 'gemini_monthly_budget_usd', '1');
    const deps = { fs, photos, jobs, photoMedia, media, exif, config, analyzer };

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });

    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('analyzes exactly the requested fingerprint when fingerprints scope the request, leaving the sibling photo untouched (W56 Q4b)', async () => {
    const { deps, photos } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000002', '/work/photos/b.jpg');

    const result = await runPhotoProcess(deps, {
      root: '/work/photos', force: false, batchSize: null, fingerprints: ['ph_0000000000000002'],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidates).toBe(1);
    expect(result.value.analysed).toBe(1);
    const analysedFingerprints = [...photos.analyses.values()].map((row) => row.fingerprint);
    expect(analysedFingerprints).toEqual(['ph_0000000000000002']);
  });

  it('keeps the single-root photo-process-summary NDJSON payload carrying root and configId (CLI parity)', async () => {
    const { deps, photos } = buildDeps();
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null }, recordingProgress(events));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const summary = events.find((event) => event.step === 'photo-process-summary');
    expect(summary?.data?.['root']).toBe('/work/photos');
    expect(summary?.data?.['configId']).toBe(result.value.configId);
    expect(typeof summary?.data?.['configId']).toBe('string');
  });

  it('best-effort chains photo face indexing after processing and completes zero-face photos', async () => {
    const { deps, photos, fs, config, downloads } = buildDeps();
    const fingerprint = 'ph_0000000000000001';
    fs.addDirectory('/work/photos');
    await seedAnalysisReadyPhoto(photos, fingerprint, '/work/photos/a.jpg');
    await config.set({ kind: 'home' }, 'faces_enabled', 'true');
    downloads.downloadedArtifacts.add('face-detector/yunet-2023mar');
    downloads.downloadedArtifacts.add('face-embedder/sface-2021dec');
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(
      deps,
      { root: '/work/photos', force: false, batchSize: null },
      recordingProgress(events),
    );

    expect(result.ok).toBe(true);
    expect(photos.faceIndexState.get(fingerprint)).toBe(2);
    expect(events).toContainEqual(expect.objectContaining({
      step: 'photo-faces-summary',
      data: expect.objectContaining({ root: '/work/photos', indexed: 1, observationsAdded: 0 }),
    }));
  });

  it('reports a skipped photo faces leg without failing photos process when artifacts are unavailable', async () => {
    const { deps, photos, fs, config } = buildDeps();
    fs.addDirectory('/work/photos');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/photos/a.jpg');
    await config.set({ kind: 'home' }, 'faces_enabled', 'true');
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(
      deps,
      { root: '/work/photos', force: false, batchSize: null },
      recordingProgress(events),
    );

    expect(result.ok).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({
      step: 'photo-faces-skipped',
      data: expect.objectContaining({ root: '/work/photos', reason: 'artifacts_missing' }),
    }));
  });

  const seedScannedRoot = async (photos: InMemoryPhotosStore, root: string, runId: string): Promise<void> => {
    const now = '2026-01-01T00:00:00.000Z';
    await photos.startPhotoRun({
      runId, root, stage: 'scan', startedAt: now, finishedAt: now,
      filesTotal: 1, filesDone: 1, filesSkipped: 0, filesFailed: 0, lastActivityAt: now, batchJson: null,
    });
  };

  it('processes every scanned root when root is null, hitting every root exactly once with honest per-root progress (W56 Q5a)', async () => {
    const { deps, photos } = buildDeps();
    await seedScannedRoot(photos, '/work/a', 'seed-a');
    await seedScannedRoot(photos, '/work/b', 'seed-b');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/a/1.jpg');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000002', '/work/b/1.jpg');
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(deps, { root: null, force: false, batchSize: null }, recordingProgress(events));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.root).toBeNull();
    expect(result.value.candidates).toBe(2);
    expect(result.value.analysed).toBe(2);
    const analysedFingerprints = [...photos.analyses.values()].map((row) => row.fingerprint).sort();
    expect(analysedFingerprints).toEqual(['ph_0000000000000001', 'ph_0000000000000002']);
    const scanningEvents = events.filter((event) => event.step === 'photo-analysis-scanning');
    expect(scanningEvents.map((event) => event.data?.['root'])).toEqual(['/work/a', '/work/b']);
    expect(scanningEvents.map((event) => event.data?.['rootIndex'])).toEqual([1, 2]);
    expect(scanningEvents.every((event) => event.data?.['rootsTotal'] === 2)).toBe(true);
  });

  it('cancels an all-roots run cleanly between roots, keeping the already-analysed root and never starting the next one (W56 Q5a)', async () => {
    const { deps, photos } = buildDeps();
    await seedScannedRoot(photos, '/work/a', 'seed-a');
    await seedScannedRoot(photos, '/work/b', 'seed-b');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000001', '/work/a/1.jpg');
    await seedAnalysisReadyPhoto(photos, 'ph_0000000000000002', '/work/b/1.jpg');

    const controller = new AbortController();
    const originalFlush = photos.flush.bind(photos);
    photos.flush = () => {
      controller.abort();
      return originalFlush();
    };
    const events: JobProgress[] = [];

    const result = await runPhotoProcess(deps, { root: null, force: false, batchSize: null }, {
      signal: controller.signal,
      reportProgress: (progress: JobProgress): Promise<Result<void, AppError>> => {
        events.push(progress);
        return Promise.resolve(ok(undefined));
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('processing_error');
    const analysedFingerprints = [...photos.analyses.values()].map((row) => row.fingerprint);
    expect(analysedFingerprints).toEqual(['ph_0000000000000001']);
    const scannedRoots = events.filter((event) => event.step === 'photo-analysis-scanning').map((event) => event.data?.['root']);
    expect(scannedRoots).toEqual(['/work/a']);
  });
});

describe('enqueuePhotoProcess', () => {
  it('rejects a missing or non-directory root and enqueues a photo_process job otherwise', async () => {
    const { deps, fs } = buildDeps();

    const missing = await enqueuePhotoProcess(deps, { root: '/nope', force: false, batchSize: null });
    expect(missing).toMatchObject({ ok: false, error: { code: 'folder_not_found' } });

    fs.addFile('/work/file.jpg', { content: 'x' });
    const notADirectory = await enqueuePhotoProcess(deps, { root: '/work/file.jpg', force: false, batchSize: null });
    expect(notADirectory).toMatchObject({ ok: false, error: { code: 'not_a_directory' } });

    fs.addDirectory('/work/photos');
    const enqueued = await enqueuePhotoProcess(deps, { root: '/work/photos', force: false, batchSize: null });
    expect(enqueued.ok).toBe(true);
  });

  it('enqueues an all-roots job without a root-existence check when root is null (W56 Q5a)', async () => {
    const { deps } = buildDeps();

    const enqueued = await enqueuePhotoProcess(deps, { root: null, force: false, batchSize: null });

    expect(enqueued.ok).toBe(true);
  });
});

it('CP-07 skips photo metadata and media work for current cached thumbnails', async () => {
  const { deps, fs, photos, media } = buildDeps();
  fs.addFile('/work/photos/a.jpg', { content: 'a' });
  await runPhotoScan(deps, { root: '/work/photos' });
  await runPhotoGridThumbsPass(deps, { force: true });
  const getPhoto = vi.spyOn(photos, 'getPhoto');
  const probe = vi.spyOn(media, 'probe');
  const generate = vi.spyOn(media, 'thumbnailFromFrame');
  expect((await runPhotoGridThumbsPass(deps, { force: false })).ok).toBe(true);
  expect(getPhoto).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});
