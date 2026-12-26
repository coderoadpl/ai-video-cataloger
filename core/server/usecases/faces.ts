import {
  EXEMPLAR_BBOX_MIN_IOU,
  FACE_ARTIFACTS,
  FACE_ENGINE_VERSION,
  FACE_IDENTITY_MIN_SCORE,
  SUBJECT_KINDS,
  animalTraitsByPerson,
  appError,
  boxIoU,
  faceObsId,
  ok,
  parseFaceObsId,
  passesFaceQuality,
  planExemplarBackfill,
  totalsByPerson,
  type AppError,
  type ExemplarPlanObservation,
  type FaceObservationSummary,
  type Person,
  type PersonObservationTotals,
  type PetSpecies,
  type Result,
  type SubjectKind,
} from '@core/domain/index.js';

import type {
  AlignedFaceCrop,
  AnalyzedFileLocation,
  ConfigStore,
  FaceEnginePort,
  FaceFrameInput,
  FileSystemPort,
  GlobalCatalogStore,
  JobExecutionContext,
  JobsPort,
  MediaPort,
  ModelDownloadPort,
  PhotosStore,
  SubjectKindFilter,
} from '../ports.js';
import { photoArtifactsRoot, photoProxyPath } from './photo-artifacts.js';
import { appliedFailure, cleanupObservationCrops, prepareObservationCropPath, reanchorFaceCropPath } from './subject-crops.js';
import {
  artifactsInstalled,
  ensureStoredSubjectsReachable,
  ensureSubjectEnabled,
  storedSubjectsReachable,
  subjectEnabled,
  type StoredSubjectGateDeps,
} from './subject-gates.js';
import {
  failAbortedIndex,
  runPhotoSubjectIndexPass,
  runSubjectIndexPass,
  type SubjectIndexFailure,
  type SubjectIndexOutput,
  type SubjectIndexer,
} from './subject-index.js';
import { cancelled, cancelledOr, report } from './subject-progress.js';
import { runSubjectReclusterPass, type SubjectReclusterOutput } from './subject-recluster.js';

export { reanchorFaceCropPath } from './subject-crops.js';

export interface FacesDeps {
  config: ConfigStore;
  downloads: ModelDownloadPort;
  faceEngine: FaceEnginePort;
  fs: FileSystemPort;
  globalCatalog: GlobalCatalogStore;
  jobs: JobsPort;
  media: MediaPort;
  photos: PhotosStore;
}

export type FacesIndexDeps = Omit<FacesDeps, 'jobs' | 'photos'> & { photos?: PhotosStore | undefined };

export type FacesReclusterDeps = Pick<FacesDeps, 'config' | 'fs' | 'globalCatalog'>;

export type FacesPeopleDeps = Pick<FacesDeps, 'config' | 'fs' | 'globalCatalog' | 'photos'>;

export type FacesExemplarsDeps = Omit<FacesDeps, 'jobs'>;

export interface FacesExemplarsOutput {
  dryRun: boolean;
  people: number;
  peopleWithoutExemplarBefore: number;
  peopleWithoutExemplarAfter: number;
  filesPlanned: number;
  filesVisited: number;
  filesUnavailable: number;
  cropsPlanned: number;
  cropsWritten: number;
  cropPathsNormalized: number;
  detectionsMismatched: number;
  observationsUnaddressable: number;
  limitReached: boolean;
  elapsedMs: number;
}

export type FacesReclusterOutput = SubjectReclusterOutput;

export type FacesIndexFailure = SubjectIndexFailure;

export interface FacesIndexOutput extends Omit<SubjectIndexOutput, 'created'> {
  peopleCreated: number;
}

export type PhotoFacesIndexOutput = FacesIndexOutput['photo'];

export interface FacesStatusOutput {
  enabled: boolean;
  artifactsReady: boolean;
  people: number;
  observations: number;
  assignedObservations: number;
  unassignedObservations: number;
  filesIndexed: number;
  videosIndexed: number;
  photosWithFaces: number;
  photosProcessed: number;
  staleVersionFiles: number;
  stalePhotoFiles: number;
}

interface FacePersonView extends Person {
  fallbackIndex: number;
  observationCount: number;
  videoCount: number;
  photoCount: number;
  fileCounts: {
    video: number;
    photo: number;
  };
  exemplarCropPath: string | null;
  exemplarCropPaths: string[];
  species?: PetSpecies | undefined;
}

