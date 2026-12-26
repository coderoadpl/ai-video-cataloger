import { describe, expect, it, vi } from 'vitest';

import { appError, normalizeEmbedding, ok, type AppError, type Result } from '@core/domain/index.js';

import { JOB_CANCELLED_ERROR_MESSAGE, type AlignedFaceCrop, type DependencyStatus, type FaceDetection, type FaceEnginePort, type FaceFrameInput, type JobProgress } from '../ports.js';
import { processDrive, type ProcessDriveInput } from './process-drive.js';
import {
  InMemoryAnalyzer,
  InMemoryCatalogs,
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemorySpendLedger,
  InMemoryTranscriber,
} from '../../../test/server/usecases/test-fakes.js';

const unit128 = (): number[] => normalizeEmbedding(Array.from({ length: 128 }, (_value, index) => (index === 0 ? 1 : 0.001)));

class StubFaceEngine implements FaceEnginePort {
  loadCalls = 0;
  failLoad = false;
  detectCalls = 0;
  abortController: AbortController | null = null;
  embedding = unit128();
  detection: FaceDetection = {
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

  load(): Promise<Result<void, AppError>> {
    this.loadCalls += 1;
    if (this.abortController !== null) {
      this.abortController.abort();
      return Promise.resolve({ ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) });
    }
    if (this.failLoad) return Promise.resolve({ ok: false, error: appError('provider_error', 'stub engine failed to load') });
    return Promise.resolve(ok(undefined));
  }

  detect(): Promise<Result<FaceDetection[], AppError>> {
    this.detectCalls += 1;
    return Promise.resolve(ok([this.detection]));
  }

  align(frame: FaceFrameInput | string, detection: FaceDetection): Promise<Result<AlignedFaceCrop, AppError>> {
    const normalized: FaceFrameInput = typeof frame === 'string' ? { kind: 'image-path', frameJpegPath: frame } : frame;
    return Promise.resolve(ok({ frame: normalized, detection, width: 112, height: 112, data: new Uint8Array(112 * 112 * 3) }));
  }

  embed(): Promise<Result<Float32Array, AppError>> {
    return Promise.resolve(ok(new Float32Array(this.embedding)));
  }

