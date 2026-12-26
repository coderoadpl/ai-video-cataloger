import {
  PET_ARTIFACTS,
  PET_ENGINE_VERSION,
  PET_QUALITY,
  appError,
  ok,
  petObsId,
  type AppError,
  type Result,
} from '@core/domain/index.js';

import {
  PET_ARTIFACTS_RESOURCE,
  type ConfigStore,
  type FileSystemPort,
  type GlobalCatalogStore,
  type JobExecutionContext,
  type JobsPort,
  type MediaPort,
  type ModelDownloadPort,
  type PetEnginePort,
  type PhotosStore,
} from '../ports.js';
import { withFaceMutation } from './faces.js';
import { appliedFailure, cleanupObservationCrops, isCropOfKind } from './subject-crops.js';
import { artifactsInstalled, ensureStoredSubjectsReachable, ensureSubjectEnabled, subjectEnabled, type SubjectGateDeps } from './subject-gates.js';
import {
  failAbortedIndex,
  runPhotoSubjectIndexPass,
  runSubjectIndexPass,
  type SubjectIndexOutput,
  type SubjectIndexer,
  type SubjectPhotoIndexOutput,
} from './subject-index.js';
import { report } from './subject-progress.js';
import { runSubjectReclusterPass, type SubjectReclusterOutput } from './subject-recluster.js';

export interface PetsIndexDeps {
  downloads: ModelDownloadPort;
  fs: FileSystemPort;
  globalCatalog: GlobalCatalogStore;
  jobs?: JobsPort | undefined;
  media: MediaPort;
  petEngine: PetEnginePort;
  photos?: PhotosStore | undefined;
}

export interface PetsDeps extends PetsIndexDeps {
  config: ConfigStore;
  jobs: JobsPort;
  photos: PhotosStore;
}

export interface PetsIndexOutput extends Omit<SubjectIndexOutput, 'created'> {
  petsCreated: number;
}

export type PhotoPetsIndexOutput = SubjectPhotoIndexOutput;

export type PetsReclusterOutput = SubjectReclusterOutput;

export interface PetsStatusOutput {
  enabled: boolean;
  artifactsInstalled: boolean;
  videosIndexed: number;
  videosProcessed: number;
  photosWithPets: number;
  photosProcessed: number;
  staleVideoFiles: number;
  stalePhotoFiles: number;
  petCount: number;
  observationCount: number;
}

export const petsEnabled = (deps: SubjectGateDeps, folder?: string | undefined): Promise<Result<boolean, AppError>> =>
  subjectEnabled(deps, 'pet', folder);

export const petArtifactsInstalled = (downloads: ModelDownloadPort): Promise<Result<boolean, AppError>> =>
  artifactsInstalled(downloads, PET_ARTIFACTS);

const petIndexer = (engine: PetEnginePort): SubjectIndexer => ({
  kind: 'pet',
  engineVersion: PET_ENGINE_VERSION,
  artifacts: PET_ARTIFACTS,
  artifactsMissingMessage: 'Pet artifacts are not installed',
  createdField: 'petsCreated',
  personIdPrefix: 'pet-',
  frameDirectory: 'pets',
  identityMinScore: PET_QUALITY.minScore,
  steps: {
    scanning: 'pets_scanning',
    extractingFrames: 'pets_extracting_frames',
    detecting: 'pets_detecting',
    fileFailed: 'pets_file_failed',
    clustering: 'pets_clustering',
    done: 'pets_done',
    photoScanning: 'photo-pets-scanning',
    photoDetecting: 'photo-pets-detecting',
    photoFileFailed: 'photo-pets-file-failed',
    photoSummary: 'photo-pets-summary',
  },
  obsId: petObsId,
  load: () => engine.load(),
  dispose: () => engine.dispose(),
  detect: async (frame, signal) => {
    const detections = await engine.detect(frame, signal);
    if (!detections.ok) return detections;
    return ok(detections.value.map((detection) => ({
      bbox: detection.bbox,
      score: detection.score,
      accepted: detection.score >= PET_QUALITY.minScore && detection.boxPx >= PET_QUALITY.minBoxPx,
      species: detection.species,
      capture: async (cropPath, captureSignal) => {
        const written = await engine.writeCrop(frame, detection, cropPath, captureSignal);
        if (!written.ok) return written;
        return engine.embed(frame, detection, captureSignal);
      },
    })));
  },
});

const withPetArtifacts = async <T>(
  deps: Pick<PetsIndexDeps, 'jobs'>,
  progress: JobExecutionContext | undefined,
  operation: () => Promise<Result<T, AppError>>,
): Promise<Result<T, AppError>> => {
  if (deps.jobs === undefined) return operation();
  const claim = await deps.jobs.acquireResource(PET_ARTIFACTS_RESOURCE, progress?.signal,
    () => report(progress, { step: 'pets_waiting', data: { resource: PET_ARTIFACTS_RESOURCE } }));
  if (!claim.ok) return claim;
  try {
    return await operation();
  } finally {
    claim.value();
  }
};

