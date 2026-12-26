import { describe, expect, it } from 'vitest';

import { appError, defaultGeminiNativeProvider, derivedFolderId, normalizeEmbedding, ok, type AppError, type Result } from '@core/domain/index.js';

import type { AlignedFaceCrop, DependencyStatus, FaceDetection, FaceEnginePort, FaceFrameInput, JobProgress } from '../ports.js';
import { readOnlyArtifactRoot } from './artifact-root.js';
import { isReadOnlyWriteError, readFolderMarker, resolveFolderIdentity } from './folder-identity.js';
import { processDrive, type ProcessDriveInput } from './process-drive.js';
import { scanFolder } from './scan.js';
import { generateThumbnail } from './thumbnail.js';
import {
  InMemoryAnalyzer,
  InMemoryCatalogs,
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryMedia,
  InMemoryTranscriber,
} from '../../../test/server/usecases/test-fakes.js';

class FixedFaceEngine implements FaceEnginePort {
  readonly cropWrites: string[] = [];
  private readonly detection: FaceDetection = {
    bbox: { x: 0, y: 0, width: 200, height: 200 },
    landmarks: {
      leftEye: { x: 70, y: 90 },
      rightEye: { x: 130, y: 90 },
      nose: { x: 100, y: 120 },
      leftMouth: { x: 80, y: 160 },
      rightMouth: { x: 120, y: 160 },
    },
    score: 0.95,
  };
  private readonly embedding = normalizeEmbedding(Array.from({ length: 128 }, (_value, index) => (index === 0 ? 1 : 0.001)));