export const facesIndex = async (
  deps: FacesDeps,
  input: { root: string },
): Promise<Result<{ jobId: string }, AppError>> => {
  const enabled = await ensureFacesEnabled(deps, input.root);
  if (!enabled.ok) return enabled;
  return deps.jobs.enqueue({
    kind: 'faces_index',
    payload: input,
    resourceKey: 'faces-write',
    run: (context) => runFacesIndexJob(deps, { root: deps.fs.resolve(input.root) }, context),
  });
};

const faceIndexer = (engine: FaceEnginePort): SubjectIndexer => ({
  kind: 'face',
  engineVersion: FACE_ENGINE_VERSION,
  artifacts: FACE_ARTIFACTS,
  artifactsMissingMessage: 'Face artifacts are not installed',
  createdField: 'peopleCreated',
  personIdPrefix: 'person-',
  frameDirectory: 'faces',
  identityMinScore: FACE_IDENTITY_MIN_SCORE,
  steps: {
    scanning: 'faces_scanning',
    extractingFrames: 'faces_extracting_frames',
    detecting: 'faces_detecting',
    fileFailed: 'faces_file_failed',
    clustering: 'faces_clustering',
    done: 'faces_done',
    photoScanning: 'photo-faces-scanning',
    photoDetecting: 'photo-faces-detecting',
    photoFileFailed: 'photo-faces-file-failed',
    photoSummary: 'photo-faces-summary',
  },
  obsId: faceObsId,
  load: () => engine.load(),
  dispose: () => engine.dispose(),
  detect: async (frame, signal) => {
    const detections = await engine.detect(frame, signal);
    if (!detections.ok) return detections;
    const alignmentFrame = frame.kind === 'video-timestamp' ? frame.fallbackFrameJpegPath ?? frame : frame;
    return ok(detections.value.map((detection) => ({
      bbox: detection.bbox,
      score: detection.score,
      accepted: passesFaceQuality({ score: detection.score, boxPx: Math.min(detection.bbox.width, detection.bbox.height) }),
      capture: async (cropPath, captureSignal) => {
        const aligned = await engine.align(alignmentFrame, detection, captureSignal);
        if (!aligned.ok) return aligned;
        const written = await engine.writeCrop(aligned.value, cropPath, captureSignal);
        if (!written.ok) return written;
        return engine.embed(aligned.value, captureSignal);
      },
    })));
  },
});

