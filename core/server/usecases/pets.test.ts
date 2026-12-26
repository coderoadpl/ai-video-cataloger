import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { FACE_ENGINE_VERSION, PET_ENGINE_VERSION, normalizeEmbedding, type FaceObservation, type Person } from '@core/domain/index.js';

import {
  InMemoryPetEngine,
  installPetArtifactsFixture,
  petDetection,
  petEmbedding,
  petFixture,
  petObservationFixture,
  seedAnalyzedVideo,
  seedProxiedPhoto,
} from '../../../test/server/usecases/pet-fakes.js';
import {
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
} from '../../../test/server/usecases/test-fakes.js';
import { PET_ARTIFACTS_RESOURCE, type JobExecutionContext, type JobProgress } from '../ports.js';
import { removePetArtifacts } from './models.js';
import {
  petArtifactsInstalled,
  petsEnabled,
  petsIndex,
  petsPurge,
  petsRecluster,
  petsStatus,
  runPetsIndexJob,
  runPetsIndexPass,
  runPetsReclusterPass,
  runPhotoPetsIndexPass,
  type PetsDeps,
} from './pets.js';

const root = '/work/media';
const catalogDir = path.posix.dirname(new InMemoryGlobalCatalogStore().databasePath());

interface TestDeps extends PetsDeps {
  config: InMemoryConfig;
  downloads: InMemoryDownloads;
  fs: InMemoryFileSystem;
  globalCatalog: InMemoryGlobalCatalogStore;
  jobs: InMemoryJobs;
  media: InMemoryMedia;
  petEngine: InMemoryPetEngine;
  photos: InMemoryPhotosStore;
}

const buildDeps = async (): Promise<TestDeps> => {
  const deps: TestDeps = {
    config: new InMemoryConfig(),
    downloads: new InMemoryDownloads(),
    fs: new InMemoryFileSystem(),
    globalCatalog: new InMemoryGlobalCatalogStore(),
    jobs: new InMemoryJobs(),
    media: new InMemoryMedia(),
    petEngine: new InMemoryPetEngine(),
    photos: new InMemoryPhotosStore(),
  };
  installPetArtifactsFixture(deps.downloads);
  await deps.config.set({ kind: 'home' }, 'pets_enabled', 'true');
  return deps;
};

const recorder = (signal = new AbortController().signal): { context: JobExecutionContext; events: JobProgress[] } => {
  const events: JobProgress[] = [];
  return {
    events,
    context: {
      signal,
      reportProgress: (progress) => {
        events.push(progress);
        return Promise.resolve({ ok: true, value: undefined });
      },
    },
  };
};

const storedPets = async (deps: TestDeps): Promise<FaceObservation[]> => {
  const observations = await deps.globalCatalog.listFaceObservations({ kind: 'pet' });
  if (!observations.ok) throw new Error(observations.error.message);
  return observations.value;
};

const facePerson: Person = {
  personId: 'person-1',
  displayName: null,
  kind: 'face',
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: normalizeEmbedding(Array.from({ length: 128 }, () => 1)),
  exemplarCount: 1,
};

const faceObservation: FaceObservation = {
  obsId: 'fp-1:face:1:1',
  fingerprint: 'fp-1',
  kind: 'face',
  frameTsS: 1,
  bbox: { x: 0, y: 0, width: 100, height: 100 },
  embedding: facePerson.centroid,
  quality: 0.95,
  personId: facePerson.personId,
  cropPath: `${catalogDir}/faces/obs/fp-1/1-1.jpg`,
  media: 'video',
};

