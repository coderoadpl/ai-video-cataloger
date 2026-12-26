import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { API_ROUTES } from '@core/contract/index.js';
import { ok, normalizeEmbedding, type SubjectKind } from '@core/domain/index.js';

import { InMemoryPetEngine, petEmbedding, petFixture, petObservationFixture, seedProxiedPhoto } from '../../../test/server/usecases/pet-fakes.js';
import { InMemoryFileSystem, InMemoryPhotosStore } from '../../../test/server/usecases/test-fakes.js';
import { buildApp } from './app.js';
import { createInMemoryDeps } from './test-support/in-memory-deps.js';

const buildDeps = () => ({
  ...createInMemoryDeps(),
  fs: new InMemoryFileSystem(),
  petEngine: new InMemoryPetEngine(),
  photos: new InMemoryPhotosStore(),
});
type Deps = ReturnType<typeof buildDeps>;

const enable = async (deps: Deps, ...kinds: SubjectKind[]): Promise<void> => {
  await deps.config.set({ kind: 'home' }, 'faces_enabled', String(kinds.includes('face')));
  await deps.config.set({ kind: 'home' }, 'pets_enabled', String(kinds.includes('pet')));
};

const seedPerson = async (deps: Deps, personId: string): Promise<void> => {
  const embedding = normalizeEmbedding(Array.from({ length: 128 }, () => 1));
  await deps.globalCatalog.upsertPerson({
    personId, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1,
  });
  await deps.globalCatalog.upsertFaceObservation({
    obsId: `fp-${personId}:face:1:1`, fingerprint: `fp-${personId}`, kind: 'face', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 },
    embedding, quality: 0.95, personId, cropPath: null, media: 'video',
  });
};

const seedPets = async (deps: Deps): Promise<void> => {
  for (const [index, personId] of ['pet-1', 'pet-2'].entries()) {
    const embedding = petEmbedding(0, 1, index === 0 ? 1 : 0.4);
    await deps.globalCatalog.upsertPerson(petFixture({ personId, centroid: embedding }));
    await deps.globalCatalog.upsertFaceObservation(petObservationFixture({ obsId: `fp-${personId}:pet:1:1`, fingerprint: `fp-${personId}`, personId, embedding }));
  }
};

const seedBothKinds = async (deps: Deps): Promise<void> => {
  await seedPerson(deps, 'person-1');
  await seedPets(deps);
};

const post = (app: ReturnType<typeof buildApp>, path: string, body: unknown = {}, method = 'POST') =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const errorCode = async (response: Response): Promise<string> =>
  z.object({ error: z.object({ code: z.string() }) }).parse(await response.json()).error.code;

const personIds = async (app: ReturnType<typeof buildApp>, query: string): Promise<string[]> =>
  z.object({ data: z.object({ people: z.array(z.object({ personId: z.string() })) }) })
    .parse(await (await app.request(`/api/faces/people${query}`)).json()).data.people.map((person) => person.personId);

const finishedJob = async (deps: Deps, response: Response) => {
  const { jobId } = z.object({ data: z.object({ jobId: z.string() }) }).parse(await response.json()).data;
  return vi.waitFor(async () => {
    const job = await deps.jobs.get(jobId);
    if (!job.ok || job.value === null || job.value.status === 'queued' || job.value.status === 'running') throw new Error('Job is still running');
    return job.value;
  });
};

describe('pet model routes', () => {
  it('reports, installs and removes the pack, and asks for confirmation before removing it', async () => {
    const deps = buildDeps();
    const app = buildApp(deps);
    const readiness = async () => API_ROUTES.petArtifactsStatus.output.parse(
      z.object({ data: z.unknown() }).parse(await (await app.request('/api/models/pets')).json()).data,
    );
    expect(await readiness()).toMatchObject({ ready: false, artifacts: [{ artifactId: 'pet-detector/dfine-s-coco' }, { artifactId: 'pet-embedder/dinov2-small' }] });

    expect(await finishedJob(deps, await post(app, '/api/models/pets/install'))).toMatchObject({ kind: 'pet_artifact_download', status: 'completed' });
    expect(await readiness()).toMatchObject({ ready: true });

    const unconfirmed = await post(app, '/api/models/pets', {}, 'DELETE');
    expect(await errorCode(unconfirmed)).toBe('confirmation_required');
    expect(await readiness()).toMatchObject({ ready: true });

    const removed = await post(app, '/api/models/pets', { force: true }, 'DELETE');
    expect(await removed.json()).toEqual({ ok: true, data: { removed: ['pet-detector/dfine-s-coco', 'pet-embedder/dinov2-small'] } });
    expect(await readiness()).toMatchObject({ ready: false });
  });

  it('answers conflict while the pack is in use', async () => {
    const deps = buildDeps();
    const held = await deps.jobs.acquireResource('pet-artifacts');
    if (!held.ok) throw new Error(held.error.message);
    const response = await post(buildApp(deps), '/api/models/pets', { force: true }, 'DELETE');
    held.value();
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('conflict');
  });
});

