import {
  FACE_LIMITS,
  animalTraitsByPerson,
  appError,
  normalizeEmbedding,
  ok,
  pairDecisionIsActive,
  planIdentityAssignmentSteps,
  type AppError,
  type FaceBox,
  type FaceObsIdParts,
  type FaceObservation,
  type FaceObservationSummary,
  type FileArtifact,
  type Person,
  type PetSpecies,
  type Result,
  type SubjectKind,
} from '@core/domain/index.js';

import type {
  FaceFrameInput,
  FaceIndexCandidate,
  FileSystemPort,
  GlobalCatalogStore,
  JobExecutionContext,
  MediaPort,
  ModelDownloadPort,
  PhotoFaceIndexCandidate,
  PhotosStore,
  ProcessJobStep,
} from '../ports.js';
import { photoArtifactsRoot, photoProxyPath } from './photo-artifacts.js';
import { missingFramesWarning } from './shared.js';
import { deleteCropPaths, prepareObservationCropPath, reanchorFaceCropPath } from './subject-crops.js';
import { artifactsInstalled } from './subject-gates.js';
import { cancelled, cancelledOr, drainCooperatively, isCancellation, report } from './subject-progress.js';

const maxConsecutiveFailures = 5;

export interface SubjectIndexDeps {
  downloads: ModelDownloadPort;
  fs: FileSystemPort;
  globalCatalog: GlobalCatalogStore;
  media: MediaPort;
  photos?: PhotosStore | undefined;
}

export interface DetectedSubject {
  bbox: FaceBox;
  score: number;
  accepted: boolean;
  species?: PetSpecies | undefined;
  capture(cropPath: string, signal: AbortSignal | undefined): Promise<Result<Float32Array, AppError>>;
}

export interface SubjectIndexer {
  kind: SubjectKind;
  engineVersion: number;
  artifacts: readonly FileArtifact[];
  artifactsMissingMessage: string;
  createdField: 'peopleCreated' | 'petsCreated';
  personIdPrefix: string;
  frameDirectory: string;
  identityMinScore: number;
  steps: {
    scanning: ProcessJobStep;
    extractingFrames: ProcessJobStep;
    detecting: ProcessJobStep;
    fileFailed: ProcessJobStep;
    clustering: ProcessJobStep;
    done: ProcessJobStep;
    photoScanning: ProcessJobStep;
    photoDetecting: ProcessJobStep;
    photoFileFailed: ProcessJobStep;
    photoSummary: ProcessJobStep;
  };
  obsId(parts: FaceObsIdParts): string;
  load(): Promise<Result<void, AppError>>;
  dispose(): Promise<Result<void, AppError>>;
  detect(frame: FaceFrameInput, signal: AbortSignal | undefined): Promise<Result<DetectedSubject[], AppError>>;
}

export interface SubjectIndexFailure {
  path: string;
  fingerprint: string;
  code: AppError['code'];
  message: string;
}

export interface SubjectPhotoIndexOutput {
  inScope: number;
  scanned: number;
  indexed: number;
  observationsAdded: number;
  rejectedLowQuality: number;
  failed: number;
}

export interface SubjectIndexOutput {
  root: string;
  foldersMatched: number;
  filesInScope: number;
  filesScanned: number;
  filesIndexed: number;
  observationsAdded: number;
  rejectedLowQuality: number;
  created: number;
  filesFailed: number;
  failures: SubjectIndexFailure[];
  aborted: boolean;
  photo: SubjectPhotoIndexOutput;
}

interface SubjectIndexRun {
  deps: SubjectIndexDeps;
  indexer: SubjectIndexer;
  progress: JobExecutionContext | undefined;
  pool: FaceObservation[];
}

interface CandidateCounts {
  observationsAdded: number;
  rejectedLowQuality: number;
}

