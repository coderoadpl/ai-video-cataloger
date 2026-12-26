import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  EMBEDDING_DIM_BY_KIND,
  FACE_ENGINE_VERSION,
  PET_ENGINE_VERSION,
  petObsId,
  type CatalogFile,
  type CatalogFolder,
  type FaceObservation,
  type Person,
  type PetSpecies,
  type SubjectKind,
} from '@core/domain/index.js';

import { facesForget, facesMerge, facesName } from '@core/server/index.js';

import {
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFaceEngine,
  InMemoryFileSystem,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
} from '../../test/server/usecases/test-fakes.js';
import { SqliteGlobalCatalogStore } from './global-catalog.js';
import { SqlitePhotosStore } from './photos-store.js';
import { SqliteClient, openHomeDatabase, openReadOnlyDatabase } from './sqlite-client.js';

const tempRoots: string[] = [];
const stores: { dispose: () => Promise<unknown> }[] = [];

const tempHome = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-pets-'));
  tempRoots.push(root);
  return root;
};

const openCatalog = (homeDirectory: string): SqliteGlobalCatalogStore => {
  const store = new SqliteGlobalCatalogStore({ homeDirectory });
  stores.push(store);
  return store;
};

const openPhotos = (homeDirectory: string): SqlitePhotosStore => {
  const store = new SqlitePhotosStore({ homeDirectory });
  stores.push(store);
  return store;
};