describe('pet lifecycle routes', () => {
  it('gates indexing and regrouping on pets_enabled while status always answers', async () => {
    const deps = buildDeps();
    const app = buildApp(deps);
    for (const [path, body] of [['/api/pets/index', { root: '/photos' }], ['/api/pets/recluster', {}], ['/api/pets/purge', { force: true }]] as const) {
      const response = await post(app, path, body);
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('pets_disabled');
    }
    expect(await (await app.request('/api/pets/status')).json()).toMatchObject({ ok: true, data: { enabled: false, petCount: 0 } });
  });

  it('indexes with the composed pet engine, reports, regroups and purges only pets', async () => {
    const deps = buildDeps();
    const app = buildApp(deps);
    await enable(deps, 'pet');
    await seedPerson(deps, 'person-1');
    await seedProxiedPhoto(deps, { fingerprint: 'photo-1', folder: '/photos', fileName: 'a.jpg', proxyWidth: 640, proxyHeight: 480 });
    await seedProxiedPhoto(deps, { fingerprint: 'photo-2', folder: '/photos', fileName: 'b.jpg', proxyWidth: 640, proxyHeight: 480 });
    await finishedJob(deps, await post(app, '/api/models/pets/install'));

    expect(await finishedJob(deps, await post(app, '/api/pets/index', { root: '/photos' }))).toMatchObject({
      kind: 'pets_index', status: 'completed', result: { photo: { indexed: 2, observationsAdded: 2 } },
    });
    expect(deps.petEngine.detectInputs).toHaveLength(2);
    expect(await (await app.request('/api/pets/status')).json()).toMatchObject({
      data: { enabled: true, artifactsInstalled: true, photosWithPets: 2, photosProcessed: 2, petCount: 1, observationCount: 2 },
    });
    expect(await finishedJob(deps, await post(app, '/api/pets/recluster', { dryRun: true }))).toMatchObject({
      kind: 'pets_recluster', status: 'completed', result: { dryRun: true, observations: 2 },
    });

    expect(await errorCode(await post(app, '/api/pets/purge'))).toBe('confirmation_required');
    expect(await (await post(app, '/api/pets/purge', { force: true })).json()).toMatchObject({ ok: true, data: { petsDeleted: 1, observationsDeleted: 2 } });
    expect(await deps.globalCatalog.faceStatus('face')).toMatchObject({ ok: true, value: { people: 1, observations: 1 } });
  });

  it('passes skipPets to a photo run', async () => {
    const deps = buildDeps();
    await enable(deps, 'pet');
    await seedProxiedPhoto(deps, { fingerprint: 'photo-1', folder: '/photos', fileName: 'a.jpg', proxyWidth: 640, proxyHeight: 480 });
    const app = buildApp(deps);
    for (const [skipPets, reason] of [[true, 'flag'], [false, 'artifacts_missing']] as const) {
      const job = await finishedJob(deps, await post(app, '/api/photos/process', { root: '/photos', skipPets }));
      expect(job.progressEvents.map((event) => event.progress)).toContainEqual(expect.objectContaining({
        step: 'photo-pets-skipped', data: { root: '/photos', reason },
      }));
    }
    expect(deps.petEngine.detectInputs).toEqual([]);
  });

  it('passes skipPets to a drive run', async () => {
    const deps = buildDeps();
    const enqueue = vi.spyOn(deps.jobs, 'enqueue').mockResolvedValue(ok({ jobId: 'job-1' }));
    const app = buildApp(deps);
    await post(app, '/api/process-drive', { root: '/drive', skipPets: true });
    expect(enqueue.mock.calls[0]?.[0].payload).toMatchObject({ skipPets: true });
  });
});

