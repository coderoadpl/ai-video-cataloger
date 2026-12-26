import {
  FACE_ARTIFACTS,
  LOCAL_AI_HARDWARE_TIERS,
  PET_ARTIFACTS,
  WHISPER_MODELS,
  appError,
  getLocalAiSupportLevel,
  ok,
  whisperModelNameSchema,
  type AppError,
  type ConfigKey,
  type FileArtifact,
  type FileArtifactId,
  type LocalAiHardwareTier,
  type Result,
  type WhisperModelName,
} from '@core/domain/index.js';

import { JOB_CANCELLED_ERROR_MESSAGE, PET_ARTIFACTS_RESOURCE } from '../ports.js';
import type {
  ConfigStore,
  FileArtifactStatus,
  GlobalCatalogStore,
  JobKind,
  JobsPort,
  LocalAiRuntimePort,
  ModelDownloadPort,
  WhisperRuntimePort,
  WhisperRuntimeStatus,
} from '../ports.js';

export interface ModelsDeps {
  config: ConfigStore;
  downloads: ModelDownloadPort;
  jobs: JobsPort;
  localAi: LocalAiRuntimePort;
}

type WhisperRuntimeDeps = ModelsDeps & { whisperRuntime: WhisperRuntimePort };

export interface WhisperModelListEntry {
  name: WhisperModelName;
  size: string;
  downloaded: boolean;
  active: boolean;
}

export interface WhisperModelsListOutput {
  models: WhisperModelListEntry[];
}

export interface FaceArtifactListEntry {
  artifactId: FileArtifactId;
  filename: string;
  bytes: number | null;
  sha256: string;
  url: string;
  license: string;
  path: string;
  downloaded: boolean;
  valid: boolean;
  sizeBytes: number | null;
  actualSha256: string | null;
  reason: string | null;
  remedy: string | null;
}

export interface FaceArtifactsStatusOutput {
  artifacts: FaceArtifactListEntry[];
  ready: boolean;
}

export interface JobAcceptedOutput {
  jobId: string;
}

export const whisperRuntimeStatus = (deps: WhisperRuntimeDeps): Promise<Result<WhisperRuntimeStatus, AppError>> =>
  deps.whisperRuntime.status();

export const installWhisperRuntime = (
  deps: WhisperRuntimeDeps,
): Promise<Result<JobAcceptedOutput, AppError>> =>
  deps.jobs.enqueue({
    kind: 'whisper_runtime_install',
    payload: {},
    resourceKey: 'whisper-runtime-install',
    run: async (context) => {
      const started = await context.reportProgress({ step: 'runtime_setup', percentage: 0 });
      if (!started.ok) return started;
      const installed = await deps.whisperRuntime.install({
        signal: context.signal,
        onProgress: (progress) => context.reportProgress({
          step: 'runtime_setup',
          percentage: progress.percentage,
          data: {
            phase: progress.phase,
            ...(progress.artifact === undefined ? {} : { artifact: progress.artifact }),
          },
        }),
      });
      if (context.signal.aborted) return { ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) };
      if (!installed.ok) return installed;
      const completed = await context.reportProgress({ step: 'runtime_setup', percentage: 100 });
      if (!completed.ok) return completed;
      return ok(installed.value);
    },
  });

export interface WhisperModelDeleteOutput {
  model: WhisperModelName;
  path: string;
  deleted: boolean;
}

export interface WhisperModelUseOutput {
  model: WhisperModelName;
  size?: string;
  downloaded: boolean;
}

export interface LocalAiRequirementsOutput {
  machine: {
    platform: string;
    arch: string;
    totalMemGB: number;
    appleSilicon: boolean;
  };
  runtimeUp: boolean;
  runtimeVersion: string;
  tiers: {
    tag: string;
    label: string;
    downloadGB: number;
    minTotalMemGB: number;
    supportLevel: 'ok' | 'insufficient-ram' | 'unsupported-platform';
    installed: boolean;
    recommended: boolean;
  }[];
}

export const listWhisperModels = async (deps: ModelsDeps): Promise<Result<WhisperModelsListOutput, AppError>> => {
  const activeKey: ConfigKey = 'whisper_model';
  const active = await deps.config.get({ kind: 'home' }, activeKey);
  if (!active.ok) return active;
  const activeModel = normalizeActiveModel(active.value);

  const models: WhisperModelListEntry[] = [];
  for (const model of Object.values(WHISPER_MODELS)) {
    const downloaded = await deps.downloads.isWhisperModelDownloaded(model.name);
    if (!downloaded.ok) return downloaded;
    models.push({
      name: model.name,
      size: model.size,
      downloaded: downloaded.value,
      active: model.name === activeModel,
    });
  }

  return ok({ models });
};