afterEach(async () => {
  for (const store of stores.splice(0).reverse()) await store.dispose();
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

const folder: CatalogFolder = {
  folderId: '22222222-2222-4222-8222-222222222222',
  currentPath: '/media/drive-a',
  displayName: 'drive-a',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-02T00:00:00.000Z',
};

const file = (fingerprint: string): CatalogFile => ({
  fingerprint,
  folderId: folder.folderId,
  fileName: `${fingerprint}.mp4`,
  size: 1024,
  durationS: 30.5,
  width: null,
  height: null,
  gpsLat: null,
  gpsLon: null,
  processedAt: '2026-01-03T00:00:00.000Z',
  analyzer: null,
  model: null,
  missingAt: null,
  capturedAt: null,
  capturedAtSource: null,
  gpsSource: null,
  gpsAccuracyM: null,
  gpsIntervalKind: null,
  gpsResolvedAt: null,
  place: null,
});

const unit = (kind: SubjectKind, axis: number): number[] =>
  Array.from({ length: EMBEDDING_DIM_BY_KIND[kind] }, (_, index) => (index === axis ? 1 : 0));

const subject = (kind: SubjectKind, personId: string, displayName: string | null, axis = 0): Person => ({
  personId,
  displayName,
  kind,
  createdAt: '2026-01-04T00:00:00.000Z',
  centroid: unit(kind, axis),
  exemplarCount: 1,
});

const faceSighting = (fingerprint: string, index: number, personId: string | null): FaceObservation => ({
  obsId: `${fingerprint}:face:0:${String(index)}`,
  fingerprint,
  kind: 'face',
  frameTsS: 1,
  bbox: { x: 1, y: 2, width: 100, height: 100 },
  embedding: unit('face', index),
  quality: 0.9,
  personId,
  cropPath: `/catalog/faces/obs/${fingerprint}/0-${String(index)}.jpg`,
  media: 'video',
});

const petSighting = (
  fingerprint: string,
  index: number,
  personId: string | null,
  species: PetSpecies = 'dog',
): FaceObservation => ({
  ...faceSighting(fingerprint, index, personId),
  obsId: petObsId({ fingerprint, frameIndex: 0, detectionIndex: index }),
  kind: 'pet',
  species,
  bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
  embedding: unit('pet', index),
  cropPath: `/catalog/pets/obs/${fingerprint}/0-${String(index)}.jpg`,
});

const seedBothKinds = async (store: SqliteGlobalCatalogStore): Promise<void> => {
  await store.upsertFolder(folder);
  for (const fingerprint of ['fp-one', 'fp-two']) await store.upsertFile(file(fingerprint));
  await store.upsertPerson(subject('face', 'person-a', 'Human'));
  await store.upsertPerson(subject('pet', 'pet-a', 'Rex'));
  await store.upsertPerson(subject('pet', 'pet-b', null, 1));
  await store.upsertFaceObservation(faceSighting('fp-one', 0, 'person-a'));
  await store.upsertFaceObservation(faceSighting('fp-two', 1, null));
  await store.upsertFaceObservation(petSighting('fp-one', 0, 'pet-a'));
  await store.upsertFaceObservation(petSighting('fp-two', 1, 'pet-b', 'cat'));
  await store.upsertFaceObservation(petSighting('fp-two', 2, null));
  await store.completeFaceIndex('fp-one', FACE_ENGINE_VERSION, 'face');
  await store.completeFaceIndex('fp-one', PET_ENGINE_VERSION, 'pet');
};

const valueOf = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};

const dump = (client: SqliteClient, tables: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(tables.map((table) => {
    const result = client.exec(`SELECT * FROM ${table}`)[0];
    return [table, result?.values ?? []];
  }));

describe('catalog.db V20', () => {
  it('upgrades a V19 catalog without touching a human row and opens twice', async () => {
    const home = await tempHome();
    const seed = openCatalog(home);
    await seed.upsertFolder(folder);
    await seed.upsertFile(file('fp-one'));
    await seed.upsertPerson(subject('face', 'person-a', 'Human'));
    await seed.upsertPerson(subject('face', 'person-b', null, 1));
    await seed.upsertFaceObservation(faceSighting('fp-one', 0, 'person-a'));
    await seed.upsertFaceObservation(faceSighting('fp-one', 1, 'person-b'));
    await seed.completeFaceIndex('fp-one', FACE_ENGINE_VERSION, 'face');
    await seed.recordPeoplePairDecision({
      obsAId: 'fp-one:face:0:0',
      obsBId: 'fp-one:face:0:1',
      personAId: 'person-a',
      personBId: 'person-b',
      decision: 'different',
      decidedAt: '2026-01-05T00:00:00.000Z',
      source: 'user',
    });
    const databasePath = seed.databasePath();
    await seed.dispose();

    const tables = ['people', 'face_index_state', 'people_pair_decisions', 'files', 'folders', 'search_documents'];
    const observationColumns = 'obs_id, fingerprint, kind, frame_ts_s, bbox_json, embedding, quality, person_id, crop_path, media';
    const v19 = openHomeDatabase(databasePath);
    v19.run('DROP TABLE pet_index_state');
    v19.run('DROP INDEX idx_people_kind');
    v19.run('DROP INDEX idx_face_observations_kind');
    v19.run('ALTER TABLE face_observations DROP COLUMN species');
    v19.run('UPDATE schema_meta SET version = 19');
    const before = dump(v19, tables);
    const observationsBefore = v19.exec(`SELECT ${observationColumns} FROM face_observations`)[0]?.values;
    v19.close();
    expect(observationsBefore).toHaveLength(2);

    for (let opening = 0; opening < 2; opening += 1) {
      const store = openCatalog(home);
      expect((await store.flush()).ok).toBe(true);
      expect(valueOf(await store.faceStatus('face')).observations).toBe(2);
      expect((await store.dispose()).ok).toBe(true);
      const after = openReadOnlyDatabase(databasePath);
      try {
        expect(after.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[20]]);
        expect(dump(after, tables)).toEqual(before);
        expect(after.exec(`SELECT ${observationColumns} FROM face_observations`)[0]?.values).toEqual(observationsBefore);
        expect(after.exec('SELECT DISTINCT species FROM face_observations')[0]?.values).toEqual([[null]]);
        expect(after.exec('SELECT * FROM pet_index_state')).toEqual([]);
        expect(after.exec("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_people_kind', 'idx_face_observations_kind') ORDER BY name")[0]?.values)
          .toEqual([['idx_face_observations_kind'], ['idx_people_kind']]);
      } finally {
        after.close();
      }
    }
  });
});

describe('photos.db v8', () => {
  it('upgrades a v7 photos database without touching the face index state', async () => {
    const home = await tempHome();
    const seed = openPhotos(home);
    await seed.completePhotoFaceIndex('ph_0000000000000001', FACE_ENGINE_VERSION, 'face');
    const databasePath = seed.databasePath();
    await seed.dispose();

    const v7 = new SqliteClient(databasePath, false);
    v7.run('DROP TABLE photo_pet_index_state');
    v7.run('UPDATE schema_meta SET version = 7');
    const before = dump(v7, ['photo_face_index_state', 'photos', 'photo_paths']);
    v7.close();
    expect(before.photo_face_index_state).toHaveLength(1);

    for (let opening = 0; opening < 2; opening += 1) {
      const store = openPhotos(home);
      expect(valueOf(await store.countPhotoFaceIndexFiles('face'))).toBe(1);
      expect(valueOf(await store.countPhotoFaceIndexFiles('pet'))).toBe(0);
      expect((await store.flush()).ok).toBe(true);
      expect((await store.dispose()).ok).toBe(true);
      const after = openReadOnlyDatabase(databasePath);
      try {
        expect(after.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[8]]);
        expect(dump(after, ['photo_face_index_state', 'photos', 'photo_paths'])).toEqual(before);
        expect(after.exec("SELECT name FROM sqlite_master WHERE name = 'idx_photo_pet_index_engine'")[0]?.values)
          .toEqual([['idx_photo_pet_index_engine']]);
      } finally {
        after.close();
      }
    }
  });

  it('keeps the two index states and their staleness apart', async () => {
    const store = openPhotos(await tempHome());
    await store.completePhotoFaceIndex('ph_1', 1, 'pet');
    await store.completePhotoFaceIndex('ph_2', 2, 'face');
    expect(valueOf(await store.countPhotoFaceIndexFiles('pet'))).toBe(1);
    expect(valueOf(await store.countPhotoFaceIndexFiles('face'))).toBe(1);
    expect(valueOf(await store.countStalePhotoFaceIndexFiles(2, 'pet'))).toBe(1);
    expect(valueOf(await store.countStalePhotoFaceIndexFiles(2, 'face'))).toBe(0);
  });

  it('forgets only the index state of the kind it is asked to clear', async () => {
    const store = openPhotos(await tempHome());
    await store.completePhotoFaceIndex('ph_1', 1, 'pet');
    await store.completePhotoFaceIndex('ph_1', 2, 'face');
    expect((await store.clearPhotoFaceIndex('pet')).ok).toBe(true);
    expect(valueOf(await store.countPhotoFaceIndexFiles('pet'))).toBe(0);
    expect(valueOf(await store.countPhotoFaceIndexFiles('face'))).toBe(1);
  });
});