describe('GET /api/faces/people by kind', () => {
  it('lists every kind by default and one kind on request, with the species of a pet', async () => {
    const deps = buildDeps();
    await enable(deps, 'face', 'pet');
    await seedBothKinds(deps);
    const app = buildApp(deps);
    expect(await personIds(app, '')).toEqual(['person-1', 'pet-1', 'pet-2']);
    expect(await personIds(app, '?kind=all')).toEqual(['person-1', 'pet-1', 'pet-2']);
    expect(await personIds(app, '?kind=face')).toEqual(['person-1']);
    expect(await (await app.request('/api/faces/people?kind=pet')).json()).toMatchObject({
      data: { people: [{ personId: 'pet-1', kind: 'pet', species: 'dog' }, { personId: 'pet-2', kind: 'pet', species: 'dog' }] },
    });
    expect((await app.request('/api/faces/people?kind=bird')).status).toBe(400);
  });

  it('keeps kind=face closed while faces are off even when pets are available', async () => {
    const deps = buildDeps();
    await enable(deps, 'pet');
    await seedBothKinds(deps);
    const response = await buildApp(deps).request('/api/faces/people?kind=face');
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('faces_disabled');
  });

  it('caches each kind on its own and drops the entry when a switch changes', async () => {
    const deps = buildDeps();
    const revision = { stateRevision: () => '1:1:1' };
    Object.assign(deps.globalCatalog, revision);
    Object.assign(deps.photos, revision);
    await enable(deps, 'face', 'pet');
    await seedPerson(deps, 'person-1');
    const listPeople = vi.spyOn(deps.globalCatalog, 'listPeople');
    const app = buildApp(deps);

    expect(await personIds(app, '?kind=face')).toEqual(['person-1']);
    expect(await personIds(app, '?kind=pet')).toEqual([]);
    expect(await personIds(app, '?kind=all')).toEqual(['person-1']);
    const reads = listPeople.mock.calls.length;
    expect(await personIds(app, '?kind=face')).toEqual(['person-1']);
    expect(await personIds(app, '?kind=pet')).toEqual([]);
    expect(await personIds(app, '')).toEqual(['person-1']);
    expect(listPeople.mock.calls.length).toBe(reads);

    await enable(deps, 'face');
    expect((await app.request('/api/faces/people?kind=pet')).status).toBe(409);
    await enable(deps, 'pet');
    expect((await app.request('/api/faces/people?kind=face')).status).toBe(409);
    expect(await personIds(app, '?kind=all')).toEqual([]);
  });
});

describe('pair review by kind', () => {
  it('reviews pets separately from people and keeps both queues cached', async () => {
    const deps = buildDeps();
    await enable(deps, 'face', 'pet');
    await seedPerson(deps, 'person-1');
    await seedPerson(deps, 'person-2');
    await seedPets(deps);
    const revision = { stateRevision: () => '1:1:1' };
    Object.assign(deps.globalCatalog, revision);
    Object.assign(deps.photos, revision);
    const decisions = vi.spyOn(deps.globalCatalog, 'listPeoplePairDecisions');
    const app = buildApp(deps);
    const pairs = async (query: string) => z.object({ data: z.object({ askLow: z.number(), candidates: z.array(z.object({ a: z.object({ personId: z.string() }), b: z.object({ personId: z.string() }) })) }) })
      .parse(await (await app.request(`/api/faces/pairs${query}`)).json()).data;
    for (let round = 0; round < 2; round += 1) {
      expect((await pairs('')).candidates.flatMap(({ a, b }) => [a.personId, b.personId]).sort()).toEqual(['person-1', 'person-2']);
      expect((await pairs('?kind=pet')).candidates.flatMap(({ a, b }) => [a.personId, b.personId]).sort()).toEqual(['pet-1', 'pet-2']);
    }
    expect(decisions.mock.calls).toEqual([['face'], ['pet']]);
    expect((await app.request('/api/faces/pairs?kind=all')).status).toBe(400);
  });

  it('records and undoes a pet answer without touching the people queue', async () => {
    const deps = buildDeps();
    await enable(deps, 'pet');
    await seedPets(deps);
    const app = buildApp(deps);
    const answer = { personAId: 'pet-1', personBId: 'pet-2', decision: 'different' };
    expect(await errorCode(await post(app, '/api/faces/pairs/decide', answer))).toBe('faces_disabled');
    expect(await (await post(app, '/api/faces/pairs/decide', { ...answer, kind: 'pet' })).json()).toMatchObject({ ok: true, data: { decision: 'different', pending: 0 } });
    expect(await errorCode(await post(app, '/api/faces/pairs/undo'))).toBe('faces_disabled');
    expect(await (await post(app, '/api/faces/pairs/undo', { kind: 'pet' })).json()).toMatchObject({ ok: true, data: { undone: true, pending: 1 } });
  });
});