interface ArtifactPack {
  jobKind: Extract<JobKind, 'face_artifact_download' | 'pet_artifact_download'>;
  resourceKey: string;
  artifacts: readonly FileArtifact[];
}

const FACE_PACK: ArtifactPack = { jobKind: 'face_artifact_download', resourceKey: 'face-artifacts', artifacts: FACE_ARTIFACTS };

const PET_PACK: ArtifactPack = { jobKind: 'pet_artifact_download', resourceKey: PET_ARTIFACTS_RESOURCE, artifacts: PET_ARTIFACTS };

const artifactsStatus = async (
  deps: Pick<ModelsDeps, 'downloads'>,
  pack: ArtifactPack,
): Promise<Result<FaceArtifactsStatusOutput, AppError>> => {
  const artifacts: FaceArtifactListEntry[] = [];
  for (const artifact of pack.artifacts) {
    const status = await deps.downloads.fileArtifactStatus(artifact);
    if (!status.ok) return status;
    artifacts.push(faceArtifactEntry(deps, artifact, status.value));
  }
  return ok({
    artifacts,
    ready: artifacts.every((artifact) => artifact.valid),
  });
};

const installArtifacts = (
  deps: ModelsDeps,
  pack: ArtifactPack,
  input: { force: boolean },
): Promise<Result<JobAcceptedOutput, AppError>> =>
  deps.jobs.enqueue({
    kind: pack.jobKind,
    payload: { force: input.force },
    resourceKey: pack.resourceKey,
    run: async (context) => {
      const started = await context.reportProgress({ step: 'downloading', percentage: 0 });
      if (!started.ok) return started;
      let index = 0;
      for (const artifact of pack.artifacts) {
        index += 1;
        const downloaded = await deps.downloads.downloadFileArtifact(artifact, {
          force: input.force,
          signal: context.signal,
          onProgress: (progress) => {
            void context.reportProgress({
              step: 'downloading',
              ...(progress.percentage === null ? {} : { percentage: progress.percentage }),
              current: index,
              total: pack.artifacts.length,
              data: {
                artifactId: progress.artifactId,
                downloadedBytes: progress.downloadedBytes,
                totalBytes: progress.totalBytes,
                speed: progress.speed,
              },
            });
          },
        });
        if (context.signal.aborted) return { ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) };
        if (!downloaded.ok) return downloaded;
      }
      const status = await artifactsStatus(deps, pack);
      if (!status.ok) return status;
      const completed = await context.reportProgress({ step: 'downloading', percentage: 100 });
      if (!completed.ok) return completed;
      return ok(status.value);
    },
  });

export const faceArtifactsStatus = (deps: ModelsDeps): Promise<Result<FaceArtifactsStatusOutput, AppError>> =>
  artifactsStatus(deps, FACE_PACK);

export const installFaceArtifacts = (
  deps: ModelsDeps,
  input: { force: boolean },
): Promise<Result<JobAcceptedOutput, AppError>> => installArtifacts(deps, FACE_PACK, input);

export const petArtifactsStatus = (deps: ModelsDeps): Promise<Result<FaceArtifactsStatusOutput, AppError>> =>
  artifactsStatus(deps, PET_PACK);

export const installPetArtifacts = (
  deps: ModelsDeps,
  input: { force: boolean },
): Promise<Result<JobAcceptedOutput, AppError>> => installArtifacts(deps, PET_PACK, input);

const deletePetArtifacts = async (downloads: ModelDownloadPort): Promise<Result<{ removed: FileArtifactId[] }, AppError>> => {
  const removed: FileArtifactId[] = [];
  for (const artifact of PET_ARTIFACTS) {
    const deleted = await downloads.deleteFileArtifact(artifact);
    if (!deleted.ok) return deleted;
    if (deleted.value.deleted) removed.push(artifact.id);
  }
  return ok({ removed });
};