describe('subject kinds in the catalog', () => {
  it('round-trips a pet observation with its species and 384-float vector', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    const pets = valueOf(await store.listFaceObservations({ kind: 'pet', fingerprint: 'fp-two' }));
    expect(pets.map((pet) => [pet.obsId, pet.kind, pet.species, pet.embedding.length])).toEqual([
      ['fp-two:pet:0:1', 'pet', 'cat', 384],
      ['fp-two:pet:0:2', 'pet', 'dog', 384],
    ]);
    expect(pets[0]?.bbox).toEqual({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
    const embeddings = valueOf(await store.listFaceObservationEmbeddings(['fp-two:pet:0:1', 'fp-one:face:0:0']));
    expect([...embeddings].map(([obsId, vector]) => [obsId, vector.length]).sort()).toEqual([
      ['fp-one:face:0:0', 128],
      ['fp-two:pet:0:1', 384],
    ]);
  });

  it('lists each kind on its own', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    expect(valueOf(await store.listPeople('face')).map((entry) => entry.personId)).toEqual(['person-a']);
    expect(valueOf(await store.listPeople('pet')).map((entry) => [entry.personId, entry.kind, entry.centroid.length]))
      .toEqual([['pet-a', 'pet', 384], ['pet-b', 'pet', 384]]);
    expect(valueOf(await store.listPeople('all'))).toHaveLength(3);
    expect(valueOf(await store.listUnassignedFaceObservations('pet')).map((entry) => entry.obsId)).toEqual(['fp-two:pet:0:2']);
    expect(valueOf(await store.listUnassignedFaceObservations('face')).map((entry) => entry.obsId)).toEqual(['fp-two:face:0:1']);
    expect(valueOf(await store.listFaceObservationSummaries('pet')).map((entry) => [entry.obsId, entry.species]).sort())
      .toEqual([['fp-one:pet:0:0', 'dog'], ['fp-two:pet:0:1', 'cat'], ['fp-two:pet:0:2', 'dog']]);
    expect(valueOf(await store.faceStatus('pet'))).toMatchObject({
      people: 2, observations: 3, assignedObservations: 2, unassignedObservations: 1, videosIndexed: 2, staleVersionFiles: 0,
    });
    expect(valueOf(await store.faceStatus('face'))).toMatchObject({ people: 1, observations: 2 });
    expect(valueOf(await store.countFaceIndexFiles('pet'))).toBe(1);
    expect(valueOf(await store.countFaceIndexFiles('face'))).toBe(1);
  });

  it('updates a pet centroid in its own dimension', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    expect((await store.updatePersonCentroid('pet-a', unit('pet', 5))).ok).toBe(true);
    expect((await store.updatePersonCentroid('pet-a', unit('face', 5))).ok).toBe(false);
    expect(valueOf(await store.getPerson('pet-a'))).toMatchObject({ exemplarCount: 2 });
    expect(valueOf(await store.getPerson('pet-a'))?.centroid).toHaveLength(384);
  });

  it('refuses to merge a pet into a person and changes nothing', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    const people = valueOf(await store.listPeople('all'));
    for (const pair of [{ fromPersonId: 'pet-a', toPersonId: 'person-a' }, { fromPersonId: 'person-a', toPersonId: 'pet-a' }]) {
      expect(await store.mergePeople(pair)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(valueOf(await store.listPeople('all'))).toEqual(people);
  });

  it('merges two pets, keeps the 384-float centroid and indexes the name for search', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    await store.upsertPerson(subject('pet', 'pet-c', null, 2));
    await store.assignFaceObservation('fp-two:pet:0:2', 'pet-c');
    const merged = valueOf(await store.mergePeople({ fromPersonId: 'pet-c', toPersonId: 'pet-a' }));
    expect(merged.movedObservations).toBe(1);
    const pet = valueOf(await store.getPerson('pet-a'));
    expect(pet?.exemplarCount).toBe(2);
    expect(pet?.centroid).toHaveLength(384);
    const client = openReadOnlyDatabase(store.databasePath());
    try {
      expect(client.exec("SELECT tags_text FROM search_documents WHERE fingerprint = 'fp-two'")[0]?.values).toEqual([['Rex']]);
    } finally {
      client.close();
    }
  });

  it('keeps full-text search in sync when a pet is named, merged and forgotten with only pets enabled', async () => {
    const home = await tempHome();
    const store = openCatalog(home);
    await seedBothKinds(store);
    const config = new InMemoryConfig();
    await config.set({ kind: 'home' }, 'pets_enabled', 'true');
    const deps = {
      config,
      downloads: new InMemoryDownloads(),
      faceEngine: new InMemoryFaceEngine(),
      fs: new InMemoryFileSystem(),
      globalCatalog: store,
      jobs: new InMemoryJobs(),
      media: new InMemoryMedia(),
      photos: new InMemoryPhotosStore(),
    };
    const filesFor = (name: string): unknown[] => {
      const client = openReadOnlyDatabase(store.databasePath());
      try {
        return client.exec(`SELECT d.fingerprint FROM search_documents_fts f JOIN search_documents d ON d.rowid = f.rowid WHERE search_documents_fts MATCH '${name}' ORDER BY d.fingerprint`)[0]?.values.flat() ?? [];
      } finally {
        client.close();
      }
    };

    expect((await facesName(deps, { personId: 'pet-b', displayName: 'Mruczek' })).ok).toBe(true);
    expect(filesFor('Mruczek')).toEqual(['fp-two']);
    expect(filesFor('Rex')).toEqual(['fp-one']);
    expect((await facesMerge(deps, { fromPersonId: 'pet-b', toPersonId: 'pet-a' })).ok).toBe(true);
    expect(filesFor('Mruczek')).toEqual([]);
    expect(filesFor('Rex')).toEqual(['fp-one', 'fp-two']);
    expect((await facesForget(deps, { personId: 'pet-a', force: true })).ok).toBe(true);
    expect(filesFor('Rex')).toEqual([]);
    expect(filesFor('Human')).toEqual(['fp-one']);
  });

  it('reclusters one kind and leaves the other byte for byte', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    const faces = valueOf(await store.listFaceObservations({ kind: 'face' }));
    const result = valueOf(await store.replaceFaceClustering({
      kind: 'pet',
      people: [subject('pet', 'pet-new', 'Rex')],
      assignments: [
        { obsId: 'fp-one:pet:0:0', personId: 'pet-new' },
        { obsId: 'fp-two:pet:0:1', personId: null },
        { obsId: 'fp-one:face:0:0', personId: 'pet-new' },
      ],
    }));
    expect(result).toMatchObject({ personsDeleted: 2, personsCreated: 1, observationsReassigned: 2 });
    expect(valueOf(await store.listPeople('face')).map((entry) => entry.personId)).toEqual(['person-a']);
    expect(valueOf(await store.listFaceObservations({ kind: 'face' }))).toEqual(faces);
    expect(await store.replaceFaceClustering({ kind: 'pet', people: [subject('face', 'person-x', null)], assignments: [] }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('purges pets with their index state and pair decisions, never a person', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    await store.upsertPerson(subject('face', 'person-b', null, 1));
    await store.assignFaceObservation('fp-two:face:0:1', 'person-b');
    const decide = (obsAId: string, obsBId: string, personAId: string, personBId: string, day: string) =>
      store.recordPeoplePairDecision({ obsAId, obsBId, personAId, personBId, decision: 'different', decidedAt: `2026-01-${day}T00:00:00.000Z`, source: 'user' });
    expect((await decide('fp-one:face:0:0', 'fp-two:face:0:1', 'person-a', 'person-b', '05')).ok).toBe(true);
    expect((await decide('fp-one:pet:0:0', 'fp-two:pet:0:1', 'pet-a', 'pet-b', '06')).ok).toBe(true);
    expect(valueOf(await store.listPeoplePairDecisions('face')).map((row) => row.obsAId)).toEqual(['fp-one:face:0:0']);
    expect(valueOf(await store.latestUserPeoplePairDecision('face'))?.obsAId).toBe('fp-one:face:0:0');
    expect(valueOf(await store.latestUserPeoplePairDecision('pet'))?.obsAId).toBe('fp-one:pet:0:0');

    const purged = valueOf(await store.purgeFaces('pet'));
    expect(purged).toMatchObject({ peopleDeleted: 2, observationsDeleted: 3 });
    expect(purged.cropPaths.every((crop) => crop.includes('/pets/obs/'))).toBe(true);
    expect(valueOf(await store.listPeople('all')).map((entry) => entry.personId)).toEqual(['person-a', 'person-b']);
    expect(valueOf(await store.faceStatus('face')).observations).toBe(2);
    expect(valueOf(await store.listPeoplePairDecisions('pet'))).toEqual([]);
    expect(valueOf(await store.listPeoplePairDecisions('face'))).toHaveLength(1);
    const client = openReadOnlyDatabase(store.databasePath());
    try {
      expect(client.exec('SELECT COUNT(*) FROM pet_index_state')[0]?.values).toEqual([[0]]);
      expect(client.exec('SELECT COUNT(*) FROM face_index_state')[0]?.values).toEqual([[1]]);
    } finally {
      client.close();
    }
  });

  it('refuses a pair decision between a pet and a person', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    expect(await store.recordPeoplePairDecision({
      obsAId: 'fp-one:face:0:0', obsBId: 'fp-one:pet:0:0', personAId: 'person-a', personBId: 'pet-a',
      decision: 'different', decidedAt: '2026-01-05T00:00:00.000Z', source: 'user',
    })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('re-indexes one kind of a file and trashes both', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    expect(valueOf(await store.deleteFaceObservationsForFile('fp-one', 'pet')).cropPaths).toEqual(['/catalog/pets/obs/fp-one/0-0.jpg']);
    expect(valueOf(await store.listFaceObservations({ kind: 'face', fingerprint: 'fp-one' }))).toHaveLength(1);
    expect(valueOf(await store.deleteFaceObservationsForFile('fp-two', 'all')).cropPaths).toHaveLength(3);
    expect(valueOf(await store.listFaceObservations({ kind: 'all', fingerprint: 'fp-two' }))).toEqual([]);
    expect((await store.forgetEntry('fp-one')).ok).toBe(true);
    const client = openReadOnlyDatabase(store.databasePath());
    try {
      expect(client.exec('SELECT COUNT(*) FROM pet_index_state')[0]?.values).toEqual([[0]]);
    } finally {
      client.close();
    }
  });

  it('numbers unnamed pets and people independently', async () => {
    const store = openCatalog(await tempHome());
    await seedBothKinds(store);
    expect(valueOf(await store.listLibraryFacets()).people).toEqual([
      { personId: 'person-a', kind: 'face', displayName: 'Human', count: 1, fallbackIndex: 0 },
      { personId: 'pet-a', kind: 'pet', displayName: 'Rex', count: 1, fallbackIndex: 0 },
      { personId: 'pet-b', kind: 'pet', displayName: null, count: 1, fallbackIndex: 1 },
    ]);
    expect(valueOf(await store.listPeopleForFile('fp-two'))).toEqual([
      { personId: 'pet-b', kind: 'pet', displayName: null, fallbackIndex: 1 },
    ]);
  });
});
