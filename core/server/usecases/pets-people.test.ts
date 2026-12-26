import { beforeEach, describe, expect, it } from 'vitest';

import { normalizeEmbedding, type FaceObservation, type Person, type SubjectKind } from '@core/domain/index.js';

import { InMemoryPetEngine, petFixture, petObservationFixture } from '../../../test/server/usecases/pet-fakes.js';
import {
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFaceEngine,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
} from '../../../test/server/usecases/test-fakes.js';
import { facesForget, facesMerge, facesName, facesPeople } from './faces.js';

const buildDeps = () => ({
  config: new InMemoryConfig(),
  downloads: new InMemoryDownloads(),
  faceEngine: new InMemoryFaceEngine(),
  fs: new InMemoryFileSystem(),
  globalCatalog: new InMemoryGlobalCatalogStore(),
  jobs: new InMemoryJobs(),
  media: new InMemoryMedia(),
  petEngine: new InMemoryPetEngine(),
  photos: new InMemoryPhotosStore(),
});

let deps: ReturnType<typeof buildDeps>;

const enable = async (...kinds: SubjectKind[]): Promise<void> => {
  await deps.config.set({ kind: 'home' }, 'faces_enabled', String(kinds.includes('face')));
  await deps.config.set({ kind: 'home' }, 'pets_enabled', String(kinds.includes('pet')));
};

const faceCentroid = normalizeEmbedding(Array.from({ length: 128 }, () => 1));
const person: Person = {
  personId: 'person-1', displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: faceCentroid, exemplarCount: 1,
};
const faceObservation: FaceObservation = {
  obsId: 'fp-1:face:1:1', fingerprint: 'fp-1', kind: 'face', frameTsS: 1, bbox: { x: 0, y: 0, width: 100, height: 100 },
  embedding: faceCentroid, quality: 0.95, personId: 'person-1', cropPath: null, media: 'video',
};

const people = async (kind?: SubjectKind | 'all') => {
  const result = await facesPeople(deps, { kind });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.people;
};

const outcomeCode = (result: { ok: boolean; error?: { code: string } }): string => (result.ok ? 'ok' : result.error?.code ?? 'unknown');

beforeEach(async () => {
  deps = buildDeps();
  await deps.globalCatalog.upsertPerson(person);
  await deps.globalCatalog.upsertFaceObservation(faceObservation);
  await deps.globalCatalog.upsertPerson(petFixture({ personId: 'pet-1' }));
  await deps.globalCatalog.upsertPerson(petFixture({ personId: 'pet-2' }));
  await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: 'fp-1:pet:1:1', fingerprint: 'fp-1', personId: 'pet-1' }));
  await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: 'fp-2:pet:1:1', fingerprint: 'fp-2', personId: 'pet-2', species: 'cat' }));
});

describe('people by kind', () => {
  it('returns only people by default and never leaks a species onto them', async () => {
    await enable('face', 'pet');
    const items = await people();
    expect(items.map((item) => item.personId)).toEqual(['person-1']);
    expect(items[0]?.kind).toBe('face');
    expect(items[0]).not.toHaveProperty('species');
  });

  it('returns pets with their species and their own numbering', async () => {
    await enable('face', 'pet');
    expect((await people('pet')).map(({ personId, kind, species, fallbackIndex }) => ({ personId, kind, species, fallbackIndex }))).toEqual([
      { personId: 'pet-1', kind: 'pet', species: 'dog', fallbackIndex: 0 },
      { personId: 'pet-2', kind: 'pet', species: 'cat', fallbackIndex: 1 },
    ]);
  });

  it('derives the species of a mixed pet from the majority of its observations', async () => {
    await enable('pet');
    for (const [index, species] of (['cat', 'cat'] as const).entries()) {
      await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: `fp-9:pet:1:${index + 1}`, fingerprint: 'fp-9', personId: 'pet-1', species }));
    }
    expect((await people('pet'))[0]?.species).toBe('cat');
  });

  it('answers all with people while enabled and with pets while enabled or stored', async () => {
    await enable('face', 'pet');
    expect((await people('all')).map((item) => item.personId)).toEqual(['person-1', 'pet-1', 'pet-2']);
    await enable('pet');
    expect((await people('all')).map((item) => item.personId)).toEqual(['pet-1', 'pet-2']);
    await enable('face');
    expect((await people('all')).map((item) => item.personId)).toEqual(['person-1', 'pet-1', 'pet-2']);
    await enable();
    expect((await people('all')).map((item) => item.personId)).toEqual(['pet-1', 'pet-2']);
  });

  it('keeps stored people behind their switch and stored pets reachable without it', async () => {
    await enable('pet');
    expect(outcomeCode(await facesPeople(deps))).toBe('faces_disabled');
    await enable();
    expect((await people('pet')).map((item) => item.personId)).toEqual(['pet-1', 'pet-2']);
  });

  it('gates each kind on its own switch when nothing is stored', async () => {
    deps = buildDeps();
    await enable('face');
    expect(outcomeCode(await facesPeople(deps, { kind: 'pet' }))).toBe('pets_disabled');
    await enable();
    expect(outcomeCode(await facesPeople(deps, { kind: 'all' }))).toBe('faces_disabled');
  });
});