describe('pets gating', () => {
  it('returns pets_disabled for the mutating entry points while pets_enabled is off, even with faces on', async () => {
    const deps = await buildDeps();
    await deps.config.set({ kind: 'home' }, 'pets_enabled', 'false');
    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');

    const results = await Promise.all([
      petsIndex(deps, { root }),
      petsRecluster(deps, { dryRun: true }),
      petsPurge(deps, { force: true }),
    ]);

    expect(results.map((result) => (result.ok ? null : result.error.code))).toEqual(['pets_disabled', 'pets_disabled', 'pets_disabled']);
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it('answers status while disabled and reports whether the pack is installed', async () => {
    const deps = await buildDeps();
    await deps.config.set({ kind: 'home' }, 'pets_enabled', 'false');

    expect(await petsStatus(deps)).toEqual({
      ok: true,
      value: {
        enabled: false,
        artifactsInstalled: true,
        videosIndexed: 0,
        videosProcessed: 0,
        photosWithPets: 0,
        photosProcessed: 0,
        staleVideoFiles: 0,
        stalePhotoFiles: 0,
        petCount: 0,
        observationCount: 0,
      },
    });
  });

  it('reads the pet switch and the pet pack independently of faces', async () => {
    const deps = await buildDeps();
    expect(await petsEnabled(deps)).toEqual({ ok: true, value: true });
    expect(await petArtifactsInstalled(deps.downloads)).toEqual({ ok: true, value: true });
    expect(await petArtifactsInstalled(new InMemoryDownloads())).toEqual({ ok: true, value: false });
  });
});

describe('pets indexing', () => {
  it('indexes videos and photos into pet observations with their own crops and one shared pet', async () => {
    const deps = await buildDeps();
    await seedAnalyzedVideo(deps, { fingerprint: 'fp-1', folder: root, fileName: 'clip.mp4' });
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });

    const result = await runPetsIndexPass(deps, { root });

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({ filesIndexed: 1, petsCreated: 1, filesFailed: 0, aborted: false, photo: { indexed: 1, observationsAdded: 1 } });
    expect(result.value).not.toHaveProperty('peopleCreated');
    const observations = await storedPets(deps);
    const video = observations.find((observation) => observation.obsId === 'fp-1:pet:1:1');
    const photo = observations.find((observation) => observation.obsId === 'ph_1:pet:1:1');
    expect(video).toMatchObject({
      kind: 'pet',
      species: 'dog',
      media: 'video',
      bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.5, sourceWidth: 640, sourceHeight: 480 },
      cropPath: `${catalogDir}/pets/obs/fp-1/1-1.jpg`,
    });
    expect(photo).toMatchObject({
      media: 'photo',
      frameTsS: null,
      bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.5, sourceWidth: 1280, sourceHeight: 720 },
      cropPath: `${catalogDir}/pets/obs/ph_1/1-1.jpg`,
    });
    expect(new Set(observations.map((observation) => observation.personId)).size).toBe(1);
    expect(video?.personId).toMatch(/^pet-/);
    expect(deps.petEngine.disposeCalls).toBe(1);
    const faces = await deps.globalCatalog.listFaceObservations({ kind: 'face' });
    expect(faces.ok && faces.value).toEqual([]);
  });

  it('reports only pet steps and says petsCreated in the summaries', async () => {
    const deps = await buildDeps();
    await seedAnalyzedVideo(deps, { fingerprint: 'fp-1', folder: root, fileName: 'clip.mp4' });
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    const { context, events } = recorder();

    await runPetsIndexPass(deps, { root }, context);

    expect([...new Set(events.map((event) => event.step))]).toEqual([
      'pets_scanning',
      'photo-pets-scanning',
      'pets_extracting_frames',
      'pets_detecting',
      'photo-pets-detecting',
      'pets_clustering',
      'photo-pets-summary',
      'pets_done',
    ]);
    expect(events.at(-1)?.data).toMatchObject({ petsCreated: 1 });
    expect(events.at(-1)?.data).not.toHaveProperty('peopleCreated');
  });

  it('rejects detections below the score or box floor and counts them', async () => {
    const deps = await buildDeps();
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    deps.petEngine.detections = [
      petDetection({ score: 0.549 }),
      petDetection({ boxPx: 47 }),
      petDetection({ score: 0.55, boxPx: 48, species: 'cat' }),
    ];

    const result = await runPhotoPetsIndexPass(deps, { root });

    expect(result).toMatchObject({ ok: true, value: { observationsAdded: 1, rejectedLowQuality: 2 } });
    expect((await storedPets(deps)).map(({ obsId, species }) => ({ obsId, species }))).toEqual([{ obsId: 'ph_1:pet:1:3', species: 'cat' }]);
  });

  it('marks files without any pet as complete so they are not scanned again', async () => {
    const deps = await buildDeps();
    await seedAnalyzedVideo(deps, { fingerprint: 'fp-1', folder: root, fileName: 'clip.mp4' });
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    deps.petEngine.detections = [];

    await runPetsIndexPass(deps, { root });
    const second = await runPetsIndexPass(deps, { root });

    expect(second).toMatchObject({ ok: true, value: { filesInScope: 1, filesScanned: 0, photo: { inScope: 1, scanned: 0 } } });
    expect(await petsStatus(deps)).toMatchObject({ ok: true, value: { videosIndexed: 0, videosProcessed: 1, photosProcessed: 1, photosWithPets: 0, observationCount: 0 } });
  });

  it('keeps two look-alike pets of one photo apart', async () => {
    const deps = await buildDeps();
    for (const fingerprint of ['ph_1', 'ph_2']) {
      await seedProxiedPhoto(deps, { fingerprint, folder: root, fileName: `${fingerprint}.jpg`, proxyWidth: 1280, proxyHeight: 720 });
    }
    deps.petEngine.detections = [petDetection(), petDetection({ bbox: { x: 0.6, y: 0.2, width: 0.3, height: 0.5 } })];

    await runPhotoPetsIndexPass(deps, { root });

    const observations = await storedPets(deps);
    const ownersOf = (fingerprint: string): (string | null)[] =>
      observations.filter((observation) => observation.fingerprint === fingerprint).map((observation) => observation.personId);
    const [first, second] = ownersOf('ph_1');
    expect(first).toMatch(/^pet-/);
    expect(second).toMatch(/^pet-/);
    expect(first).not.toBe(second);
    expect(new Set(ownersOf('ph_2'))).toEqual(new Set([first, second]));
  });

  it('never assigns a cat to a dog with the same embedding', async () => {
    const deps = await buildDeps();
    await deps.globalCatalog.upsertPerson(petFixture({ personId: 'pet-dog', exemplarCount: 2 }));
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: 'fp-a:pet:1:1', fingerprint: 'fp-a', personId: 'pet-dog' }));
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: 'fp-b:pet:1:1', fingerprint: 'fp-b', personId: 'pet-dog' }));
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    deps.petEngine.detections = [petDetection({ species: 'cat' })];
    deps.petEngine.embeddingBySpecies.cat = petEmbedding(0);

    await runPhotoPetsIndexPass(deps, { root });

    expect((await storedPets(deps)).find((observation) => observation.species === 'cat')?.personId).not.toBe('pet-dog');
  });

  it('fails with model_not_installed before loading the engine when the pack is missing', async () => {
    const deps = await buildDeps();
    deps.downloads.downloadedArtifacts.clear();
    deps.fs.addDirectory(root);

    const result = await runPetsIndexPass(deps, { root });

    expect(result).toMatchObject({ ok: false, error: { code: 'model_not_installed', message: 'Pet artifacts are not installed' } });
    expect(deps.petEngine.loadCalls).toBe(0);
  });

  it('turns a streak abort into drive_run_aborted for the job', async () => {
    const deps = await buildDeps();
    for (let index = 1; index <= 6; index += 1) {
      await seedAnalyzedVideo(deps, { fingerprint: `fp-${index}`, folder: root, fileName: `clip-${index}.mp4` });
      deps.petEngine.failurePaths.add(`${root}/clip-${index}.mp4`);
    }

    const result = await runPetsIndexJob(deps, { root });

    expect(result).toMatchObject({ ok: false, error: { code: 'drive_run_aborted' } });
    expect(!result.ok && result.error.message).toMatch(/^Aborted pets index after 5 consecutive/);
  });

  it('runs as a pets_index job on the shared write resource', async () => {
    const deps = await buildDeps();
    await seedAnalyzedVideo(deps, { fingerprint: 'fp-1', folder: root, fileName: 'clip.mp4' });

    const queued = await petsIndex(deps, { root });

    if (!queued.ok) throw new Error(queued.error.message);
    const job = await deps.jobs.get(queued.value.jobId);
    expect(job).toMatchObject({ ok: true, value: { kind: 'pets_index', status: 'completed', resourceKey: 'faces-write', result: { petsCreated: 1 } } });
  });

  it('holds the pet pack while indexing, so removal conflicts instead of deleting loaded models', async () => {
    const deps = await buildDeps();
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    let removal: Awaited<ReturnType<typeof removePetArtifacts>> | undefined;
    const context: JobExecutionContext = {
      signal: new AbortController().signal,
      reportProgress: async (progress) => {
        if (progress.step === 'photo-pets-detecting') removal = await removePetArtifacts(deps, { force: true });
        return { ok: true, value: undefined };
      },
    };

    await runPhotoPetsIndexPass(deps, { root }, context);

    expect(removal).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await removePetArtifacts(deps, { force: true })).toMatchObject({ ok: true });
  });

  it('reports pets_waiting while an install holds the pet pack', async () => {
    const deps = await buildDeps();
    await seedProxiedPhoto(deps, { fingerprint: 'ph_1', folder: root, fileName: 'one.jpg', proxyWidth: 1280, proxyHeight: 720 });
    const held = await deps.jobs.acquireResource(PET_ARTIFACTS_RESOURCE);
    if (!held.ok) throw new Error(held.error.message);
    const { context, events } = recorder();

    const pass = runPhotoPetsIndexPass(deps, { root }, context);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const waitingEvents = events.map(({ step, data }) => ({ step, data }));
    held.value();

    expect(waitingEvents).toEqual([{ step: 'pets_waiting', data: { resource: PET_ARTIFACTS_RESOURCE } }]);
    expect(await pass).toMatchObject({ ok: true, value: { indexed: 1 } });
  });
});