  load(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  detect(): Promise<Result<FaceDetection[], AppError>> {
    return Promise.resolve(ok([this.detection]));
  }

  align(frame: FaceFrameInput | string, detection: FaceDetection): Promise<Result<AlignedFaceCrop, AppError>> {
    const normalized: FaceFrameInput = typeof frame === 'string' ? { kind: 'image-path', frameJpegPath: frame } : frame;
    return Promise.resolve(ok({ frame: normalized, detection, width: 112, height: 112, data: new Uint8Array(112 * 112 * 3) }));
  }

  embed(): Promise<Result<Float32Array, AppError>> {
    return Promise.resolve(ok(new Float32Array(this.embedding)));
  }

  writeCrop(_alignedCrop: AlignedFaceCrop, outputPath: string): Promise<Result<void, AppError>> {
    this.cropWrites.push(outputPath);
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  dependency(): Promise<Result<DependencyStatus, AppError>> {
    return Promise.resolve(ok({ name: 'faces', available: true, version: null, source: 'managed', path: null, installHint: '' }));
  }
}

const eaccesError = (message: string): AppError => {
  const cause = Object.assign(new Error(message), { code: 'EACCES' });
  return appError('internal', message, cause);
};

class ReadOnlyFolderFileSystem extends InMemoryFileSystem {
  constructor(
    private readonly readOnlyFolder: string,
    workingDirectory = '/drive',
  ) {
    super(workingDirectory);
  }

  private isBlocked(target: string): boolean {
    return this.resolve(target).startsWith(this.resolve(this.readOnlyFolder));
  }

  override writeTextFile(value: string, content: string): Promise<Result<void, AppError>> {
    if (this.isBlocked(value)) return Promise.resolve({ ok: false, error: eaccesError(`EACCES: ${value}`) });
    return super.writeTextFile(value, content);
  }

  override ensureDirectory(value: string): Promise<Result<void, AppError>> {
    if (this.isBlocked(value)) return Promise.resolve({ ok: false, error: eaccesError(`EACCES: ${value}`) });
    return super.ensureDirectory(value);
  }

  override renamePath(from: string, to: string): Promise<Result<void, AppError>> {
    if (this.isBlocked(to)) return Promise.resolve({ ok: false, error: eaccesError(`EACCES: ${to}`) });
    return super.renamePath(from, to);
  }
}

class UnhashableFileSystem extends ReadOnlyFolderFileSystem {
  readonly unhashable = new Set<string>();

  override partialContentHash(value: string): Promise<Result<string | null, AppError>> {
    if (this.unhashable.has(this.resolve(value))) {
      return Promise.resolve({ ok: false, error: appError('read_error', `EIO: ${value}`) });
    }
    return super.partialContentHash(value);
  }
}

const baseInput: ProcessDriveInput = {
  root: '/drive',
  frames: 3,
  skipRename: true,
  skipRenameExplicit: true,
  verbose: false,
  timeout: 120,
  whisper: 'skip',
  whisperExplicit: true,
  whisperModel: 'base',
};

const makeDeps = (fs: InMemoryFileSystem) => ({
  catalogs: new InMemoryCatalogs([], fs),
  config: new InMemoryConfig(),
  fs,
  media: new InMemoryMedia(fs),
  transcriber: new InMemoryTranscriber(fs),
  analyzer: new InMemoryAnalyzer(),
  globalCatalog: new InMemoryGlobalCatalogStore(),
});

const mirrorRoot = (fs: InMemoryFileSystem, folder: string): string =>
  readOnlyArtifactRoot(fs, folder).path;

const recordingProgress = (events: JobProgress[]) => ({
  signal: new AbortController().signal,
  reportProgress: (progress: JobProgress): Promise<Result<void, AppError>> => {
    events.push(progress);
    return Promise.resolve(ok(undefined));
  },
});

describe('read-only write classification', () => {
  it('recognizes EACCES and EROFS errno causes', () => {
    expect(isReadOnlyWriteError(eaccesError('denied'))).toBe(true);
    const erofs = appError('internal', 'read-only', Object.assign(new Error('ro'), { code: 'EROFS' }));
    expect(isReadOnlyWriteError(erofs)).toBe(true);
  });

  it('does not treat unrelated failures as read-only', () => {
    expect(isReadOnlyWriteError(appError('internal', 'boom'))).toBe(false);
    expect(isReadOnlyWriteError(appError('read_error', 'disk', new Error('ENOSPC')))).toBe(false);
  });
});

describe('resolveFolderIdentity', () => {
  it('falls back to a stable path-derived identity when the marker cannot be written', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    const first = await resolveFolderIdentity(fs, '/drive/ro');
    const second = await resolveFolderIdentity(fs, '/drive/ro');

    expect(first.ok && first.value.persistent).toBe(false);
    const firstId = first.ok ? first.value.folderId : null;
    const secondId = second.ok ? second.value.folderId : null;
    expect(firstId).not.toBeNull();
    expect(firstId).toBe(secondId);
    const marker = await readFolderMarker(fs, '/drive/ro');
    expect(marker.ok && marker.value).toBe(null);
  });

  it('persists a marker for a writable folder', async () => {
    const fs = new InMemoryFileSystem('/drive');
    const identity = await resolveFolderIdentity(fs, '/drive/rw');
    expect(identity.ok && identity.value.persistent).toBe(true);
  });
});

describe('drive processing over a read-only folder', () => {
  it('completes the file with a snapshot-skipped warning and records the analysis in the global catalog', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-ro' });

    expect(run.ok).toBe(true);
    expect(run.ok && run.value.filesDone).toBe(1);
    expect(run.ok && run.value.filesFailed).toBe(0);
    expect(run.ok && run.value.snapshotSkipped).toBe(1);
    expect(events.some((event) => event.step === 'catalog_snapshot_skipped')).toBe(true);

    const analysis = await deps.globalCatalog.getAnalysis('hash-ro');
    expect(analysis.ok && analysis.value !== null).toBe(true);
    const marker = await readFolderMarker(fs, '/drive/ro');
    expect(marker.ok && marker.value).toBe(null);

    const mirror = mirrorRoot(fs, '/drive/ro');
    const frame = await fs.exists(`${mirror}/frames/clip/frame-001.jpg`);
    const summary = await fs.exists(`${mirror}/summaries/clip.json`);
    expect(frame.ok && frame.value).toBe(true);
    expect(summary.ok && summary.value).toBe(true);
    const folderEntries = await fs.listDirectory('/drive/ro');
    expect(folderEntries.ok && folderEntries.value.map((entry) => entry.name)).toEqual(['clip.mp4']);
  });

  it('does not trip the consecutive-failure abort across several read-only files', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    for (let index = 0; index < 6; index += 1) {
      fs.addFile(`/drive/ro/clip-${String(index)}.mp4`, { size: 1024, mtimeMs: 0, hash: `hash-${String(index)}` });
    }
    const deps = makeDeps(fs);

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-many' });

    expect(run.ok).toBe(true);
    expect(run.ok && run.value.filesFailed).toBe(0);
    expect(run.ok && run.value.filesDone).toBe(6);
    expect(run.ok && run.value.snapshotSkipped).toBe(6);
  });

