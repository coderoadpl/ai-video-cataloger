import { describe, expect, it, vi } from 'vitest';

import {
  deleteWhisperModel,
  downloadWhisperModel,
  faceArtifactsStatus,
  installPetArtifacts,
  installWhisperRuntime,
  listWhisperModels,
  localAiRequirements,
  petArtifactsStatus,
  pullLocalAiModel,
  removeLocalAiModel,
  removePetArtifacts,
  stopLocalAiDaemon,
  useWhisperModel,
} from './models.js';
import { InMemoryConfig, InMemoryDownloads, InMemoryGlobalCatalogStore, InMemoryJobs, InMemoryLocalAi } from '../../../test/server/usecases/test-fakes.js';
import { FACE_ARTIFACT_IDS, FILE_ARTIFACT_IDS, PET_ARTIFACT_IDS, appError, err, ok } from '@core/domain/index.js';

const modelDeps = () => ({
  config: new InMemoryConfig(),
  downloads: new InMemoryDownloads(),
  globalCatalog: new InMemoryGlobalCatalogStore(),
  jobs: new InMemoryJobs(),
  localAi: new InMemoryLocalAi(),
});

describe('model use-cases', () => {
  it('lists whisper models with downloaded and active flags', async () => {
    const config = new InMemoryConfig();
    const downloads = new InMemoryDownloads();
    downloads.downloaded.add('small');
    await config.set({ kind: 'home' }, 'whisper_model', 'small');

    const result = await listWhisperModels({ config, downloads, jobs: new InMemoryJobs(), localAi: new InMemoryLocalAi() });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.models).toEqual(
      expect.arrayContaining([{ name: 'small', size: '466MB', downloaded: true, active: true }]),
    );
  });

  it('marks truncated face artifacts unready with a force reinstall remedy', async () => {
    const downloads = new InMemoryDownloads();
    downloads.downloadedArtifacts.add('face-detector/yunet-2023mar');
    downloads.fileArtifactSizes.set('face-detector/yunet-2023mar', 1);
    const result = await faceArtifactsStatus({
      config: new InMemoryConfig(),
      downloads,
      jobs: new InMemoryJobs(),
      localAi: new InMemoryLocalAi(),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.ready).toBe(false);
    expect(result.value.artifacts[0]).toMatchObject({
      artifactId: 'face-detector/yunet-2023mar',
      downloaded: false,
      reason: 'Expected 232589 bytes but found 1.',
      remedy: 'Run: ai-video-cataloger models faces install --force',
    });
  });

  it('reports the pet pack with its own remedy, separately from the face pack', async () => {
    const deps = modelDeps();

    const missing = await petArtifactsStatus(deps);
    expect(missing).toMatchObject({
      ok: true,
      value: {
        ready: false,
        artifacts: [
          { artifactId: 'pet-detector/dfine-s-coco', remedy: 'Run: ai-video-cataloger models pets install --force' },
          { artifactId: 'pet-embedder/dinov2-small', remedy: 'Run: ai-video-cataloger models pets install --force' },
        ],
      },
    });
  });

  it('installs only the pet pack through its own job kind and resource key', async () => {
    const deps = modelDeps();

    const accepted = await installPetArtifacts(deps, { force: false });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const job = await deps.jobs.waitForJob(accepted.value.jobId);

    expect(job).toMatchObject({ ok: true, value: { kind: 'pet_artifact_download', status: 'completed', resourceKey: 'pet-artifacts' } });
    expect([...deps.downloads.downloadedArtifacts].sort()).toEqual(['pet-detector/dfine-s-coco', 'pet-embedder/dinov2-small']);
    expect(await petArtifactsStatus(deps)).toMatchObject({ ok: true, value: { ready: true } });
  });

  it('refuses to remove the pet pack without force and leaves the face pack alone', async () => {
    const deps = modelDeps();
    for (const id of FILE_ARTIFACT_IDS) deps.downloads.downloadedArtifacts.add(id);

    expect(await removePetArtifacts(deps, { force: false })).toMatchObject({ ok: false, error: { code: 'confirmation_required' } });
    expect(deps.downloads.downloadedArtifacts.size).toBe(FILE_ARTIFACT_IDS.length);

    expect(await removePetArtifacts(deps, { force: true })).toEqual(ok({ removed: [...PET_ARTIFACT_IDS] }));
    expect([...deps.downloads.downloadedArtifacts].sort()).toEqual([...FACE_ARTIFACT_IDS].sort());
    expect(await removePetArtifacts(deps, { force: true })).toEqual(ok({ removed: [] }));
  });

  it('refuses to remove the pet pack while it is held instead of waiting for it', async () => {
    const deps = modelDeps();
    for (const id of PET_ARTIFACT_IDS) deps.downloads.downloadedArtifacts.add(id);
    const held = await deps.jobs.acquireResource('pet-artifacts');
    if (!held.ok) throw new Error(held.error.message);

    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(deps.downloads.downloadedArtifacts.size).toBe(PET_ARTIFACT_IDS.length);

    held.value();
    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: true });
    expect(deps.downloads.downloadedArtifacts.size).toBe(0);
    expect(await installPetArtifacts(deps, { force: false })).toMatchObject({ ok: true });
  });

  it.each([
    { kind: 'pet_artifact_download', resourceKey: 'pet-artifacts', status: 'running' },
    { kind: 'pets_index', resourceKey: 'faces-write', status: 'queued' },
    { kind: 'pets_index', resourceKey: 'faces-write', status: 'running' },
  ] as const)('refuses to remove the pet pack under a $status $kind job', async ({ kind, resourceKey, status }) => {
    const deps = modelDeps();
    for (const id of PET_ARTIFACT_IDS) deps.downloads.downloadedArtifacts.add(id);
    const job = {
      jobId: 'job-pets', kind, resourceKey, progress: null, progressEvents: [], error: null,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    deps.jobs.addJob({ ...job, status });

    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(deps.downloads.downloadedArtifacts.size).toBe(PET_ARTIFACT_IDS.length);

    deps.jobs.addJob({ ...job, status: 'completed' });
    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: true });
  });

  it('answers conflict while another process holds the catalog, and releases its own lease afterwards', async () => {
    const deps = modelDeps();
    for (const id of PET_ARTIFACT_IDS) deps.downloads.downloadedArtifacts.add(id);
    const acquireLease = vi.spyOn(deps.globalCatalog, 'acquireLease').mockResolvedValueOnce(err(appError('catalog_locked', 'Catalog is in use by gui')));

    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining('Catalog is in use by gui') },
    });
    expect(deps.downloads.downloadedArtifacts.size).toBe(PET_ARTIFACT_IDS.length);

    acquireLease.mockResolvedValueOnce(err(appError('read_error', 'disk failed')));
    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: false, error: { code: 'read_error' } });

    const releaseLease = vi.spyOn(deps.globalCatalog, 'releaseLease');
    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: true });
    expect(releaseLease).toHaveBeenCalledOnce();
    expect(await deps.jobs.acquireResource('pet-artifacts')).toMatchObject({ ok: true });
  });

  it('uses jobs for long-running downloads and local model pulls', async () => {
    const deps = {
      config: new InMemoryConfig(),
      downloads: new InMemoryDownloads(),
      jobs: new InMemoryJobs(),
      localAi: new InMemoryLocalAi(),
    };

    const whisper = await downloadWhisperModel(deps, { modelName: 'base', force: false });
    const local = await pullLocalAiModel(deps, { tag: 'gemma3:12b' });
    const runtime = await installWhisperRuntime({
      ...deps,
      whisperRuntime: {
        status: () => Promise.resolve(ok({
          available: false,
          path: null,
          source: null,
          version: null,
          managedInstalled: false,
          buildToolsAvailable: true,
          missingBuildTools: [],
        })),
        install: () => Promise.resolve(ok({ path: '/bin/whisper', version: 'v1.9.1', installed: true })),
      },
    });
    const listed = await deps.jobs.list();

    expect(whisper).toEqual({ ok: true, value: { jobId: 'job-1' } });
    expect(local).toEqual({ ok: true, value: { jobId: 'job-2' } });
    expect(runtime).toEqual({ ok: true, value: { jobId: 'job-3' } });
    expect(listed).toMatchObject({
      ok: true,
      value: [
        { resourceKey: 'whisper-model:base' },
        { resourceKey: 'local-ai:gemma3:12b' },
        { resourceKey: 'whisper-runtime-install' },
      ],
    });
  });

  it('rejects duplicate jobs that target the same model or runtime resource', async () => {
    const jobs = new InMemoryJobs();
    for (const [jobId, kind, resourceKey] of [
      ['existing-whisper', 'whisper_download', 'whisper-model:base'],
      ['existing-local', 'local_ai_pull', 'local-ai:gemma3:12b'],
      ['existing-runtime', 'whisper_runtime_install', 'whisper-runtime-install'],
    ] as const) {
      jobs.addJob({
        jobId,
        kind,
        resourceKey,
        status: 'running',
        progress: null,
        progressEvents: [],
        error: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    }
    const deps = {
      config: new InMemoryConfig(),
      downloads: new InMemoryDownloads(),
      jobs,
      localAi: new InMemoryLocalAi(),
    };
    const whisperRuntime = {
      status: () => Promise.resolve(ok({
        available: false,
        path: null,
        source: null,
        version: null,
        managedInstalled: false,
        buildToolsAvailable: true,
        missingBuildTools: [],
      })),
      install: () => Promise.resolve(ok({ path: '/bin/whisper', version: 'v1.9.1', installed: true })),
    };

    const whisper = await downloadWhisperModel(deps, { modelName: 'base', force: false });
    const local = await pullLocalAiModel(deps, { tag: 'gemma3:12b' });
    const runtime = await installWhisperRuntime({ ...deps, whisperRuntime });

    expect(whisper).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(local).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(runtime).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('sets the active whisper model and reports whether it is downloaded', async () => {
    const downloads = new InMemoryDownloads();
    downloads.downloaded.add('base');
    const deps = { config: new InMemoryConfig(), downloads, jobs: new InMemoryJobs(), localAi: new InMemoryLocalAi() };

    const result = await useWhisperModel(deps, { modelName: 'base' });

    expect(result).toEqual({ ok: true, value: { model: 'base', size: '142MB', downloaded: true } });
  });

  it('requires force before deleting whisper models', async () => {
    const deps = {
      config: new InMemoryConfig(),
      downloads: new InMemoryDownloads(),
      jobs: new InMemoryJobs(),
      localAi: new InMemoryLocalAi(),
    };

    const result = await deleteWhisperModel(deps, { modelName: 'base', force: false });

    expect(result).toMatchObject({ ok: false, error: { code: 'confirmation_required' } });
  });

  it('reports local AI requirements and daemon actions', async () => {
    const localAi = new InMemoryLocalAi();
    localAi.statusValue = { runtimeUp: true, runtimeVersion: '2.0.0', installedModels: ['gemma3:12b'] };
    const deps = { config: new InMemoryConfig(), downloads: new InMemoryDownloads(), jobs: new InMemoryJobs(), localAi };

    const requirements = await localAiRequirements(deps);
    const removed = await removeLocalAiModel(deps, { tag: 'gemma3:12b' });
    const stopped = await stopLocalAiDaemon(deps);

    expect(requirements.ok).toBe(true);
    if (!requirements.ok) throw new Error(requirements.error.message);
    expect(requirements.value.runtimeVersion).toBe('2.0.0');
    expect(requirements.value.tiers).toEqual(
      expect.arrayContaining([
        {
          tag: 'gemma3:12b',
          label: 'Gemma 3 12B standard',
          downloadGB: 8.1,
          minTotalMemGB: 16,
          supportLevel: 'ok',
          installed: true,
          recommended: true,
        },
      ]),
    );
    expect(removed).toEqual({ ok: true, value: { tag: 'gemma3:12b', status: 'removed' } });
    expect(stopped).toEqual({ ok: true, value: { stopped: true } });
  });

  it('reports manifest-backed model data as installed while the runtime is unreachable', async () => {
    const localAi = new InMemoryLocalAi();
    localAi.statusValue = { runtimeUp: false, runtimeVersion: '2.0.0', installedModels: ['gemma3:12b'] };
    const deps = { config: new InMemoryConfig(), downloads: new InMemoryDownloads(), jobs: new InMemoryJobs(), localAi };

    const requirements = await localAiRequirements(deps);

    expect(requirements.ok).toBe(true);
    if (!requirements.ok) throw new Error(requirements.error.message);
    expect(requirements.value.runtimeUp).toBe(false);
    expect(requirements.value.tiers.find((tier) => tier.tag === 'gemma3:12b')).toMatchObject({ installed: true });
  });

  it('reports a model as missing while the runtime is unreachable without a manifest', async () => {
    const localAi = new InMemoryLocalAi();
    localAi.statusValue = { runtimeUp: false, runtimeVersion: '2.0.0', installedModels: [] };
    const deps = { config: new InMemoryConfig(), downloads: new InMemoryDownloads(), jobs: new InMemoryJobs(), localAi };

    const requirements = await localAiRequirements(deps);

    expect(requirements.ok).toBe(true);
    if (!requirements.ok) throw new Error(requirements.error.message);
    expect(requirements.value.tiers.find((tier) => tier.tag === 'gemma3:12b')).toMatchObject({ installed: false });
  });

  it('blocks known local model pulls when hardware is insufficient', async () => {
    const localAi = new InMemoryLocalAi();
    localAi.machineValue = { platform: 'darwin', arch: 'arm64', ramGb: 8 };
    const deps = { config: new InMemoryConfig(), downloads: new InMemoryDownloads(), jobs: new InMemoryJobs(), localAi };

    const result = await pullLocalAiModel(deps, { tag: 'gemma3:12b' });

    expect(result).toMatchObject({ ok: false, error: { code: 'hw_requirements_not_met' } });
  });

  it('does not begin model download progress until the runtime is ready', async () => {
    const jobs = new InMemoryJobs();
    const localAi = new InMemoryLocalAi();
    let stepsBeforeRuntimeReady: string[] = [];
    localAi.beforeRuntimeReady = () => {
      stepsBeforeRuntimeReady = jobs.progressEvents.map((event) => event.step);
    };
    const deps = { config: new InMemoryConfig(), downloads: new InMemoryDownloads(), jobs, localAi };

    await pullLocalAiModel(deps, { tag: 'gemma3:12b' });

    expect(stepsBeforeRuntimeReady).toEqual(['runtime_setup']);
    expect(jobs.progressEvents.map((event) => event.step)).toEqual([
      'runtime_setup',
      'model_download',
      'model_download',
      'model_download',
    ]);
  });
});
