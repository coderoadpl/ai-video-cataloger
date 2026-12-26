import { beforeEach, describe, expect, it } from 'vitest';

import { normalizeEmbedding, type Person, type PetSpecies, type SubjectKind } from '@core/domain/index.js';

import { petEmbedding, petFixture, petObservationFixture } from '../../../test/server/usecases/pet-fakes.js';
import {
  InMemoryConfig,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryPhotosStore,
} from '../../../test/server/usecases/test-fakes.js';
import { facesPairs, facesPairsDecide, facesPairsUndo } from './faces-pairs.js';

const buildDeps = () => ({
  config: new InMemoryConfig(),
  fs: new InMemoryFileSystem(),
  globalCatalog: new InMemoryGlobalCatalogStore(),
  jobs: new InMemoryJobs(),
  photos: new InMemoryPhotosStore(),
});

let deps: ReturnType<typeof buildDeps>;

const enable = async (...kinds: SubjectKind[]): Promise<void> => {
  await deps.config.set({ kind: 'home' }, 'faces_enabled', String(kinds.includes('face')));
  await deps.config.set({ kind: 'home' }, 'pets_enabled', String(kinds.includes('pet')));
};

const seedPet = async (personId: string, similarity: number, options: { species?: PetSpecies; photo?: string } = {}): Promise<void> => {
  const embedding = petEmbedding(0, 1, similarity);
  await deps.globalCatalog.upsertPerson(petFixture({ personId, centroid: embedding }));
  const fingerprint = options.photo ?? `fp-${personId}`;
  await deps.globalCatalog.upsertFaceObservation(petObservationFixture({
    obsId: `${fingerprint}:pet:1:${personId}`,
    fingerprint,
    personId,
    embedding,
    species: options.species ?? 'dog',
    media: options.photo === undefined ? 'video' : 'photo',
  }));
};

const seedPerson = async (personId: string): Promise<void> => {
  const centroid = normalizeEmbedding(Array.from({ length: 128 }, (_value, index) => (index === 0 ? 1 : 0)));
  const person: Person = { personId, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid, exemplarCount: 1 };
  await deps.globalCatalog.upsertPerson(person);
  await deps.globalCatalog.upsertFaceObservation({
    obsId: `fp-${personId}:face:1:1`, fingerprint: `fp-${personId}`, kind: 'face', frameTsS: 1, bbox: { x: 0, y: 0, width: 100, height: 100 },
    embedding: centroid, quality: 0.95, personId, cropPath: null, media: 'video',
  });
};

const petPairs = async (): Promise<string[]> => {
  const queue = await facesPairs(deps, { limit: 100, kind: 'pet' });
  if (!queue.ok) throw new Error(queue.error.message);
  expect(queue.value.pending).toBe(queue.value.candidates.length);
  return queue.value.candidates.map(({ a, b }) => `${a.personId}|${b.personId}`);
};

const outcomeCode = (result: { ok: boolean; error?: { code: string } }): string => (result.ok ? 'ok' : result.error?.code ?? 'unknown');

beforeEach(async () => {
  deps = buildDeps();
  await enable('pet');
  await seedPet('pet-anchor', 1);
});