describe('pets recluster', () => {
  it('separates species and same-photo pets and leaves people untouched', async () => {
    const deps = await buildDeps();
    await deps.globalCatalog.upsertPerson(facePerson);
    await deps.globalCatalog.upsertFaceObservation(faceObservation);
    await deps.globalCatalog.upsertPerson(petFixture());
    const rows: [string, number, 'dog' | 'cat'][] = [['ph_1', 1, 'dog'], ['ph_1', 2, 'dog'], ['ph_2', 1, 'dog'], ['ph_3', 1, 'cat'], ['ph_4', 1, 'cat']];
    for (const [fingerprint, detection, species] of rows) {
      await deps.globalCatalog.upsertFaceObservation(petObservationFixture({
        obsId: `${fingerprint}:pet:1:${detection}`, fingerprint, species, media: 'photo', frameTsS: null, personId: 'pet-1',
      }));
    }

    const result = await runPetsReclusterPass(deps, { dryRun: false });

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.observations).toBe(5);
    const owners = new Map((await storedPets(deps)).map((observation) => [observation.obsId, observation.personId]));
    expect(owners.get('ph_1:pet:1:1')).not.toBe(owners.get('ph_1:pet:1:2'));
    expect(owners.get('ph_3:pet:1:1')).toBe(owners.get('ph_4:pet:1:1'));
    expect(owners.get('ph_3:pet:1:1')).toMatch(/^pet-/);
    expect(owners.get('ph_3:pet:1:1')).not.toBe(owners.get('ph_2:pet:1:1'));
    const people = await deps.globalCatalog.listPeople('face');
    expect(people.ok && people.value).toEqual([facePerson]);
  });

  it('judges the box in source pixels, not in normalized units', async () => {
    const deps = await buildDeps();
    const bbox = { x: 0, y: 0, width: 0.05, height: 0.5, sourceWidth: 640, sourceHeight: 480 };
    for (const fingerprint of ['ph_1', 'ph_2']) {
      await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: `${fingerprint}:pet:1:1`, fingerprint, bbox }));
    }
    for (const fingerprint of ['ph_3', 'ph_4']) {
      await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: `${fingerprint}:pet:1:1`, fingerprint }));
    }

    const result = await runPetsReclusterPass(deps, { dryRun: true });

    expect(result).toMatchObject({ ok: true, value: { observationsAssigned: 2, observationsUnassigned: 2 } });
  });

  it('enqueues pets_recluster with pet steps', async () => {
    const deps = await buildDeps();

    const queued = await petsRecluster(deps, { dryRun: true });

    if (!queued.ok) throw new Error(queued.error.message);
    expect(await deps.jobs.get(queued.value.jobId)).toMatchObject({ ok: true, value: { kind: 'pets_recluster', status: 'completed', resourceKey: 'faces-write' } });
    expect(new Set(deps.jobs.progressEvents.map((event) => event.step))).toEqual(new Set(['pets_clustering', 'pets_done']));
  });
});