  it('still reports the analysed files as tracked after a restart drops the in-memory catalog', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro' });
    expect(run.ok && run.value.filesDone).toBe(1);

    const restarted = { ...deps, catalogs: new InMemoryCatalogs([], fs) };
    const scanned = await scanFolder(restarted, { folder: '/drive/ro' });

    expect(scanned.ok && scanned.value.videos.map((video) => video.status)).toEqual(['completed']);
    expect(scanned.ok && scanned.value.summary).toMatchObject({ total: 1, tracked: 1, notTracked: 0, completed: 1 });
  });

  it('surfaces the analysis of a read-only file that is back on disk but still marked missing', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);
    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro' });
    expect(run.ok && run.value.filesDone).toBe(1);
    const file = await deps.globalCatalog.getFile('hash-ro');
    expect(file.ok).toBe(true);
    if (!file.ok || file.value === null) return;
    const marked = await deps.globalCatalog.reconcileFolder({
      folderId: file.value.folderId,
      presentFingerprints: [],
      markMissing: true,
      now: Date.parse('2026-02-01T00:00:00.000Z'),
    });
    expect(marked.ok).toBe(true);

    const restarted = { ...deps, catalogs: new InMemoryCatalogs([], fs) };
    const scanned = await scanFolder(restarted, { folder: '/drive/ro' });

    expect(scanned.ok && scanned.value.videos.map((video) => video.status)).toEqual(['completed']);
    const healed = await deps.globalCatalog.getFile('hash-ro');
    expect(healed.ok && healed.value?.missingAt).toBe(null);
  });

  it('degrades an unreadable restored file to untracked instead of failing the whole scan', async () => {
    const fs = new UnhashableFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    fs.addFile('/drive/ro/other.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-other' });
    const deps = makeDeps(fs);
    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro' });
    expect(run.ok && run.value.filesDone).toBe(2);
    const file = await deps.globalCatalog.getFile('hash-ro');
    expect(file.ok && file.value !== null).toBe(true);
    if (!file.ok || file.value === null) return;
    const marked = await deps.globalCatalog.reconcileFolder({
      folderId: file.value.folderId,
      presentFingerprints: [],
      markMissing: true,
      now: Date.parse('2026-02-01T00:00:00.000Z'),
    });
    expect(marked.ok).toBe(true);
    fs.unhashable.add('/drive/ro/clip.mp4');

    const restarted = { ...deps, catalogs: new InMemoryCatalogs([], fs) };
    const scanned = await scanFolder(restarted, { folder: '/drive/ro' });

    expect(scanned.ok).toBe(true);
    expect(scanned.ok && scanned.value.videos.map((video) => ({ name: video.filename, status: video.status }))).toEqual([
      { name: 'clip.mp4', status: 'not_tracked' },
      { name: 'other.mp4', status: 'completed' },
    ]);
  });

  it('sends thumbnails of an analysed read-only folder to the mirror the analysis created', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);

    const beforeAnalysis = await generateThumbnail(deps, { videoPath: '/drive/ro/clip.mp4', force: false });
    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro' });
    expect(run.ok && run.value.filesDone).toBe(1);
    const afterAnalysis = await generateThumbnail(deps, { videoPath: '/drive/ro/clip.mp4', force: false });

    expect(beforeAnalysis.ok).toBe(false);
    expect(deps.media.thumbnailInputs.map((input) => input.thumbnailPath))
      .toContain('/drive/ro/.ai-video-cataloger/thumbnails/clip.jpg');
    expect(afterAnalysis.ok && afterAnalysis.value.thumbnailPath)
      .toBe(`${mirrorRoot(fs, '/drive/ro')}/thumbnails/clip.jpg`);
  });

  it('degrades a grid thumbnail for a native-style (frameless) analysis over a read-only folder into the mirror, honestly', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);
    await deps.config.set(
      { kind: 'folder', folder: '/drive/ro' },
      'analyzer_provider',
      JSON.stringify(defaultGeminiNativeProvider('gemini-3.6-flash')),
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: A boat museum hall.\nFILENAME: boat-museum-hall\nTAGS: boat, museum';

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro-native' });

    expect(run.ok).toBe(true);
    expect(run.ok && run.value.filesDone).toBe(1);
    expect(run.ok && run.value.filesFailed).toBe(0);
    const mirror = mirrorRoot(fs, '/drive/ro');
    expect(deps.media.thumbnailInputs).toContainEqual(expect.objectContaining({
      videoPath: '/drive/ro/clip.mp4',
      thumbnailPath: `${mirror}/thumbnails/clip.grid.jpg`,
      width: 512,
      height: 512,
      fit: 'cover',
    }));
    const folderEntries = await fs.listDirectory('/drive/ro');
    expect(folderEntries.ok && folderEntries.value.map((entry) => entry.name)).toEqual(['clip.mp4']);
  });

  it('writes the drive-run thumbnail into the mirror and leaves the read-only source untouched', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro-thumb' });

    expect(run.ok && run.value.filesDone).toBe(1);
    const mirror = mirrorRoot(fs, '/drive/ro');
    const mirroredThumbnail = await fs.exists(`${mirror}/thumbnails/clip.jpg`);
    expect(mirroredThumbnail.ok && mirroredThumbnail.value).toBe(true);
    const folderEntries = await fs.listDirectory('/drive/ro');
    expect(folderEntries.ok && folderEntries.value.map((entry) => entry.name)).toEqual(['clip.mp4']);
  });

  it('keeps index-only mode for a read-only folder that still carries an identity marker from a writable era', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);
    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro' });
    expect(run.ok && run.value.filesDone).toBe(1);

    fs.addFile('/drive/ro/.ai-video-cataloger/folder-id', {
      content: JSON.stringify({
        folderId: derivedFolderId(fs.resolve('/drive/ro')),
        schemaVersion: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    const restarted = { ...deps, catalogs: new InMemoryCatalogs([{ folder: '/drive/ro', videos: [] }], fs) };
    const scanned = await scanFolder(restarted, { folder: '/drive/ro' });

    expect(scanned.ok && scanned.value.videos.map((video) => video.status)).toEqual(['completed']);
    expect(scanned.ok && scanned.value.videos[0]?.artifacts.thumbnailPath)
      .toBe(`${mirrorRoot(fs, '/drive/ro')}/thumbnails/clip.jpg`);
  });

  it('finds the mirrored artifacts of a file whose indexed final name was never applied on disk', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);
    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro-stale-final-name' });
    expect(run.ok && run.value.filesDone).toBe(1);

    const analysis = await deps.globalCatalog.getAnalysis('hash-ro');
    expect(analysis.ok && analysis.value !== null).toBe(true);
    if (!analysis.ok || analysis.value === null) return;
    const stored = await deps.globalCatalog.upsertAnalysis({ ...analysis.value, finalName: '2026-01-01_a-clip.mp4' });
    expect(stored.ok).toBe(true);

    fs.addFile('/drive/ro/.ai-video-cataloger/folder-id', {
      content: JSON.stringify({
        folderId: derivedFolderId(fs.resolve('/drive/ro')),
        schemaVersion: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    const restarted = { ...deps, catalogs: new InMemoryCatalogs([{ folder: '/drive/ro', videos: [] }], fs) };
    const scanned = await scanFolder(restarted, { folder: '/drive/ro' });

    expect(scanned.ok).toBe(true);
    if (!scanned.ok) return;
    const mirror = mirrorRoot(fs, '/drive/ro');
    expect(scanned.value.videos[0]?.artifacts).toMatchObject({
      thumbnailPath: `${mirror}/thumbnails/clip.jpg`,
      summaryPath: `${mirror}/summaries/clip.txt`,
      newFilename: '2026-01-01_a-clip.mp4',
    });
    expect(scanned.value.videos[0]?.artifacts.summary).not.toBeNull();
    expect(scanned.value.videos[0]?.artifacts.framePaths).not.toBeNull();
  });

  it('leaves a read-only folder nothing analysed reported as untracked', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);

    const scanned = await scanFolder(deps, { folder: '/drive/ro' });

    expect(scanned.ok && scanned.value.videos.map((video) => video.status)).toEqual(['not_tracked']);
  });

  it('skips by fingerprint on a second run without a local marker', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const deps = makeDeps(fs);

    const first = await processDrive(deps, baseInput, undefined, { runId: 'run-1' });
    const analyzerCallsAfterFirst = deps.analyzer.inputs.length;
    const second = await processDrive(deps, baseInput, undefined, { runId: 'run-2' });

    expect(first.ok && first.value.filesDone).toBe(1);
    expect(analyzerCallsAfterFirst).toBe(1);
    expect(second.ok && second.value.filesDone).toBe(0);
    expect(second.ok && second.value.filesSkipped).toBe(1);
    expect(deps.analyzer.inputs).toHaveLength(analyzerCallsAfterFirst);
  });

  it('indexes faces of a read-only source without writing into it', async () => {
    const fs = new ReadOnlyFolderFileSystem('/drive/ro');
    fs.addFile('/drive/ro/clip.mp4', { size: 1024, mtimeMs: 0, hash: 'hash-ro' });
    const downloads = new InMemoryDownloads();
    downloads.downloadedArtifacts.add('face-detector/yunet-2023mar');
    downloads.downloadedArtifacts.add('face-embedder/sface-2021dec');
    const engine = new FixedFaceEngine();
    const deps = { ...makeDeps(fs), downloads, faceEngine: engine };
    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-ro-faces' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces).toMatchObject({ ran: true, skippedReason: null, filesIndexed: 1 });
    const observations = await deps.globalCatalog.listFaceObservations({ kind: 'face', fingerprint: 'hash-ro' });
    expect(observations.ok && observations.value.length).toBeGreaterThan(0);

    const faceFrameInputs = deps.media.frameInputs.filter((input) => input.outputDirectory.includes('/ai-video-cataloger/faces/'));
    expect(faceFrameInputs.length).toBeGreaterThan(0);
    for (const input of faceFrameInputs) {
      expect(input.outputDirectory.startsWith(fs.tempDirectory())).toBe(true);
    }
    const folderEntries = await fs.listDirectory('/drive/ro');
    expect(folderEntries.ok && folderEntries.value.map((entry) => entry.name)).toEqual(['clip.mp4']);
    for (const cropPath of engine.cropWrites) {
      expect(cropPath.startsWith('/home/.ai-video-cataloger/faces/')).toBe(true);
    }
  });
});
