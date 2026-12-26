import { describe, expect, it, vi } from 'vitest';

import { appError, ok, type AppError, type Result } from '@core/domain/index.js';

import {
  InMemoryPetEngine,
  installPetArtifactsFixture,
  seedProxiedPhoto,
} from '../../../test/server/usecases/pet-fakes.js';
import {
  FakeExifPort,
  FakePhotoMediaPort,
  InMemoryAnalyzer,
  InMemoryCatalogs,
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFaceEngine,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
  InMemorySpendLedger,
  InMemoryTranscriber,
} from '../../../test/server/usecases/test-fakes.js';
import { PET_ARTIFACTS_RESOURCE, type JobExecutionContext, type JobProgress } from '../ports.js';
import { enqueueProcessDrive } from './jobs.js';
import { enqueuePhotoProcess, runPhotoProcess } from './photos.js';
import { processDrive, type ProcessDriveInput } from './process-drive.js';

const driveInput: ProcessDriveInput = {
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
const photosInput = { root: '/drive', force: false, batchSize: null };

const buildDeps = async (options: { pets: boolean; installed?: boolean }) => {
  const fs = new InMemoryFileSystem('/drive');
  const deps = {
    analyzer: new InMemoryAnalyzer(),
    catalogs: new InMemoryCatalogs(),
    config: new InMemoryConfig(),
    downloads: new InMemoryDownloads(),
    exif: new FakeExifPort(),
    faceEngine: new InMemoryFaceEngine(),
    fs,
    globalCatalog: new InMemoryGlobalCatalogStore(),
    jobs: new InMemoryJobs(),
    media: new InMemoryMedia(fs),
    petEngine: new InMemoryPetEngine(),
    photoMedia: new FakePhotoMediaPort(fs),
    photos: new InMemoryPhotosStore(),
    spendLedger: new InMemorySpendLedger(),
    transcriber: new InMemoryTranscriber(fs),
  };
  fs.addFile('/drive/clip.mp4', { size: 1024, mtimeMs: Date.parse('2026-01-01T00:00:00.000Z'), hash: 'hash-clip' });
  await seedProxiedPhoto(deps, { fingerprint: 'ph_0000000000000001', folder: '/drive', fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
  if (options.pets) await deps.config.set({ kind: 'home' }, 'pets_enabled', 'true');
  if (options.installed !== false) installPetArtifactsFixture(deps.downloads);
  return deps;
};

const recorder = (controller = new AbortController()): { context: JobExecutionContext; events: JobProgress[] } => {
  const events: JobProgress[] = [];
  return {
    events,
    context: {
      signal: controller.signal,
      reportProgress: (progress): Promise<Result<void, AppError>> => {
        events.push(progress);
        return Promise.resolve(ok(undefined));
      },
    },
  };
};

const petEvents = (events: readonly JobProgress[]): JobProgress[] => events.filter((event) => /^(photo-)?pets[-_]/.test(String(event.step)));

describe('drive pets pass', () => {
  it('indexes pets after faces and adds a pets block to the summary', async () => {
    const deps = await buildDeps({ pets: true });
    const { context, events } = recorder();

    const run = await processDrive(deps, driveInput, context, { runId: 'run-pets' });

    if (!run.ok) throw new Error(run.error.message);
    expect(run.value.pets).toEqual({
      ran: true,
      skippedReason: null,
      filesIndexed: 1,
      observationsAdded: 6,
      rejectedLowQuality: 0,
      petsCreated: 1,
      filesFailed: 0,
      failureCodes: [],
      aborted: false,
      error: null,
    });
    expect(run.value.faces).toBeUndefined();
    expect(events.find((event) => event.step === 'run-summary')?.data).toMatchObject({ pets: { ran: true, petsCreated: 1 } });
    expect(await deps.photos.countPhotoFaceIndexFiles('pet')).toEqual({ ok: true, value: 0 });
  });

  it('runs no inference and emits nothing while pets are off', async () => {
    const deps = await buildDeps({ pets: false });
    const { context, events } = recorder();

    const run = await processDrive(deps, driveInput, context, { runId: 'run-off' });

    expect(run.ok && run.value).not.toHaveProperty('pets');
    expect(petEvents(events)).toEqual([]);
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it.each([
    ['flag', { installed: true, skipPets: true }],
    ['artifacts_missing', { installed: false, skipPets: false }],
  ] as const)('skips with %s and leaves the run green', async (reason, { installed, skipPets }) => {
    const deps = await buildDeps({ pets: true, installed });
    const { context, events } = recorder();

    const run = await processDrive(deps, { ...driveInput, skipPets }, context, { runId: `run-${reason}` });

    expect(run).toMatchObject({ ok: true, value: { filesDone: 1, pets: { ran: false, skippedReason: reason, petsCreated: 0, error: null } } });
    expect(petEvents(events)).toEqual([expect.objectContaining({ step: 'pets_pass_skipped', data: { root: '/drive', reason } })]);
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it('skips with unavailable when no pet engine is composed', async () => {
    const deps = await buildDeps({ pets: true });
    expect(await processDrive({ ...deps, petEngine: undefined }, driveInput, undefined, { runId: 'run-unavailable' })).toMatchObject({ ok: true, value: { pets: { skippedReason: 'unavailable' } } });
  });

  it('keeps the run green when the pass fails, and does not let --skip-faces skip pets', async () => {
    const deps = await buildDeps({ pets: true });
    vi.spyOn(deps.petEngine, 'load').mockResolvedValue({ ok: false, error: appError('provider_error', 'pet engine failed to load') });
    const { context, events } = recorder();

    const run = await processDrive(deps, { ...driveInput, skipFaces: true }, context, { runId: 'run-fails' });

    expect(run).toMatchObject({ ok: true, value: { filesFailed: 0, pets: { skippedReason: 'failed', error: { code: 'provider_error', message: 'pet engine failed to load' } } } });
    expect(petEvents(events).at(-1)).toMatchObject({ step: 'pets_pass_skipped', data: { reason: 'failed', message: 'pet engine failed to load' } });
  });

  it('waits for the shared write resource, then for the pet pack, and releases both', async () => {
    const deps = await buildDeps({ pets: true });
    const writes = await deps.jobs.acquireResource('faces-write');
    const pack = await deps.jobs.acquireResource(PET_ARTIFACTS_RESOURCE);
    if (!writes.ok || !pack.ok) throw new Error('Expected resources');
    const { context, events } = recorder();
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

    const run = processDrive(deps, driveInput, context, { runId: 'run-waits' });
    await settle();
    writes.value();
    await settle();
    expect(deps.petEngine.loadCalls).toBe(0);
    pack.value();

    expect(await run).toMatchObject({ ok: true, value: { pets: { ran: true } } });
    expect(events.filter((event) => event.step === 'pets_waiting').map((event) => event.data)).toEqual([
      { resource: 'faces-write' }, { resource: PET_ARTIFACTS_RESOURCE },
    ]);
    const freed = await Promise.race([deps.jobs.acquireResource('faces-write'), settle()]);
    expect(freed).toMatchObject({ ok: true });
  });

  it('passes the pet engine and the flag through the drive job', async () => {
    const deps = await buildDeps({ pets: true });
    const queued = await enqueueProcessDrive(deps, driveInput);
    if (!queued.ok) throw new Error(queued.error.message);
    expect(await deps.jobs.get(queued.value.jobId)).toMatchObject({ ok: true, value: { result: { pets: { ran: true } } } });
  });
});

describe('photos process pets pass', () => {
  it('indexes photo pets after processing', async () => {
    const deps = await buildDeps({ pets: true });
    const { context, events } = recorder();

    expect((await runPhotoProcess(deps, photosInput, context)).ok).toBe(true);

    expect(events.find((event) => event.step === 'photo-pets-summary')?.data).toMatchObject({ root: '/drive', indexed: 1, observationsAdded: 1 });
    expect(await deps.photos.countPhotoFaceIndexFiles('pet')).toEqual({ ok: true, value: 1 });
    const steps = events.map((event) => event.step);
    expect(steps.indexOf('photo-pets-scanning')).toBeGreaterThan(steps.indexOf('photo-faces-skipped'));
  });

  it('stays completely silent while pets are off', async () => {
    const deps = await buildDeps({ pets: false });
    const { context, events } = recorder();

    expect((await runPhotoProcess(deps, photosInput, context)).ok).toBe(true);

    expect(petEvents(events)).toEqual([]);
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it.each([
    ['flag', { installed: true, skipPets: true }],
    ['artifacts_missing', { installed: false, skipPets: false }],
  ] as const)('reports a %s skip without failing the run', async (reason, { installed, skipPets }) => {
    const deps = await buildDeps({ pets: true, installed });
    const { context, events } = recorder();

    expect((await runPhotoProcess(deps, { ...photosInput, skipPets }, context)).ok).toBe(true);

    expect(petEvents(events)).toEqual([expect.objectContaining({ step: 'photo-pets-skipped', data: { root: '/drive', reason } })]);
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it('reports a failed pass without failing the run and frees the write resource', async () => {
    const deps = await buildDeps({ pets: true });
    vi.spyOn(deps.petEngine, 'load').mockResolvedValue({ ok: false, error: appError('provider_error', 'pet engine failed to load') });
    const { context, events } = recorder();

    expect((await runPhotoProcess(deps, photosInput, context)).ok).toBe(true);

    expect(petEvents(events).at(-1)).toMatchObject({ step: 'photo-pets-skipped', data: { reason: 'failed', code: 'provider_error' } });
    expect(await deps.jobs.acquireResource('faces-write')).toMatchObject({ ok: true });
  });

  it('carries skipPets through the photo job', async () => {
    const deps = await buildDeps({ pets: true });
    expect((await enqueuePhotoProcess(deps, { ...photosInput, skipPets: true })).ok).toBe(true);
    expect(petEvents(deps.jobs.progressEvents)).toEqual([expect.objectContaining({ step: 'photo-pets-skipped' })]);
  });
});