export const removePetArtifacts = async (
  deps: Pick<ModelsDeps, 'downloads' | 'jobs'> & { globalCatalog: Pick<GlobalCatalogStore, 'acquireLease' | 'releaseLease'> },
  input: { force: boolean },
): Promise<Result<{ removed: FileArtifactId[] }, AppError>> => {
  if (!input.force) return { ok: false, error: appError('confirmation_required', 'Removal requires --force flag') };
  const inUse = appError('conflict', 'The pet models are in use. Try again when the pet indexing or download finishes.');
  const jobs = await deps.jobs.list();
  if (!jobs.ok) return jobs;
  if (jobs.value.some((job) => job.kind === 'pets_index' && (job.status === 'queued' || job.status === 'running'))) {
    return { ok: false, error: inUse };
  }
  const claim = await deps.jobs.acquireResource(PET_ARTIFACTS_RESOURCE, undefined, () => Promise.resolve({ ok: false, error: inUse }));
  if (!claim.ok) return claim;
  try {
    // WHY: jobs are visible only inside one process; a pet pass in another one shows up as its catalog lease.
    const lease = await deps.globalCatalog.acquireLease();
    if (!lease.ok) {
      return lease.error.code === 'catalog_locked'
        ? { ok: false, error: appError('conflict', `The pet models may be in use. ${lease.error.message}`, lease.error.details) }
        : lease;
    }
    try {
      return await deletePetArtifacts(deps.downloads);
    } finally {
      await deps.globalCatalog.releaseLease();
    }
  } finally {
    claim.value();
  }
};

export const downloadWhisperModel = async (
  deps: ModelsDeps,
  input: { modelName: WhisperModelName; force: boolean },
): Promise<Result<JobAcceptedOutput, AppError>> =>
  deps.jobs.enqueue({
    kind: 'whisper_download',
    payload: { modelName: input.modelName, force: input.force },
    resourceKey: `whisper-model:${input.modelName}`,
    run: async (context) => {
      const started = await context.reportProgress({ step: 'downloading', percentage: 0 });
      if (!started.ok) return started;
      const downloaded = await deps.downloads.downloadWhisperModel(input.modelName, {
        force: input.force,
        signal: context.signal,
        onProgress: (progress) => {
          void context.reportProgress({
            step: 'downloading',
            ...(progress.percentage === null ? {} : { percentage: progress.percentage }),
            data: {
              downloadedBytes: progress.downloadedBytes,
              totalBytes: progress.totalBytes,
              speed: progress.speed,
            },
          });
        },
      });
      if (context.signal.aborted) return { ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) };
      if (!downloaded.ok) return downloaded;
      const completed = await context.reportProgress({ step: 'downloading', percentage: 100 });
      if (!completed.ok) return completed;
      return ok(downloaded.value);
    },
  });

export const deleteWhisperModel = async (
  deps: ModelsDeps,
  input: { modelName: WhisperModelName; force: boolean },
): Promise<Result<WhisperModelDeleteOutput, AppError>> => {
  if (!input.force) {
    return { ok: false, error: appError('confirmation_required', 'Deletion requires --force flag') };
  }
  const deleted = await deps.downloads.deleteWhisperModel(input.modelName, { force: input.force });
  if (!deleted.ok) return deleted;
  return ok(deleted.value);
};

export const useWhisperModel = async (
  deps: ModelsDeps,
  input: { modelName: WhisperModelName },
): Promise<Result<WhisperModelUseOutput, AppError>> => {
  const activeKey: ConfigKey = 'whisper_model';
  const saved = await deps.config.set({ kind: 'home' }, activeKey, input.modelName);
  if (!saved.ok) return saved;
  const downloaded = await deps.downloads.isWhisperModelDownloaded(input.modelName);
  if (!downloaded.ok) return downloaded;
  return ok({
    model: input.modelName,
    size: WHISPER_MODELS[input.modelName].size,
    downloaded: downloaded.value,
  });
};

export const localAiRequirements = async (
  deps: ModelsDeps,
): Promise<Result<LocalAiRequirementsOutput, AppError>> => {
  const machine = await deps.localAi.machine();
  if (!machine.ok) return machine;
  const status = await deps.localAi.status();
  if (!status.ok) return status;
  const recommended = recommendTier(machine.value);
  const appleSilicon = machine.value.platform === 'darwin' && machine.value.arch === 'arm64';

  return ok({
    machine: {
      platform: machine.value.platform,
      arch: machine.value.arch,
      totalMemGB: machine.value.ramGb,
      appleSilicon,
    },
    runtimeUp: status.value.runtimeUp,
    runtimeVersion: status.value.runtimeVersion,
    tiers: Object.values(LOCAL_AI_HARDWARE_TIERS).map((tier) => ({
      tag: tier.tag,
      label: tier.label,
      downloadGB: tier.downloadGb,
      minTotalMemGB: tier.minimumRamGb,
      supportLevel: getLocalAiSupportLevel(tier, machine.value),
      installed: isInstalled(status.value.installedModels, tier.tag),
      recommended: recommended?.tag === tier.tag,
    })),
  });
};