describe('pet pair review queue', () => {
  it('offers pairs from 0.20 up to, but not including, 0.60', async () => {
    await seedPet('pet-low', 0.19);
    expect(await petPairs()).toEqual([]);
    await seedPet('pet-edge', 0.21);
    expect(await petPairs()).toContain('pet-anchor|pet-edge');
    deps = buildDeps();
    await enable('pet');
    await seedPet('pet-anchor', 1);
    await seedPet('pet-near', 0.59);
    expect(await petPairs()).toEqual(['pet-anchor|pet-near']);
    deps = buildDeps();
    await enable('pet');
    await seedPet('pet-anchor', 1);
    await seedPet('pet-same', 0.61);
    expect(await petPairs()).toEqual([]);
  });

  it('reports the pet band and ignores the faces review scope', async () => {
    await deps.config.set({ kind: 'home' }, 'faces_pair_scope', 'wide');
    expect(await facesPairs(deps, { limit: 100, kind: 'pet' })).toMatchObject({ ok: true, value: { scope: 'standard', askLow: 0.2, clusterCut: 0.35 } });
  });

  it('never offers a cat with a dog, two pets of one photo, or a pet with a person', async () => {
    await seedPet('pet-cat', 0.4, { species: 'cat' });
    expect(await petPairs()).toEqual([]);
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({
      obsId: 'ph_1:pet:1:1', fingerprint: 'ph_1', media: 'photo', personId: 'pet-anchor', embedding: petEmbedding(0),
    }));
    await seedPet('pet-together', 0.4, { photo: 'ph_1' });
    await seedPerson('person-1');
    await seedPerson('person-2');
    expect(await petPairs()).toEqual([]);
  });

  it('keeps the queues and their caches apart per kind', async () => {
    await enable('face', 'pet');
    await seedPet('pet-near', 0.5);
    await seedPerson('person-1');
    await seedPerson('person-2');
    const faceQueue = async () => {
      const queue = await facesPairs(deps, { limit: 100 });
      return queue.ok ? queue.value.candidates.map(({ a, b }) => `${a.personId}|${b.personId}`) : queue.error.code;
    };
    expect(await faceQueue()).toEqual(['person-1|person-2']);
    expect(await petPairs()).toEqual(['pet-anchor|pet-near']);
    expect(await faceQueue()).toEqual(['person-1|person-2']);
    expect(await petPairs()).toEqual(['pet-anchor|pet-near']);
  });

  it('keeps reviewing stored pets after pet recognition is switched off', async () => {
    await seedPet('pet-near', 0.5);
    await enable('face');
    const pair = { personAId: 'pet-anchor', personBId: 'pet-near', kind: 'pet' } as const;
    expect(await petPairs()).toEqual(['pet-anchor|pet-near']);
    expect(outcomeCode(await facesPairsDecide(deps, { ...pair, decision: 'different' }))).toBe('ok');
    expect(await facesPairsUndo(deps, { kind: 'pet' })).toMatchObject({ ok: true, value: { undone: true } });
  });

  it('gates each queue on its own switch when nothing is stored', async () => {
    expect(outcomeCode(await facesPairs(deps, { limit: 10 }))).toBe('faces_disabled');
    deps = buildDeps();
    await enable('face');
    expect(outcomeCode(await facesPairs(deps, { limit: 10, kind: 'pet' }))).toBe('pets_disabled');
    expect(outcomeCode(await facesPairsDecide(deps, { personAId: 'a', personBId: 'b', decision: 'same', kind: 'pet' }))).toBe('pets_disabled');
    expect(outcomeCode(await facesPairsUndo(deps, { kind: 'pet' }))).toBe('pets_disabled');
  });
});

describe('pet pair decisions', () => {
  it('records, undoes and merges pets while only pets are enabled', async () => {
    await seedPet('pet-near', 0.5);
    const pair = { personAId: 'pet-anchor', personBId: 'pet-near', kind: 'pet' } as const;

    expect(await facesPairsDecide(deps, { ...pair, decision: 'different' })).toMatchObject({ ok: true, value: { pending: 0 } });
    expect(await petPairs()).toEqual([]);
    expect(await facesPairsUndo(deps, { kind: 'pet' })).toMatchObject({ ok: true, value: { undone: true, pending: 1 } });
    expect(await facesPairsDecide(deps, { ...pair, decision: 'same' })).toMatchObject({ ok: true, value: { merge: { movedObservations: 1 }, pending: 0 } });
    const pets = await deps.globalCatalog.listPeople('pet');
    expect(pets.ok && pets.value).toHaveLength(1);
  });

  it('undoes only decisions of the requested kind', async () => {
    await enable('face', 'pet');
    await seedPet('pet-near', 0.5);
    await facesPairsDecide(deps, { personAId: 'pet-anchor', personBId: 'pet-near', decision: 'different', kind: 'pet' });
    expect(await facesPairsUndo(deps)).toMatchObject({ ok: true, value: { undone: false, reason: 'none_to_undo' } });
    expect(await facesPairsUndo(deps, { kind: 'pet' })).toMatchObject({ ok: true, value: { undone: true } });
  });

  it('answers validation for a subject of the other kind and not_found for an unknown one', async () => {
    await seedPerson('person-1');
    const decide = (personBId: string) => facesPairsDecide(deps, { personAId: 'pet-anchor', personBId, decision: 'same', kind: 'pet' });
    expect(outcomeCode(await decide('person-1'))).toBe('validation');
    expect(outcomeCode(await decide('missing'))).toBe('not_found');
  });
});