describe('naming, merging and forgetting by kind', () => {
  it('works for a pet while only pets are enabled and stays closed for people', async () => {
    await enable('pet');
    expect(await facesName(deps, { personId: 'pet-1', displayName: 'Rex' })).toMatchObject({ ok: true, value: { affectedFingerprints: ['fp-1'] } });
    expect(outcomeCode(await facesName(deps, { personId: 'person-1', displayName: 'Alice' }))).toBe('faces_disabled');
    expect(outcomeCode(await facesForget(deps, { personId: 'person-1', force: true }))).toBe('faces_disabled');
    expect(outcomeCode(await facesForget(deps, { personId: 'pet-2', force: true }))).toBe('ok');
  });

  it('keeps stored pets manageable after pet recognition is switched off', async () => {
    await enable();
    expect(outcomeCode(await facesName(deps, { personId: 'pet-1', displayName: 'Rex' }))).toBe('ok');
    expect(outcomeCode(await facesMerge(deps, { fromPersonId: 'pet-2', toPersonId: 'pet-1' }))).toBe('ok');
    expect(outcomeCode(await facesForget(deps, { personId: 'pet-1', force: true }))).toBe('ok');
    expect(outcomeCode(await facesName(deps, { personId: 'person-1', displayName: 'Alice' }))).toBe('faces_disabled');
  });

  it('allows a manual cat and dog merge but never a pet and a person', async () => {
    await enable('pet');
    expect(outcomeCode(await facesMerge(deps, { fromPersonId: 'pet-1', toPersonId: 'person-1' }))).toBe('validation');
    expect(await facesMerge(deps, { fromPersonId: 'pet-2', toPersonId: 'pet-1' })).toMatchObject({ ok: true, value: { movedObservations: 1 } });
  });

  it('answers not_found for an unknown target while any kind is enabled', async () => {
    await enable('pet');
    expect(outcomeCode(await facesName(deps, { personId: 'missing', displayName: 'Rex' }))).toBe('not_found');
  });
});

describe('requests that name the kind of their target', () => {
  it('refuses a target of the other kind and leaves it untouched', async () => {
    await enable('face', 'pet');
    expect(outcomeCode(await facesName(deps, { personId: 'person-1', displayName: 'Rex', kind: 'pet' }))).toBe('validation');
    expect(outcomeCode(await facesName(deps, { personId: 'pet-1', displayName: 'Alice', kind: 'face' }))).toBe('validation');
    expect(outcomeCode(await facesMerge(deps, { fromPersonId: 'pet-2', toPersonId: 'pet-1', kind: 'face' }))).toBe('validation');
    expect(outcomeCode(await facesMerge(deps, { fromPersonId: 'pet-2', toPersonId: 'person-1', kind: 'pet' }))).toBe('validation');
    expect(outcomeCode(await facesForget(deps, { personId: 'person-1', force: true, kind: 'pet' }))).toBe('validation');
    expect(outcomeCode(await facesForget(deps, { personId: 'pet-1', force: true, kind: 'face' }))).toBe('validation');
    expect((await people('all')).map(({ personId, displayName }) => ({ personId, displayName }))).toEqual([
      { personId: 'person-1', displayName: null }, { personId: 'pet-1', displayName: null }, { personId: 'pet-2', displayName: null },
    ]);
  });

  it('names the mismatch before the switch and the confirmation', async () => {
    await enable();
    expect(await facesForget(deps, { personId: 'person-1', force: false, kind: 'pet' }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'person-1 is a person, not a pet' } });
    expect(await facesForget(deps, { personId: 'pet-1', force: false, kind: 'face' }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'pet-1 is a pet, not a person' } });
  });

  it('acts on a matching target and gates an unknown one on the named kind', async () => {
    await enable('pet');
    expect(outcomeCode(await facesName(deps, { personId: 'pet-1', displayName: 'Rex', kind: 'pet' }))).toBe('ok');
    expect(outcomeCode(await facesMerge(deps, { fromPersonId: 'pet-2', toPersonId: 'pet-1', kind: 'pet' }))).toBe('ok');
    expect(outcomeCode(await facesName(deps, { personId: 'missing', displayName: 'Rex', kind: 'pet' }))).toBe('not_found');
    expect(outcomeCode(await facesName(deps, { personId: 'missing', displayName: 'Alice', kind: 'face' }))).toBe('faces_disabled');
  });
});