export const failAbortedIndex = <T extends { root: string; filesIndexed: number; aborted: boolean; failures: SubjectIndexFailure[] }>(
  pass: Result<T, AppError>,
  label: string,
): Result<T, AppError> => {
  if (!pass.ok || !pass.value.aborted) return pass;
  const lastCode = pass.value.failures[pass.value.failures.length - 1]?.code ?? 'processing_error';
  return {
    ok: false,
    error: appError(
      'drive_run_aborted',
      `Aborted ${label} index after ${maxConsecutiveFailures} consecutive ${lastCode} failures. Re-run the same root to resume.`,
      { root: pass.value.root, filesIndexed: pass.value.filesIndexed, failures: pass.value.failures },
    ),
  };
};

const flushStores = async (deps: Pick<SubjectIndexDeps, 'globalCatalog' | 'photos'>): Promise<Result<void, AppError>> => {
  const catalogFlushed = await deps.globalCatalog.flush();
  if (!catalogFlushed.ok) return catalogFlushed;
  if (deps.photos === undefined) return ok(undefined);
  return deps.photos.flush();
};

const flushThenFail = async (deps: SubjectIndexDeps, failure: Result<never, AppError>): Promise<Result<never, AppError>> => {
  const flushed = await flushStores(deps);
  return flushed.ok ? failure : flushed;
};

const ensureArtifacts = async (deps: SubjectIndexDeps, indexer: SubjectIndexer): Promise<Result<void, AppError>> => {
  const installed = await artifactsInstalled(deps.downloads, indexer.artifacts);
  if (!installed.ok) return installed;
  return installed.value ? ok(undefined) : { ok: false, error: appError('model_not_installed', indexer.artifactsMissingMessage) };
};

const reportPhotoScanning = (
  run: Pick<SubjectIndexRun, 'indexer' | 'progress'>,
  root: string,
  scope: { inScope: number; candidates: readonly PhotoFaceIndexCandidate[] },
): Promise<Result<void, AppError>> => report(run.progress, {
  step: run.indexer.steps.photoScanning,
  percentage: 0,
  total: Math.max(scope.candidates.length, 1),
  data: { root, photosTotal: scope.candidates.length, photosInScope: scope.inScope },
});

const reportPhotoSummary = (
  run: Pick<SubjectIndexRun, 'indexer' | 'progress'>,
  root: string,
  photo: SubjectPhotoIndexOutput,
  created: number,
): Promise<Result<void, AppError>> => report(run.progress, {
  step: run.indexer.steps.photoSummary,
  percentage: 100,
  data: { root, ...photo, [run.indexer.createdField]: created },
});