export const petsIndex = async (
  deps: PetsDeps,
  input: { root: string },
): Promise<Result<{ jobId: string }, AppError>> => {
  const enabled = await ensureSubjectEnabled(deps, 'pet', input.root);
  if (!enabled.ok) return enabled;
  return deps.jobs.enqueue({
    kind: 'pets_index',
    payload: input,
    resourceKey: 'faces-write',
    run: (context) => runPetsIndexJob(deps, { root: deps.fs.resolve(input.root) }, context),
  });
};

export const runPetsIndexPass = async (
  deps: PetsIndexDeps,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<PetsIndexOutput, AppError>> => {
  const pass = await withPetArtifacts(deps, progress, () => runSubjectIndexPass(deps, petIndexer(deps.petEngine), input, progress));
  if (!pass.ok) return pass;
  const { created, ...counts } = pass.value;
  return ok({ ...counts, petsCreated: created });
};

export const runPhotoPetsIndexPass = (
  deps: PetsIndexDeps & { photos: PhotosStore },
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<PhotoPetsIndexOutput, AppError>> =>
  withPetArtifacts(deps, progress, () => runPhotoSubjectIndexPass(deps, petIndexer(deps.petEngine), input, progress));

export const runPetsIndexJob = async (
  deps: PetsIndexDeps,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<PetsIndexOutput, AppError>> => failAbortedIndex(await runPetsIndexPass(deps, input, progress), 'pets');

export const petsRecluster = async (
  deps: PetsDeps,
  input: { dryRun: boolean },
): Promise<Result<{ jobId: string }, AppError>> => {
  const enabled = await ensureSubjectEnabled(deps, 'pet');
  if (!enabled.ok) return enabled;
  return deps.jobs.enqueue({
    kind: 'pets_recluster',
    payload: input,
    resourceKey: 'faces-write',
    run: (context) => runPetsReclusterPass(deps, input, context),
  });
};

export const runPetsReclusterPass = (
  deps: Pick<PetsDeps, 'globalCatalog'>,
  input: { dryRun: boolean },
  progress?: JobExecutionContext,
): Promise<Result<PetsReclusterOutput, AppError>> =>
  runSubjectReclusterPass(deps, { kind: 'pet', clusteringStep: 'pets_clustering', doneStep: 'pets_done' }, input, progress);

export const petsPurge = async (
  deps: PetsDeps,
  input: { force: boolean },
): Promise<Result<{ petsDeleted: number; observationsDeleted: number; cropPathsDeleted: number }, AppError>> => withFaceMutation(deps.jobs, async () => {
  const enabled = await ensureStoredSubjectsReachable(deps, 'pet');
  if (!enabled.ok) return enabled;
  if (!input.force) return { ok: false, error: appError('confirmation_required', 'Purge requires --force flag') };
  const cleared = await deps.photos.clearPhotoFaceIndex('pet');
  if (!cleared.ok) return cleared;
  const purged = await deps.globalCatalog.purgeFaces('pet');
  if (!purged.ok) return purged;
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  const photosFlushed = await deps.photos.flush();
  if (!photosFlushed.ok) return appliedFailure(photosFlushed.error, 'durability');
  const deleted = await cleanupObservationCrops(deps, purged.value.cropPaths.filter((cropPath) => isCropOfKind(deps, 'pet', cropPath)));
  if (!deleted.ok) return deleted;
  return ok({
    petsDeleted: purged.value.peopleDeleted,
    observationsDeleted: purged.value.observationsDeleted,
    cropPathsDeleted: deleted.value,
  });
});

export const petsStatus = async (deps: Omit<PetsDeps, 'petEngine' | 'media' | 'jobs'>): Promise<Result<PetsStatusOutput, AppError>> => {
  const enabled = await petsEnabled(deps);
  if (!enabled.ok) return enabled;
  const installed = await petArtifactsInstalled(deps.downloads);
  if (!installed.ok) return installed;
  const counts = await deps.globalCatalog.faceStatus('pet');
  if (!counts.ok) return counts;
  const videosProcessed = await deps.globalCatalog.countFaceIndexFiles('pet');
  if (!videosProcessed.ok) return videosProcessed;
  const photosProcessed = await deps.photos.countPhotoFaceIndexFiles('pet');
  if (!photosProcessed.ok) return photosProcessed;
  const stalePhotoFiles = await deps.photos.countStalePhotoFaceIndexFiles(PET_ENGINE_VERSION, 'pet');
  if (!stalePhotoFiles.ok) return stalePhotoFiles;
  return ok({
    enabled: enabled.value,
    artifactsInstalled: installed.value,
    videosIndexed: counts.value.videosIndexed,
    videosProcessed: videosProcessed.value,
    photosWithPets: counts.value.photosWithFaces,
    photosProcessed: photosProcessed.value,
    staleVideoFiles: counts.value.staleVersionFiles,
    stalePhotoFiles: stalePhotoFiles.value,
    petCount: counts.value.people,
    observationCount: counts.value.observations,
  });
};