export const runFacesIndexPass = async (
  deps: FacesIndexDeps,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<FacesIndexOutput, AppError>> => {
  const pass = await runSubjectIndexPass(deps, faceIndexer(deps.faceEngine), input, progress);
  if (!pass.ok) return pass;
  const { created, ...counts } = pass.value;
  return ok({ ...counts, peopleCreated: created });
};

export const runPhotoFacesIndexPass = (
  deps: FacesIndexDeps & { photos: PhotosStore },
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<PhotoFacesIndexOutput, AppError>> =>
  runPhotoSubjectIndexPass(deps, faceIndexer(deps.faceEngine), input, progress);

export const runFacesIndexJob = async (
  deps: FacesIndexDeps,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<FacesIndexOutput, AppError>> => failAbortedIndex(await runFacesIndexPass(deps, input, progress), 'faces');

export const facesRecluster = async (
  deps: FacesDeps,
  input: { dryRun: boolean },
): Promise<Result<{ jobId: string }, AppError>> => {
  const enabled = await ensureFacesEnabled(deps);
  if (!enabled.ok) return enabled;
  return deps.jobs.enqueue({
    kind: 'faces_recluster',
    payload: input,
    resourceKey: 'faces-write',
    run: (context) => runFacesReclusterPass(deps, input, context),
  });
};

export const facesExemplars = async (
  deps: FacesDeps,
  input: { dryRun: boolean; limit: number | null },
): Promise<Result<{ jobId: string }, AppError>> => {
  const enabled = await ensureFacesEnabled(deps);
  if (!enabled.ok) return enabled;
  return deps.jobs.enqueue({
    kind: 'faces_exemplars',
    payload: input,
    resourceKey: 'faces-write',
    run: (context) => runFacesExemplarsPass(deps, input, context),
  });
};

export const runFacesReclusterPass = (
  deps: FacesReclusterDeps,
  input: { dryRun: boolean },
  progress?: JobExecutionContext,
): Promise<Result<FacesReclusterOutput, AppError>> =>
  runSubjectReclusterPass(deps, { kind: 'face', clusteringStep: 'faces_clustering', doneStep: 'faces_done' }, input, progress);

const reachableKinds = async (deps: StoredSubjectGateDeps): Promise<Result<SubjectKind[], AppError>> => {
  const kinds: SubjectKind[] = [];
  for (const kind of SUBJECT_KINDS) {
    const reachable = await storedSubjectsReachable(deps, kind);
    if (!reachable.ok) return reachable;
    if (reachable.value) kinds.push(kind);
  }
  return ok(kinds);
};

const requestedKinds = async (deps: StoredSubjectGateDeps, kind: SubjectKindFilter): Promise<Result<SubjectKind[], AppError>> => {
  if (kind === 'all') {
    const kinds = await reachableKinds(deps);
    if (!kinds.ok || kinds.value.length > 0) return kinds;
  }
  const single = kind === 'all' ? 'face' : kind;
  const reachable = await ensureStoredSubjectsReachable(deps, single);
  return reachable.ok ? ok([single]) : reachable;
};

const KIND_NOUN: Record<SubjectKind, string> = { face: 'person', pet: 'pet' };

const ensureTargetsReachable = async (
  deps: FacesDeps,
  personIds: readonly string[],
  requestedKind?: SubjectKind | undefined,
): Promise<Result<void, AppError>> => {
  const kinds = new Set<SubjectKind>();
  for (const personId of personIds) {
    const person = await deps.globalCatalog.getPerson(personId);
    if (!person.ok) return person;
    if (person.value === null) continue;
    if (requestedKind !== undefined && person.value.kind !== requestedKind) {
      return { ok: false, error: appError('validation', `${personId} is a ${KIND_NOUN[person.value.kind]}, not a ${KIND_NOUN[requestedKind]}`) };
    }
    kinds.add(person.value.kind);
  }
  const [kind = requestedKind] = kinds;
  // WHY: an unknown target and a cross-kind pair have no kind to gate on; the store answers them.
  const allowed = await requestedKinds(deps, kind === undefined || kinds.size > 1 ? 'all' : kind);
  return allowed.ok ? ok(undefined) : allowed;
};

export const loadSubjectPeople = async (deps: FacesPeopleDeps, kind: SubjectKind) => {
  const people = await deps.globalCatalog.listPeople(kind);
  if (!people.ok) return people;
  const observations = await deps.globalCatalog.listFaceObservationSummaries(kind);
  if (!observations.ok) return observations;
  const hiddenVideos = await deps.globalCatalog.listHiddenFingerprints();
  if (!hiddenVideos.ok) return hiddenVideos;
  const hiddenPhotos = await deps.photos.listHiddenFingerprints();
  if (!hiddenPhotos.ok) return hiddenPhotos;
  const hidden = new Set([...hiddenVideos.value, ...hiddenPhotos.value]);
  const visible = observations.value.filter((observation) => !hidden.has(observation.fingerprint));
  const catalogDir = deps.fs.dirname(deps.globalCatalog.databasePath());
  return ok({ allPeople: people.value, visible, anchors: observations.value, people: buildVisiblePeople(people.value, visible, catalogDir), catalogDir });
};

export const facesPeople = async (
  deps: FacesPeopleDeps,
  input: { kind?: SubjectKindFilter | undefined } = {},
): Promise<Result<{ people: FacePersonView[] }, AppError>> => {
  const kinds = await requestedKinds(deps, input.kind ?? 'face');
  if (!kinds.ok) return kinds;
  const people: FacePersonView[] = [];
  for (const kind of kinds.value) {
    const loaded = await loadSubjectPeople(deps, kind);
    if (!loaded.ok) return loaded;
    people.push(...(kind === 'pet' ? withSpecies(loaded.value.people, loaded.value.anchors) : loaded.value.people));
  }
  return ok({ people });
};

const withSpecies = (people: readonly FacePersonView[], observations: readonly FaceObservationSummary[]): FacePersonView[] => {
  const traits = animalTraitsByPerson(observations);
  return people.map((person) => {
    const [species] = traits.get(person.personId)?.species ?? [];
    return species === undefined ? person : { ...person, species };
  });
};

export const buildVisiblePeople = (people: readonly Person[], observations: readonly FaceObservationSummary[], currentCatalogDir: string): FacePersonView[] => {
  const totals = totalsByPerson(observations);
  return people.map((person, index) => personView(person, totals.get(person.personId), currentCatalogDir, index))
    .filter((person) => person.observationCount > 0);
};

export const withFaceMutation = async <T>(jobs: JobsPort, operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> => {
  const acquired = await jobs.acquireResource('faces-write');
  if (!acquired.ok) return acquired;
  try {
    return await operation();
  } catch {
    return { ok: false, error: appError('internal', 'Face mutation failed') };
  } finally {
    acquired.value();
  }
};

export const facesName = async (
  deps: FacesDeps,
  input: { personId: string; displayName: string; kind?: SubjectKind | undefined },
): Promise<Result<{ personId: string; displayName: string; affectedFingerprints: string[] }, AppError>> => withFaceMutation(deps.jobs, async () => {
  const enabled = await ensureTargetsReachable(deps, [input.personId], input.kind);
  if (!enabled.ok) return enabled;
  const named = await deps.globalCatalog.setPersonName(input.personId, input.displayName.trim());
  if (!named.ok) return named;
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  return named;
});

export const facesMerge = async (
  deps: FacesDeps,
  input: { fromPersonId: string; toPersonId: string; kind?: SubjectKind | undefined },
): Promise<Result<{ fromPersonId: string; toPersonId: string; movedObservations: number; decisionsInvalidated: number; affectedFingerprints: string[] }, AppError>> => withFaceMutation(deps.jobs, async () => {
  const enabled = await ensureTargetsReachable(deps, [input.fromPersonId, input.toPersonId], input.kind);
  if (!enabled.ok) return enabled;
  if (input.fromPersonId === input.toPersonId) {
    return { ok: false, error: appError('validation', 'Cannot merge a person into itself') };
  }
  const merged = await deps.globalCatalog.mergePeople({ fromPersonId: input.fromPersonId, toPersonId: input.toPersonId });
  if (!merged.ok) return merged;
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  return merged;
});

export const facesForget = async (
  deps: FacesDeps,
  input: { personId: string; force: boolean; kind?: SubjectKind | undefined },
): Promise<Result<{ personId: string; deleted: boolean; cropPathsDeleted: number; affectedFingerprints: string[] }, AppError>> => withFaceMutation(deps.jobs, async () => {
  const enabled = await ensureTargetsReachable(deps, [input.personId], input.kind);
  if (!enabled.ok) return enabled;
  if (!input.force) return { ok: false, error: appError('confirmation_required', 'Forget requires --force flag') };
  const forgotten = await deps.globalCatalog.forgetPerson(input.personId);
  if (!forgotten.ok) return forgotten;
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  const deleted = await cleanupObservationCrops(deps, forgotten.value.cropPaths);
  if (!deleted.ok) return deleted;
  return ok({
    personId: forgotten.value.personId,
    deleted: forgotten.value.deleted,
    cropPathsDeleted: deleted.value,
    affectedFingerprints: forgotten.value.affectedFingerprints,
  });
});

export const facesPurge = async (
  deps: FacesDeps,
  input: { force: boolean },
): Promise<Result<{ peopleDeleted: number; observationsDeleted: number; cropPathsDeleted: number }, AppError>> => withFaceMutation(deps.jobs, async () => {
  const enabled = await ensureFacesEnabled(deps);
  if (!enabled.ok) return enabled;
  if (!input.force) return { ok: false, error: appError('confirmation_required', 'Purge requires --force flag') };
  const purged = await deps.globalCatalog.purgeFaces('face');
  if (!purged.ok) return purged;
  const flushed = await deps.globalCatalog.flush();
  if (!flushed.ok) return appliedFailure(flushed.error, 'durability');
  const deleted = await cleanupObservationCrops(deps, purged.value.cropPaths);
  if (!deleted.ok) return deleted;
  return ok({
    peopleDeleted: purged.value.peopleDeleted,
    observationsDeleted: purged.value.observationsDeleted,
    cropPathsDeleted: deleted.value,
  });
});

export const facesStatus = async (deps: FacesDeps): Promise<Result<FacesStatusOutput, AppError>> => {
  const enabled = await ensureFacesEnabled(deps);
  if (!enabled.ok) return enabled;
  const counts = await deps.globalCatalog.faceStatus('face');
  if (!counts.ok) return counts;
  const stalePhotoFiles = await deps.photos.countStalePhotoFaceIndexFiles(FACE_ENGINE_VERSION, 'face');
  if (!stalePhotoFiles.ok) return stalePhotoFiles;
  const photosProcessed = await deps.photos.countPhotoFaceIndexFiles('face');
  if (!photosProcessed.ok) return photosProcessed;
  const artifactsReady = await faceArtifactsInstalled(deps.downloads);
  if (!artifactsReady.ok) return artifactsReady;
  return ok({
    enabled: true,
    artifactsReady: artifactsReady.value,
    ...counts.value,
    photosProcessed: photosProcessed.value,
    stalePhotoFiles: stalePhotoFiles.value,
  });
};

type ExemplarSource =
  | { kind: 'video'; videoPath: string }
  | { kind: 'photo'; proxyPath: string };

const sourceEventData = (source: ExemplarSource): Record<string, string> =>
  source.kind === 'photo' ? { proxyPath: source.proxyPath } : { videoPath: source.videoPath };

const exemplarFrame = (source: ExemplarSource, frameTsS: number | null): FaceFrameInput | null => {
  if (source.kind === 'photo') return { kind: 'image-path', frameJpegPath: source.proxyPath };
  return frameTsS === null ? null : { kind: 'video-timestamp', videoPath: source.videoPath, timestampS: frameTsS };
};

const videoExemplarSource = async (
  deps: FacesExemplarsDeps,
  location: AnalyzedFileLocation | undefined,
): Promise<Result<ExemplarSource | null, AppError>> => {
  if (location === undefined || location.folderPath === null) return ok(null);
  const videoPath = deps.fs.join(location.folderPath, location.fileName);
  const exists = await deps.fs.exists(videoPath);
  if (!exists.ok) return exists;
  return ok(exists.value ? { kind: 'video', videoPath } : null);
};

const photoExemplarSource = async (
  deps: FacesExemplarsDeps,
  fingerprint: string,
): Promise<Result<ExemplarSource | null, AppError>> => {
  const photo = await deps.photos.getPhoto(fingerprint);
  if (!photo.ok) return photo;
  if (photo.value === null || photo.value.proxyState !== 'done') return ok(null);
  const proxyPath = photoProxyPath(deps.fs, photoArtifactsRoot(deps.fs, deps.photos), fingerprint);
  const exists = await deps.fs.exists(proxyPath);
  if (!exists.ok) return exists;
  return ok(exists.value ? { kind: 'photo', proxyPath } : null);
};

export const runFacesExemplarsPass = async (
  deps: FacesExemplarsDeps,
  input: { dryRun: boolean; limit: number | null },
  progress?: JobExecutionContext,
): Promise<Result<FacesExemplarsOutput, AppError>> => {
  const startedAt = Date.now();
  const artifactsReady = await faceArtifactsInstalled(deps.downloads);
  if (!artifactsReady.ok) return artifactsReady;
  if (!artifactsReady.value) return { ok: false, error: appError('model_not_installed', 'Face artifacts are not installed') };

  const people = await deps.globalCatalog.listPeople('face');
  if (!people.ok) return people;
  const observations = await deps.globalCatalog.listFaceObservations({ kind: 'face' });
  if (!observations.ok) return observations;

  const currentCatalogDir = deps.fs.dirname(deps.globalCatalog.databasePath());
  const planObservations: ExemplarPlanObservation[] = [];
  let cropPathsNormalized = 0;
  for (const observation of observations.value) {
    if (observation.personId === null) continue;
    let cropPath = observation.cropPath === null ? null : reanchorFaceCropPath(currentCatalogDir, observation.cropPath);
    if (cropPath !== null) {
      const exists = await deps.fs.exists(cropPath);
      if (!exists.ok) return exists;
      if (!exists.value) cropPath = null;
      else if (observation.cropPath !== cropPath && !input.dryRun) {
        const updated = await deps.globalCatalog.upsertFaceObservation({ ...observation, cropPath });
        if (!updated.ok) return updated;
        cropPathsNormalized += 1;
      } else if (observation.cropPath !== cropPath) {
        cropPathsNormalized += 1;
      }
    }
    planObservations.push({
      obsId: observation.obsId,
      fingerprint: observation.fingerprint,
      quality: observation.quality,
      cropPath,
      personId: observation.personId,
      frameTsS: observation.frameTsS,
      media: observation.media,
      bbox: observation.bbox,
    });
  }

  const plan = planExemplarBackfill(planObservations);

  const fingerprintsOrdered: string[] = [];
  const seenFingerprints = new Set<string>();
  for (const item of plan.items) {
    if (seenFingerprints.has(item.fingerprint)) continue;
    seenFingerprints.add(item.fingerprint);
    fingerprintsOrdered.push(item.fingerprint);
  }
  const limitReached = input.limit !== null && fingerprintsOrdered.length > input.limit;
  const selectedFingerprints = input.limit === null ? fingerprintsOrdered : fingerprintsOrdered.slice(0, input.limit);
  const selectedFingerprintSet = new Set(selectedFingerprints);
  const items = plan.items.filter((item) => selectedFingerprintSet.has(item.fingerprint));

  const mediaByFingerprint = new Map(observations.value.map((observation) => [observation.fingerprint, observation.media]));
  const locations = await deps.globalCatalog.listAnalyzedFileLocations(
    selectedFingerprints.filter((fingerprint) => mediaByFingerprint.get(fingerprint) !== 'photo'),
  );
  if (!locations.ok) return locations;
  const locationByFingerprint = new Map(locations.value.map((location) => [location.fingerprint, location]));

  const itemsByFingerprint = new Map<string, typeof items>();
  for (const item of items) {
    const bucket = itemsByFingerprint.get(item.fingerprint);
    if (bucket === undefined) itemsByFingerprint.set(item.fingerprint, [item]);
    else bucket.push(item);
  }

  const observationByObsId = new Map(observations.value.map((observation) => [observation.obsId, observation]));
  const cropPathByObsId = new Map<string, string>();

  let filesVisited = 0;
  let filesUnavailable = 0;
  let cropsWritten = 0;
  let detectionsMismatched = 0;

  try {
    for (let fileIndex = 0; fileIndex < selectedFingerprints.length; fileIndex += 1) {
      const fingerprint = selectedFingerprints[fileIndex];
      if (fingerprint === undefined) continue;
      const fingerprintItems = itemsByFingerprint.get(fingerprint) ?? [];
      const source = mediaByFingerprint.get(fingerprint) === 'photo'
        ? await photoExemplarSource(deps, fingerprint)
        : await videoExemplarSource(deps, locationByFingerprint.get(fingerprint));
      if (!source.ok) return source;
      if (source.value === null) {
        filesUnavailable += 1;
        continue;
      }
      const opening = await report(progress, {
        step: source.value.kind === 'photo' ? 'photo-faces-detecting' : 'faces_extracting_frames',
        current: fileIndex + 1,
        total: selectedFingerprints.length,
        data: { fingerprint, ...sourceEventData(source.value) },
      });
      if (!opening.ok) return opening;
      const cancellation = cancelled(progress);
      if (!cancellation.ok) return cancellation;
      if (input.dryRun) {
        filesVisited += 1;
        continue;
      }

      let undecodable = false;
      for (const item of fingerprintItems) {
        const frame = exemplarFrame(source.value, item.frameTsS);
        if (frame === null) continue;
        const detecting = await report(progress, {
          step: 'faces_detecting',
          current: fileIndex + 1,
          total: selectedFingerprints.length,
          data: { fingerprint, ...sourceEventData(source.value), frameTsS: item.frameTsS },
        });
        if (!detecting.ok) return detecting;
        const detections = await deps.faceEngine.detect(frame, progress?.signal);
        if (!detections.ok) {
          const cancelledDetection = cancelled(progress);
          if (!cancelledDetection.ok) return cancelledDetection;
          undecodable = true;
          break;
        }
        const detected = detections.value[item.detectionIndex - 1];
        if (detected === undefined || boxIoU(item.bbox, detected.bbox) < EXEMPLAR_BBOX_MIN_IOU) {
          detectionsMismatched += 1;
          continue;
        }
        const aligned = await deps.faceEngine.align(frame, detected, progress?.signal);
        if (!aligned.ok) return cancelledOr(progress, aligned);
        const cropPath = await writeObservationCrop(deps, item.obsId, aligned.value, progress?.signal);
        if (typeof cropPath !== 'string') return cancelledOr(progress, cropPath);
        const original = observationByObsId.get(item.obsId);
        if (original === undefined) continue;
        const updated = await deps.globalCatalog.upsertFaceObservation({ ...original, cropPath });
        if (!updated.ok) return updated;
        cropPathByObsId.set(item.obsId, cropPath);
        cropsWritten += 1;
      }
      if (undecodable) filesUnavailable += 1;
      else filesVisited += 1;
    }
  } finally {
    await deps.faceEngine.dispose();
  }

  if (!input.dryRun) {
    const flushed = await deps.globalCatalog.flush();
    if (!flushed.ok) return flushed;
  }

  const afterObservations = planObservations.map((observation) => ({
    ...observation,
    cropPath: cropPathByObsId.get(observation.obsId) ?? observation.cropPath,
  }));
  const peopleWithoutExemplarAfter = planExemplarBackfill(afterObservations).personsWithoutExemplar;

  const output: FacesExemplarsOutput = {
    dryRun: input.dryRun,
    people: people.value.length,
    peopleWithoutExemplarBefore: plan.personsWithoutExemplar,
    peopleWithoutExemplarAfter,
    filesPlanned: selectedFingerprints.length,
    filesVisited,
    filesUnavailable,
    cropsPlanned: items.length,
    cropsWritten,
    cropPathsNormalized,
    detectionsMismatched,
    observationsUnaddressable: plan.observationsUnaddressable,
    limitReached,
    elapsedMs: Date.now() - startedAt,
  };

  const done = await report(progress, { step: 'faces_done', percentage: 100, data: { ...output } });
  if (!done.ok) return done;
  return ok(output);
};

const writeObservationCrop = async (
  deps: Pick<FacesIndexDeps, 'faceEngine' | 'fs' | 'globalCatalog'>,
  obsId: string,
  alignedCrop: AlignedFaceCrop,
  signal: AbortSignal | undefined,
): Promise<string | Result<never, AppError>> => {
  const parsed = parseFaceObsId(obsId);
  if (parsed === null) return { ok: false, error: appError('internal', `Cannot parse face observation id: ${obsId}`) };
  const cropPath = await prepareObservationCropPath(deps, 'face', parsed);
  if (!cropPath.ok) return cropPath;
  const written = await deps.faceEngine.writeCrop(alignedCrop, cropPath.value, signal);
  if (!written.ok) return written;
  return cropPath.value;
};

export const facesEnabled = (
  deps: Pick<FacesDeps, 'config' | 'fs'>,
  folder?: string | undefined,
): Promise<Result<boolean, AppError>> => subjectEnabled(deps, 'face', folder);

export const ensureFacesEnabled = (
  deps: Pick<FacesDeps, 'config' | 'fs'>,
  folder?: string | undefined,
): Promise<Result<void, AppError>> => ensureSubjectEnabled(deps, 'face', folder);

export const faceArtifactsInstalled = (downloads: ModelDownloadPort): Promise<Result<boolean, AppError>> =>
  artifactsInstalled(downloads, FACE_ARTIFACTS);

const personView = (
  person: Person,
  totals: PersonObservationTotals | undefined,
  currentCatalogDir: string,
  fallbackIndex: number,
): FacePersonView => {
  const exemplarCropPaths = (totals?.exemplars ?? [])
    .filter((observation): observation is FaceObservationSummary & { cropPath: string } => observation.cropPath !== null)
    .map((observation) => reanchorFaceCropPath(currentCatalogDir, observation.cropPath));
  return {
    ...person,
    fallbackIndex,
    observationCount: totals?.observationCount ?? 0,
    videoCount: totals?.videoCount ?? 0,
    photoCount: totals?.photoCount ?? 0,
    fileCounts: { video: totals?.videoFileCount ?? 0, photo: totals?.photoFileCount ?? 0 },
    exemplarCropPath: exemplarCropPaths[0] ?? null,
    exemplarCropPaths,
  };
};