  writeCrop(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  dependency(): Promise<Result<DependencyStatus, AppError>> {
    return Promise.resolve(ok({ name: 'faces', available: true, version: null, source: 'managed', path: null, installHint: '' }));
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

const addVideo = (fs: InMemoryFileSystem, videoPath: string, hash: string): void => {
  fs.addFile(videoPath, { size: 1024, mtimeMs: new Date('2026-01-01T00:00:00.000Z').getTime(), hash });
};

const makeDeps = (fs = new InMemoryFileSystem('/drive')) => {
  const downloads = new InMemoryDownloads();
  downloads.downloadedArtifacts.add('face-detector/yunet-2023mar');
  downloads.downloadedArtifacts.add('face-embedder/sface-2021dec');
  return {
    catalogs: new InMemoryCatalogs(),
    config: new InMemoryConfig(),
    fs,
    media: new InMemoryMedia(fs),
    transcriber: new InMemoryTranscriber(fs),
    analyzer: new InMemoryAnalyzer(),
    globalCatalog: new InMemoryGlobalCatalogStore(),
    spendLedger: new InMemorySpendLedger(),
    downloads,
    faceEngine: new StubFaceEngine(),
    jobs: new InMemoryJobs(),
  };
};

const enableFaces = async (deps: { config: InMemoryConfig }): Promise<void> => {
  await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');
};

const recordingProgress = (events: JobProgress[], signal = new AbortController().signal) => ({
  signal,
  reportProgress: (progress: JobProgress): Promise<Result<void, AppError>> => {
    events.push(progress);
    return Promise.resolve(ok(undefined));
  },
});

describe('process-drive faces pass', () => {
  it('indexes faces over the run root when faces are enabled and artifacts are present', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-faces' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces).toMatchObject({ ran: true, skippedReason: null, filesIndexed: 1 });
    expect(events.some((event) => event.step === 'faces_waiting')).toBe(false);
    const observations = await deps.globalCatalog.listFaceObservations({ kind: 'face' });
    expect(observations.ok && observations.value.length).toBeGreaterThan(0);
    expect(events).toContainEqual(expect.objectContaining({
      step: 'run-summary',
      data: expect.objectContaining({ faces: expect.objectContaining({ ran: true }) }),
    }));
  });

  it('waits for the faces-write resource before running the inline faces leg', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const events: JobProgress[] = [];

    let release: (() => void) | undefined;
    const blocking = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = deps.jobs.enqueue({
      kind: 'faces_recluster',
      payload: {},
      resourceKey: 'faces-write',
      run: async () => {
        await blocking;
        return ok({});
      },
    });

    const runPromise = processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-waits' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.faceEngine.loadCalls).toBe(0);
    expect(events).toContainEqual(expect.objectContaining({ step: 'faces_waiting' }));

    release?.();
    const run = await runPromise;
    await holder;

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces).toMatchObject({ ran: true, skippedReason: null, filesIndexed: 1 });
  });

  it.each(['processing_error', 'not_found'] as const)('preserves a %s resource claim failure', async (code) => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    vi.spyOn(deps.jobs, 'acquireResource').mockResolvedValue({ ok: false, error: appError(code, 'claim failed') });
    const events: JobProgress[] = [];
    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'claim-failure' });
    expect(run.ok && run.value.faces).toMatchObject({ ran: false, skippedReason: 'failed', error: { code, message: 'claim failed' } });
    expect(events).toContainEqual(expect.objectContaining({ step: 'faces_pass_skipped', data: expect.objectContaining({ reason: 'failed' }) }));
    expect(deps.faceEngine.loadCalls).toBe(0);
  });

  it('leaves faces out of the summary and never loads the engine when faces are off', async () => {
    const deps = makeDeps();
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-off' });

    expect(run.ok).toBe(true);
    expect(run.ok && run.value.faces).toBeUndefined();
    expect(events.some((event) => String(event.step).startsWith('faces_'))).toBe(false);
    expect(deps.faceEngine.loadCalls).toBe(0);
  });

  it('skips the pass with artifacts_missing when the face models are not installed', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    deps.downloads.downloadedArtifacts.clear();
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-missing-artifacts' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.filesDone).toBe(1);
    expect(run.value.faces).toMatchObject({ ran: false, skippedReason: 'artifacts_missing', error: null });
    expect(events).toContainEqual(expect.objectContaining({
      step: 'faces_pass_skipped',
      data: expect.objectContaining({ reason: 'artifacts_missing' }),
    }));
  });

  it('skips the pass with the flag reason under --skip-faces', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');

    const run = await processDrive(deps, { ...baseInput, skipFaces: true }, undefined, { runId: 'run-skip-flag' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces?.skippedReason).toBe('flag');
    expect(deps.faceEngine.loadCalls).toBe(0);
  });

  it('never fails the drive run when the faces pass itself fails', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    deps.faceEngine.failLoad = true;
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-pass-fails' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.filesFailed).toBe(0);
    expect(run.value.faces?.skippedReason).toBe('failed');
    expect(run.value.faces?.error?.code).toBe('provider_error');
    expect(events).toContainEqual(expect.objectContaining({
      step: 'faces_pass_skipped',
      data: expect.objectContaining({ reason: 'failed', message: expect.any(String) }),
    }));
  });

  it('skips the pass entirely when a run aborts on consecutive failures', async () => {
    const analyzer = new InMemoryAnalyzer();
    analyzer.analyzeError = appError('provider_error', 'Analyzer unavailable');
    const deps = { ...makeDeps(), analyzer };
    await enableFaces(deps);
    for (const name of ['one', 'two', 'three', 'four', 'five']) {
      addVideo(deps.fs, `/drive/${name}.mp4`, `hash-${name}`);
    }

    const run = await processDrive(deps, baseInput, undefined, {
      runId: 'run-abort-faces',
      jitter: () => 0,
      sleep: () => Promise.resolve(),
    });

    expect(run).toMatchObject({ ok: false, error: { code: 'drive_run_aborted' } });
    expect(deps.faceEngine.loadCalls).toBe(0);
  });

  it('skips the pass with unavailable when the composition has no face engine or downloads', async () => {
    const fs = new InMemoryFileSystem('/drive');
    const deps = {
      catalogs: new InMemoryCatalogs(),
      config: new InMemoryConfig(),
      fs,
      media: new InMemoryMedia(fs),
      transcriber: new InMemoryTranscriber(fs),
      analyzer: new InMemoryAnalyzer(),
      globalCatalog: new InMemoryGlobalCatalogStore(),
      spendLedger: new InMemorySpendLedger(),
    };
    await enableFaces(deps);
    addVideo(fs, '/drive/clip.mp4', 'hash-clip');

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-unavailable' });

    expect(run.ok).toBe(true);
    expect(run.ok && run.value.faces?.skippedReason).toBe('unavailable');
  });

  it('a poisoned file does not stop the chained faces pass', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/good.mp4', 'hash-good');
    addVideo(deps.fs, '/drive/bad.mp4', 'hash-bad');
    deps.media.frameFailures.set('/drive/bad.mp4', appError('processing_error', 'Decoded RGB frame size mismatch: expected 15925248, got 0'));
    deps.media.frameFailureMinFrameCount.set('/drive/bad.mp4', 4);
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events), { runId: 'run-poisoned-faces' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces).toMatchObject({
      ran: true,
      skippedReason: null,
      filesIndexed: 1,
      filesFailed: 1,
      failureCodes: [{ code: 'processing_error', count: 1 }],
      aborted: false,
    });
    expect(events).not.toContainEqual(expect.objectContaining({ step: 'faces_pass_skipped' }));
  });

  it('a streak abort inside a drive run leaves the run green', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    const fileNames = ['one', 'two', 'three', 'four', 'five'];
    for (const name of fileNames) {
      addVideo(deps.fs, `/drive/${name}.mp4`, `hash-${name}`);
      deps.media.frameFailures.set(`/drive/${name}.mp4`, appError('processing_error', 'poisoned'));
      deps.media.frameFailureMinFrameCount.set(`/drive/${name}.mp4`, 4);
    }

    const run = await processDrive(deps, baseInput, undefined, { runId: 'run-faces-streak-abort' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces?.ran).toBe(true);
    expect(run.value.faces?.aborted).toBe(true);
    expect(run.value.faces?.filesFailed).toBe(5);
  });

  it('reports cancelled when the job is aborted while the pass is starting', async () => {
    const deps = makeDeps();
    await enableFaces(deps);
    addVideo(deps.fs, '/drive/clip.mp4', 'hash-clip');
    const controller = new AbortController();
    deps.faceEngine.abortController = controller;
    const events: JobProgress[] = [];

    const run = await processDrive(deps, baseInput, recordingProgress(events, controller.signal), { runId: 'run-cancelled' });

    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.faces?.skippedReason).toBe('cancelled');
    expect(events).toContainEqual(expect.objectContaining({
      step: 'faces_pass_skipped',
      data: expect.objectContaining({ reason: 'cancelled' }),
    }));
  });
});