export const pullLocalAiModel = async (
  deps: ModelsDeps,
  input: { tag: string },
): Promise<Result<JobAcceptedOutput, AppError>> => {
  const machine = await deps.localAi.machine();
  if (!machine.ok) return machine;
  const tier = findTier(input.tag);
  if (tier !== null && getLocalAiSupportLevel(tier, machine.value) !== 'ok') {
    return {
      ok: false,
      error: appError('hw_requirements_not_met', `Hardware requirements not met for ${input.tag}`, {
        tag: input.tag,
        machine: machine.value,
      }),
    };
  }
  return deps.jobs.enqueue({
    kind: 'local_ai_pull',
    payload: { tag: input.tag },
    resourceKey: `local-ai:${input.tag}`,
    run: async (context) => {
      const runtime = await context.reportProgress({ step: 'runtime_setup', percentage: 0 });
      if (!runtime.ok) return runtime;
      let lastPercent = -1;
      const pulled = await deps.localAi.pull(input.tag, {
        signal: context.signal,
        onRuntimeReady: () => context.reportProgress({ step: 'model_download', percentage: 0 }),
        onProgress: (progress) => {
          if (progress.percentage === null || progress.percentage === lastPercent) return;
          lastPercent = progress.percentage;
          void context.reportProgress({
            step: 'model_download',
            percentage: progress.percentage,
            data: { tag: progress.tag, status: progress.status },
          });
        },
      });
      if (context.signal.aborted) return { ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) };
      if (!pulled.ok) return pulled;
      const completed = await context.reportProgress({ step: 'model_download', percentage: 100 });
      if (!completed.ok) return completed;
      return ok(pulled.value);
    },
  });
};

export const removeLocalAiModel = async (
  deps: ModelsDeps,
  input: { tag: string },
): Promise<Result<{ tag: string; status: 'removed' }, AppError>> =>
  deps.localAi.rm(input.tag);

export const stopLocalAiDaemon = async (
  deps: ModelsDeps,
): Promise<Result<{ stopped: boolean }, AppError>> =>
  deps.localAi.stopManagedDaemon();

const normalizeActiveModel = (value: string | null): WhisperModelName => {
  const parsed = whisperModelNameSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  return 'base';
};

const isInstalled = (installedModels: string[], tag: string): boolean =>
  installedModels.some((installed) => installed === tag || installed === `${tag}:latest`);

const findTier = (tag: string): LocalAiHardwareTier | null =>
  Object.values(LOCAL_AI_HARDWARE_TIERS).find((tier) => tier.tag === tag) ?? null;

const faceArtifactEntry = (
  deps: Pick<ModelsDeps, 'downloads'>,
  artifact: FileArtifact,
  status: FileArtifactStatus,
): FaceArtifactListEntry => ({
  artifactId: artifact.id,
  filename: artifact.filename,
  bytes: artifact.bytes,
  sha256: artifact.sha256,
  url: artifact.url,
  license: artifact.license,
  path: deps.downloads.fileArtifactPath(artifact),
  downloaded: status.downloaded && status.valid,
  valid: status.valid,
  sizeBytes: status.sizeBytes,
  actualSha256: status.sha256,
  reason: status.reason,
  remedy: status.remedy,
});

const recommendTier = (machine: { platform: string; arch: string; ramGb: number }): LocalAiHardwareTier | null => {
  const supported = Object.values(LOCAL_AI_HARDWARE_TIERS).filter(
    (tier) => getLocalAiSupportLevel(tier, machine) === 'ok',
  );
  if (supported.length === 0) return null;
  const preferred = supported.find((tier) => tier.tag === 'gemma3:12b') ?? null;
  if (preferred !== null) return preferred;
  return supported.reduce((best, tier) => (tier.minimumRamGb > best.minimumRamGb ? tier : best));
};