export const runSubjectIndexPass = async (
  deps: SubjectIndexDeps,
  indexer: SubjectIndexer,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<SubjectIndexOutput, AppError>> => {
  const { kind, steps } = indexer;
  const ready = await ensureArtifacts(deps, indexer);
  if (!ready.ok) return ready;
  const rootExists = await deps.fs.exists(input.root);
  if (!rootExists.ok) return rootExists;
  if (!rootExists.value) return { ok: false, error: appError('folder_not_found', `Root not found: ${input.root}`) };
  const scope = await deps.globalCatalog.listFaceIndexCandidates(input.root, kind);
  if (!scope.ok) return scope;
  const photoScope = deps.photos === undefined
    ? ok({ inScope: 0, candidates: [] })
    : await deps.photos.listPhotoFaceIndexCandidates(input.root, kind);
  if (!photoScope.ok) return photoScope;
  if (scope.value.foldersMatched === 0 && photoScope.value.inScope === 0) {
    return {
      ok: false,
      error: appError('drive_root_empty', `No catalog folders found under: ${input.root}`, {
        root: input.root,
        catalogFolders: 0,
        photosInScope: 0,
      }),
    };
  }
  const started = await report(progress, {
    step: steps.scanning,
    percentage: 0,
    total: Math.max(scope.value.candidates.length, 1),
    data: {
      root: input.root,
      filesTotal: scope.value.candidates.length,
      foldersTotal: scope.value.foldersMatched,
      filesInScope: scope.value.filesInScope,
    },
  });
  if (!started.ok) return started;
  if (deps.photos !== undefined) {
    const photoStarted = await reportPhotoScanning({ indexer, progress }, input.root, photoScope.value);
    if (!photoStarted.ok) return photoStarted;
  }

  const seeded = await deps.globalCatalog.listUnassignedFaceObservations(kind);
  if (!seeded.ok) return seeded;
  const run: SubjectIndexRun = { deps, indexer, progress, pool: [...seeded.value] };
  const loaded = await indexer.load();
  if (!loaded.ok) return loaded;

  let videos: VideoScopeOutput;
  let photo: SubjectPhotoIndexOutput = { inScope: photoScope.value.inScope, scanned: photoScope.value.candidates.length, indexed: 0, observationsAdded: 0, rejectedLowQuality: 0, failed: 0 };
  try {
    const indexedVideos = await indexVideos(run, scope.value.candidates);
    if (!indexedVideos.ok) return indexedVideos;
    videos = indexedVideos.value;
    if (deps.photos !== undefined && !videos.aborted) {
      const indexedPhotos = await indexPhotos(run, deps.photos, photoScope.value);
      if (!indexedPhotos.ok) return indexedPhotos;
      photo = indexedPhotos.value;
    }
  } finally {
    await indexer.dispose();
  }

  const identities = await assignPoolIdentities(run);
  if (!identities.ok) return flushThenFail(deps, identities);
  const flushed = await flushStores(deps);
  if (!flushed.ok) return flushed;

  if (deps.photos !== undefined) {
    const photoDone = await reportPhotoSummary(run, input.root, photo, identities.value.photoCreated);
    if (!photoDone.ok) return photoDone;
  }
  const { filesIndexed, observationsAdded, rejectedLowQuality, failures, aborted } = videos;
  const { created } = identities.value;
  const done = await report(progress, {
    step: steps.done,
    percentage: 100,
    data: {
      filesIndexed, observationsAdded, rejectedLowQuality, [indexer.createdField]: created, filesFailed: failures.length, aborted, photo,
    },
  });
  if (!done.ok) return done;
  return ok({
    root: input.root,
    foldersMatched: scope.value.foldersMatched,
    filesInScope: scope.value.filesInScope,
    filesScanned: scope.value.candidates.length,
    filesIndexed,
    observationsAdded,
    rejectedLowQuality,
    created,
    filesFailed: failures.length,
    failures,
    aborted,
    photo,
  });
};

export const runPhotoSubjectIndexPass = async (
  deps: SubjectIndexDeps & { photos: PhotosStore },
  indexer: SubjectIndexer,
  input: { root: string },
  progress?: JobExecutionContext,
): Promise<Result<SubjectPhotoIndexOutput, AppError>> => {
  const ready = await ensureArtifacts(deps, indexer);
  if (!ready.ok) return ready;
  const scope = await deps.photos.listPhotoFaceIndexCandidates(input.root, indexer.kind);
  if (!scope.ok) return scope;
  const started = await reportPhotoScanning({ indexer, progress }, input.root, scope.value);
  if (!started.ok) return started;
  if (scope.value.candidates.length === 0) {
    const nothing = { inScope: scope.value.inScope, scanned: 0, indexed: 0, observationsAdded: 0, rejectedLowQuality: 0, failed: 0 };
    const done = await reportPhotoSummary({ indexer, progress }, input.root, nothing, 0);
    return done.ok ? ok(nothing) : done;
  }
  const seeded = await deps.globalCatalog.listUnassignedFaceObservations(indexer.kind);
  if (!seeded.ok) return seeded;
  const run: SubjectIndexRun = { deps, indexer, progress, pool: [...seeded.value] };
  const loaded = await indexer.load();
  if (!loaded.ok) return loaded;
  let photo: SubjectPhotoIndexOutput;
  try {
    const indexed = await indexPhotos(run, deps.photos, scope.value);
    if (!indexed.ok) return indexed;
    photo = indexed.value;
  } finally {
    await indexer.dispose();
  }
  const identities = await assignPoolIdentities(run);
  if (!identities.ok) return flushThenFail(deps, identities);
  const flushed = await flushStores(deps);
  if (!flushed.ok) return flushed;
  const done = await reportPhotoSummary(run, input.root, photo, identities.value.created);
  if (!done.ok) return done;
  return ok(photo);
};

interface VideoScopeOutput extends CandidateCounts {
  filesIndexed: number;
  failures: SubjectIndexFailure[];
  aborted: boolean;
}

const indexVideos = async (
  run: SubjectIndexRun,
  candidates: readonly FaceIndexCandidate[],
): Promise<Result<VideoScopeOutput, AppError>> => {
  const { deps, indexer, progress } = run;
  const output: VideoScopeOutput = { filesIndexed: 0, observationsAdded: 0, rejectedLowQuality: 0, failures: [], aborted: false };
  let streak = 0;
  let streakCode: AppError['code'] | null = null;
  for (const [index, candidate] of candidates.entries()) {
    const cancellation = cancelled(progress);
    if (!cancellation.ok) return flushThenFail(deps, cancellation);
    const outcome = await indexVideo(run, candidate, index + 1, candidates.length);
    if (!outcome.ok) {
      if (isCancellation(progress, outcome.error)) return flushThenFail(deps, cancelledOr(progress, outcome));
      const failure: SubjectIndexFailure = {
        path: deps.fs.join(candidate.folder.currentPath, candidate.file.fileName),
        fingerprint: candidate.file.fingerprint,
        code: outcome.error.code,
        message: outcome.error.message,
      };
      output.failures.push(failure);
      const reported = await report(progress, {
        step: indexer.steps.fileFailed,
        current: index + 1,
        total: candidates.length,
        data: { fingerprint: failure.fingerprint, videoPath: failure.path, code: failure.code, message: failure.message },
      });
      if (!reported.ok) return reported;
      streak = failure.code === streakCode ? streak + 1 : 1;
      streakCode = failure.code;
      if (streak >= maxConsecutiveFailures) return ok({ ...output, aborted: true });
      continue;
    }
    output.observationsAdded += outcome.value.observationsAdded;
    output.rejectedLowQuality += outcome.value.rejectedLowQuality;
    output.filesIndexed += 1;
    streak = 0;
    streakCode = null;
  }
  return ok(output);
};

const indexPhotos = async (
  run: SubjectIndexRun,
  photos: PhotosStore,
  scope: { inScope: number; candidates: readonly PhotoFaceIndexCandidate[] },
): Promise<Result<SubjectPhotoIndexOutput, AppError>> => {
  const { deps, indexer, progress } = run;
  const total = scope.candidates.length;
  const output: SubjectPhotoIndexOutput = {
    inScope: scope.inScope, scanned: total, indexed: 0, observationsAdded: 0, rejectedLowQuality: 0, failed: 0,
  };
  for (const [index, candidate] of scope.candidates.entries()) {
    const cancellation = cancelled(progress);
    if (!cancellation.ok) return flushThenFail(deps, cancellation);
    const outcome = await indexPhoto(run, photos, candidate, index + 1, total);
    if (!outcome.ok) {
      if (isCancellation(progress, outcome.error)) return flushThenFail(deps, cancelledOr(progress, outcome));
      output.failed += 1;
      const reported = await report(progress, {
        step: indexer.steps.photoFileFailed,
        current: index + 1,
        total,
        data: {
          fingerprint: candidate.fingerprint,
          photoPath: candidate.currentPath,
          code: outcome.error.code,
          message: outcome.error.message,
        },
      });
      if (!reported.ok) return reported;
      continue;
    }
    output.indexed += 1;
    output.observationsAdded += outcome.value.observationsAdded;
    output.rejectedLowQuality += outcome.value.rejectedLowQuality;
  }
  return ok(output);
};

const dropStaleObservations = async (
  run: SubjectIndexRun,
  fingerprint: string,
  previousEngineVersion: number | null,
): Promise<Result<void, AppError>> => {
  const { deps, indexer } = run;
  if (previousEngineVersion === null || previousEngineVersion >= indexer.engineVersion) return ok(undefined);
  const purged = await deps.globalCatalog.deleteFaceObservationsForFile(fingerprint, indexer.kind);
  if (!purged.ok) return purged;
  const currentCatalogDir = deps.fs.dirname(deps.globalCatalog.databasePath());
  const removedCrops = await deleteCropPaths(
    deps.fs,
    purged.value.cropPaths.map((cropPath) => reanchorFaceCropPath(currentCatalogDir, cropPath)),
  );
  if (!removedCrops.ok) return removedCrops;
  run.pool = run.pool.filter((observation) => observation.fingerprint !== fingerprint);
  return ok(undefined);
};

const indexVideo = async (
  run: SubjectIndexRun,
  candidate: FaceIndexCandidate,
  current: number,
  total: number,
): Promise<Result<CandidateCounts, AppError>> => {
  const { deps, indexer, progress } = run;
  const fingerprint = candidate.file.fingerprint;
  const dropped = await dropStaleObservations(run, fingerprint, candidate.previousEngineVersion);
  if (!dropped.ok) return dropped;
  const existing = await deps.globalCatalog.listFaceObservations({ kind: indexer.kind, fingerprint });
  if (!existing.ok) return existing;
  const videoPath = deps.fs.join(candidate.folder.currentPath, candidate.file.fileName);
  const frameDirectory = deps.fs.join(deps.fs.tempDirectory(), 'ai-video-cataloger', indexer.frameDirectory, fingerprint);
  const extracting = await report(progress, {
    step: indexer.steps.extractingFrames,
    current,
    total,
    data: { fingerprint, videoPath },
  });
  if (!extracting.ok) return extracting;
  const indexed = await indexExtractedFrames(run, {
    fingerprint, videoPath, frameDirectory, current, total, existingObsIds: new Set(existing.value.map((observation) => observation.obsId)),
  });
  // best effort: a leftover temp frame directory is a disk-space leak, not a reason to
  // fail an index that is already stored
  await deps.fs.deletePath(frameDirectory);
  return indexed;
};

const indexExtractedFrames = async (
  run: SubjectIndexRun,
  input: {
    fingerprint: string;
    videoPath: string;
    frameDirectory: string;
    current: number;
    total: number;
    existingObsIds: ReadonlySet<string>;
  },
): Promise<Result<CandidateCounts, AppError>> => {
  const { deps, indexer, progress } = run;
  const { fingerprint, videoPath } = input;
  const frames = await deps.media.extractFrames({
    videoPath,
    outputDirectory: input.frameDirectory,
    frameCount: FACE_LIMITS.maxFramesPerVideo,
    signal: progress?.signal,
  });
  if (!frames.ok) return frames;
  if (frames.value.missingFrames !== undefined) {
    const warned = await report(progress, {
      step: indexer.steps.extractingFrames,
      current: input.current,
      total: input.total,
      data: { fingerprint, videoPath, warning: missingFramesWarning(frames.value) },
    });
    if (!warned.ok) return warned;
  }
  const probe = await deps.media.probe({ videoPath, signal: progress?.signal });
  if (!probe.ok) return probe;
  const counts: CandidateCounts = { observationsAdded: 0, rejectedLowQuality: 0 };
  const { framePaths } = frames.value;
  for (const [frameIndex, framePath] of framePaths.entries()) {
    const detecting = await report(progress, {
      step: indexer.steps.detecting,
      current: frameIndex + 1,
      total: framePaths.length,
      data: { fingerprint, framePath },
    });
    if (!detecting.ok) return detecting;
    const timestampS = frameTimestamp(probe.value.duration, frameIndex, framePaths.length);
    const indexed = await indexFrame(run, counts, {
      fingerprint,
      frame: { kind: 'video-timestamp', videoPath, timestampS, fallbackFrameJpegPath: framePath },
      frameIndex: frameIndex + 1,
      frameTsS: timestampS,
      media: 'video',
      existingObsIds: input.existingObsIds,
    });
    if (!indexed.ok) return indexed;
  }
  const completed = await deps.globalCatalog.completeFaceIndex(fingerprint, indexer.engineVersion, indexer.kind);
  if (!completed.ok) return completed;
  return ok(counts);
};

const indexPhoto = async (
  run: SubjectIndexRun,
  photos: PhotosStore,
  candidate: PhotoFaceIndexCandidate,
  current: number,
  total: number,
): Promise<Result<CandidateCounts, AppError>> => {
  const { deps, indexer, progress } = run;
  const { fingerprint, previousEngineVersion } = candidate;
  const dropped = await dropStaleObservations(run, fingerprint, previousEngineVersion);
  if (!dropped.ok) return dropped;
  const photo = await photos.getPhoto(fingerprint);
  if (!photo.ok) return photo;
  if (photo.value === null) return { ok: false, error: appError('file_not_found', `Photo not found: ${fingerprint}`) };
  const { proxyWidth, proxyHeight } = photo.value;
  if (proxyWidth === null || proxyHeight === null) {
    return { ok: false, error: appError('processing_error', `Photo proxy dimensions are unavailable: ${fingerprint}`) };
  }
  const proxyPath = photoProxyPath(deps.fs, photoArtifactsRoot(deps.fs, photos), fingerprint);
  const existing = await deps.globalCatalog.listFaceObservations({ kind: indexer.kind, fingerprint });
  if (!existing.ok) return existing;
  const counts: CandidateCounts = { observationsAdded: 0, rejectedLowQuality: 0 };
  const completedAtCurrentVersion = previousEngineVersion !== null && previousEngineVersion >= indexer.engineVersion;
  if (!completedAtCurrentVersion || existing.value.length === 0) {
    const detecting = await report(progress, {
      step: indexer.steps.photoDetecting,
      current,
      total,
      data: { fingerprint, photoPath: candidate.currentPath, proxyPath },
    });
    if (!detecting.ok) return detecting;
    const indexed = await indexFrame(run, counts, {
      fingerprint,
      frame: { kind: 'image-path', frameJpegPath: proxyPath },
      frameIndex: 1,
      frameTsS: null,
      media: 'photo',
      existingObsIds: new Set(existing.value.map((observation) => observation.obsId)),
      sourceDimensions: { sourceWidth: proxyWidth, sourceHeight: proxyHeight },
    });
    if (!indexed.ok) return indexed;
  }
  const completed = await photos.completePhotoFaceIndex(fingerprint, indexer.engineVersion, indexer.kind);
  if (!completed.ok) return completed;
  return ok(counts);
};

interface IndexedFrame {
  fingerprint: string;
  frame: FaceFrameInput;
  frameIndex: number;
  frameTsS: number | null;
  media: FaceObservation['media'];
  existingObsIds: ReadonlySet<string>;
  sourceDimensions?: { sourceWidth: number; sourceHeight: number } | undefined;
}

const indexFrame = async (
  run: SubjectIndexRun,
  counts: CandidateCounts,
  input: IndexedFrame,
): Promise<Result<void, AppError>> => {
  const { deps, indexer } = run;
  const signal = run.progress?.signal;
  const detected = await indexer.detect(input.frame, signal);
  if (!detected.ok) return detected;
  for (const [index, subject] of detected.value.entries()) {
    const parts: FaceObsIdParts = { fingerprint: input.fingerprint, frameIndex: input.frameIndex, detectionIndex: index + 1 };
    const obsId = indexer.obsId(parts);
    if (input.existingObsIds.has(obsId)) continue;
    if (!subject.accepted) {
      counts.rejectedLowQuality += 1;
      continue;
    }
    const cropPath = await prepareObservationCropPath(deps, indexer.kind, parts);
    if (!cropPath.ok) return cropPath;
    const embedding = await subject.capture(cropPath.value, signal);
    if (!embedding.ok) return embedding;
    const observation: FaceObservation = {
      obsId,
      fingerprint: input.fingerprint,
      kind: indexer.kind,
      ...(subject.species === undefined ? {} : { species: subject.species }),
      frameTsS: input.frameTsS,
      bbox: { ...subject.bbox, ...input.sourceDimensions },
      embedding: normalizeEmbedding([...embedding.value]),
      quality: subject.score,
      personId: null,
      cropPath: cropPath.value,
      media: input.media,
    };
    const stored = await deps.globalCatalog.upsertFaceObservation(observation);
    if (!stored.ok) return stored;
    if (subject.score >= indexer.identityMinScore) run.pool.push(observation);
    counts.observationsAdded += 1;
  }
  return ok(undefined);
};

const assignPoolIdentities = async (
  { deps, indexer, pool, progress }: SubjectIndexRun,
): Promise<Result<{ created: number; photoCreated: number }, AppError>> => {
  const { kind } = indexer;
  const candidates = pool.filter((observation) => observation.personId === null);
  const counts = { created: 0, photoCreated: 0 };
  if (candidates.length === 0) return ok(counts);
  const people = await deps.globalCatalog.listPeople(kind);
  if (!people.ok) return people;
  const decisions = await deps.globalCatalog.listPeoplePairDecisions(kind);
  if (!decisions.ok) return decisions;
  const nowIso = new Date().toISOString();
  const cannotLink = decisions.value
    .filter((decision) => decision.decision === 'different' && pairDecisionIsActive(decision, nowIso))
    .map((decision): [string, string] => [decision.obsAId, decision.obsBId]);
  let members: FaceObservationSummary[] = [];
  if (cannotLink.length > 0 || kind === 'pet') {
    const summaries = await deps.globalCatalog.listFaceObservationSummaries(kind);
    if (!summaries.ok) return summaries;
    members = summaries.value;
  }
  const memberObsIds = new Map<string, string[]>();
  for (const { personId, obsId } of members) {
    if (personId === null) continue;
    const known = memberObsIds.get(personId);
    if (known === undefined) memberObsIds.set(personId, [obsId]);
    else known.push(obsId);
  }
  const traits = animalTraitsByPerson(members);
  const reported = await report(progress, {
    step: indexer.steps.clustering,
    data: { observations: candidates.length, people: people.value.length },
  });
  if (!reported.ok) return reported;
  const planned = await drainCooperatively(planIdentityAssignmentSteps(
    candidates,
    people.value.map((person) => ({
      personId: person.personId,
      centroid: person.centroid,
      exemplarCount: person.exemplarCount,
      memberObsIds: memberObsIds.get(person.personId) ?? [],
      ...(kind === 'pet' ? {
        photoFingerprints: [...traits.get(person.personId)?.photos ?? []],
        species: [...traits.get(person.personId)?.species ?? []][0] ?? null,
      } : {}),
    })),
    cannotLink,
    kind,
  ), progress);
  if (!planned.ok) return planned;
  const observationByObsId = new Map(candidates.map((observation) => [observation.obsId, observation]));
  const createdPersonIds = new Map<number, string>();
  for (const step of planned.value) {
    const cancellation = cancelled(progress);
    if (!cancellation.ok) return cancellation;
    if (step.kind === 'create') {
      const person: Person = {
        personId: `${indexer.personIdPrefix}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        displayName: null,
        kind,
        createdAt: nowIso,
        centroid: step.centroid,
        exemplarCount: step.memberObsIds.length,
      };
      const storedPerson = await deps.globalCatalog.upsertPerson(person);
      if (!storedPerson.ok) return storedPerson;
      for (const obsId of step.memberObsIds) {
        const assigned = await deps.globalCatalog.assignFaceObservation(obsId, person.personId);
        if (!assigned.ok) return assigned;
      }
      createdPersonIds.set(step.index, person.personId);
      counts.created += 1;
      if (step.memberObsIds.some((obsId) => observationByObsId.get(obsId)?.media === 'photo')) counts.photoCreated += 1;
      continue;
    }
    const personId = step.target.kind === 'existing' ? step.target.personId : createdPersonIds.get(step.target.index);
    const observation = observationByObsId.get(step.obsId);
    if (personId === undefined || observation === undefined) continue;
    const assigned = await deps.globalCatalog.assignFaceObservation(step.obsId, personId);
    if (!assigned.ok) return assigned;
    const updated = await deps.globalCatalog.updatePersonCentroid(personId, observation.embedding);
    if (!updated.ok) return updated;
  }
  return ok(counts);
};

const frameTimestamp = (durationS: number | null, frameIndex: number, frameCount: number): number =>
  durationS === null ? frameIndex + 1 : durationS * ((frameIndex + 1) / (frameCount + 1));