describe('pets status and purge', () => {
  it('counts indexed, stale and stored pets per medium', async () => {
    const deps = await buildDeps();
    await deps.globalCatalog.upsertPerson(petFixture());
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ personId: 'pet-1' }));
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: 'ph_1:pet:1:1', fingerprint: 'ph_1', media: 'photo' }));
    await deps.globalCatalog.completeFaceIndex('fp-1', PET_ENGINE_VERSION - 1, 'pet');
    await deps.photos.completePhotoFaceIndex('ph_1', PET_ENGINE_VERSION, 'pet');
    await deps.photos.completePhotoFaceIndex('ph_2', PET_ENGINE_VERSION - 1, 'pet');
    await deps.photos.completePhotoFaceIndex('ph_3', FACE_ENGINE_VERSION, 'face');

    expect(await petsStatus(deps)).toEqual({
      ok: true,
      value: {
        enabled: true,
        artifactsInstalled: true,
        videosIndexed: 1,
        videosProcessed: 1,
        photosWithPets: 1,
        photosProcessed: 2,
        staleVideoFiles: 1,
        stalePhotoFiles: 1,
        petCount: 1,
        observationCount: 2,
      },
    });
  });

  it('requires force', async () => {
    const deps = await buildDeps();
    expect(await petsPurge(deps, { force: false })).toMatchObject({ ok: false, error: { code: 'confirmation_required' } });
  });

  it('purges stored pets after pet recognition is switched off, while indexing and regrouping stay closed', async () => {
    const deps = await buildDeps();
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ personId: null }));
    await deps.config.set({ kind: 'home' }, 'pets_enabled', 'false');

    expect(await petsIndex(deps, { root: '/videos' })).toMatchObject({ ok: false, error: { code: 'pets_disabled' } });
    expect(await petsRecluster(deps, { dryRun: true })).toMatchObject({ ok: false, error: { code: 'pets_disabled' } });
    expect(await petsPurge(deps, { force: true })).toMatchObject({ ok: true, value: { observationsDeleted: 1 } });
    expect(await petsPurge(deps, { force: true })).toMatchObject({ ok: false, error: { code: 'pets_disabled' } });
  });

  it('deletes pet rows, crops and index state and nothing of faces', async () => {
    const deps = await buildDeps();
    const petCrop = `${catalogDir}/pets/obs/fp-1/1-1.jpg`;
    const pendingFaceCrop = `${catalogDir}/faces/obs/fp-9/1-1.jpg`;
    for (const crop of [petCrop, pendingFaceCrop, faceObservation.cropPath ?? '']) deps.fs.addFile(crop, { content: 'jpg' });
    await deps.globalCatalog.upsertPerson(facePerson);
    await deps.globalCatalog.upsertFaceObservation(faceObservation);
    await deps.globalCatalog.upsertPerson({ ...facePerson, personId: 'person-9' });
    await deps.globalCatalog.upsertFaceObservation({ ...faceObservation, obsId: 'fp-9:face:1:1', fingerprint: 'fp-9', personId: 'person-9', cropPath: pendingFaceCrop });
    await deps.globalCatalog.forgetPerson('person-9');
    await deps.globalCatalog.upsertPerson(petFixture());
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ personId: 'pet-1', cropPath: petCrop }));
    await deps.globalCatalog.completeFaceIndex('fp-1', PET_ENGINE_VERSION, 'pet');
    await deps.photos.completePhotoFaceIndex('ph_1', PET_ENGINE_VERSION, 'pet');
    await deps.photos.completePhotoFaceIndex('ph_1', FACE_ENGINE_VERSION, 'face');

    const result = await petsPurge(deps, { force: true });

    expect(result).toEqual({ ok: true, value: { petsDeleted: 1, observationsDeleted: 1, cropPathsDeleted: 1 } });
    expect(await deps.fs.exists(petCrop)).toEqual({ ok: true, value: false });
    expect(await deps.fs.exists(pendingFaceCrop)).toEqual({ ok: true, value: true });
    expect(await deps.fs.exists(faceObservation.cropPath ?? '')).toEqual({ ok: true, value: true });
    const faces = await deps.globalCatalog.listFaceObservations({ kind: 'face' });
    expect(faces.ok && faces.value).toEqual([faceObservation]);
    expect(await petsStatus(deps)).toMatchObject({ ok: true, value: { petCount: 0, observationCount: 0, photosProcessed: 0 } });
    expect(await deps.photos.countPhotoFaceIndexFiles('face')).toEqual({ ok: true, value: 1 });
  });
});
