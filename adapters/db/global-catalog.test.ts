import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GLOBAL_CATALOG_SCHEMA_VERSION,
  appError,
  configDescriptorSchema,
  configId,
  err,
  ok,
  type CatalogFile,
  type CatalogFolder,
  type CatalogVariant,
  type FaceObservation,
  type Person,
} from '@core/domain/index.js';

import type { CatalogSearchFilters } from '@core/server/ports.js';

import { scaledTimeout } from '../../test/helpers/gate-timeout.js';

import { SqliteGlobalCatalogStore, type GlobalCatalogAdapterOptions } from './global-catalog.js';
import { SqliteClient, openHomeDatabase, openReadOnlyDatabase } from './sqlite-client.js';
import {
  createGlobalCatalogSchemaSqlV1,
  migrateGlobalCatalogSchemaSqlV2,
  migrateGlobalCatalogSchemaSqlV3,
  migrateGlobalCatalogSchemaSqlV4,
  migrateGlobalCatalogSchemaSqlV5,
  migrateGlobalCatalogSchemaSqlV6,
  migrateGlobalCatalogSchemaSqlV7,
  migrateGlobalCatalogSchemaSqlV8,
  migrateGlobalCatalogSchemaSqlV9,
  migrateGlobalCatalogSchemaSqlV10,
  migrateGlobalCatalogSchemaSqlV11,
  migrateGlobalCatalogSchemaSqlV12,
} from './global-catalog-schema.js';
import { failCheckpoints } from './test-support/sqlite-queries.js';

const tempRoots: string[] = [];
const stores: SqliteGlobalCatalogStore[] = [];

const createStore = (options: GlobalCatalogAdapterOptions): SqliteGlobalCatalogStore => {
  const store = new SqliteGlobalCatalogStore(options);
  stores.push(store);
  return store;
};

const catalogPath = (home: string): string => path.join(home, '.ai-video-cataloger', 'catalog.db');

const createLegacyCatalog = async (home: string): Promise<SqliteClient> => {
  const databasePath = catalogPath(home);
  await mkdir(path.dirname(databasePath), { recursive: true });
  return new SqliteClient(databasePath, false);
};

const NO_SEARCH_FILTERS: CatalogSearchFilters = {
  tagTermSets: [],
  personIds: [],
  place: null,
  capturedFrom: null,
  capturedTo: null,
  hasGps: null,
  folderId: null,
  excludeFolderIds: [],
  excludeMissing: false,
};

const tempHome = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-global-'));
  tempRoots.push(root);
  return root;
};

const folder: CatalogFolder = {
  folderId: '22222222-2222-4222-8222-222222222222',
  currentPath: '/media/drive-a',
  displayName: 'drive-a',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-02T00:00:00.000Z',
};

const file: CatalogFile = {
  fingerprint: 'fp-abc',
  folderId: folder.folderId,
  fileName: 'clip.mp4',
  size: 1024,
  durationS: 30.5,
  width: null,
  height: null,
  gpsLat: null,
  gpsLon: null,
  processedAt: '2026-01-03T00:00:00.000Z',
  analyzer: 'openai',
  model: 'gpt-4.1-mini',
  missingAt: null,
  capturedAt: null,
  capturedAtSource: null,
  gpsSource: null,
  gpsAccuracyM: null,
  gpsIntervalKind: null,
  gpsResolvedAt: null,
  place: null,
};

describe('SqliteGlobalCatalogStore', () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const store of stores.splice(0).reverse()) await store.dispose();
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it.each([18, 19])('W99 A1 upgrades v%s losslessly and opens twice', async (version) => {
    const home = await tempHome();
    const seed = createStore({ homeDirectory: home });
    await seed.upsertFolder(folder);
    await seed.upsertFile(file);
    const databasePath = seed.databasePath();
    await seed.dispose();

    const before = openHomeDatabase(databasePath);
    before.run('DROP TABLE IF EXISTS people_pair_decisions');
    before.run('UPDATE schema_meta SET version = ?', [version]);
    const tables = ['folders', 'files', 'analyses', 'tags', 'file_tags', 'tag_aliases', 'drive_runs', 'people', 'face_observations', 'face_index_state', 'analysis_configs', 'search_documents', 'grid_thumbnail_state', 'pending_face_crop_cleanup'];
    const snapshot = snapshotAllTables(before, tables);
    before.close();
    for (let opening = 0; opening < 2; opening += 1) {
      const store = createStore({ homeDirectory: home });
      expect((await store.counts()).ok).toBe(true);
      expect((await store.dispose()).ok).toBe(true);
      const after = openReadOnlyDatabase(databasePath);
      try {
        expect(after.exec('SELECT * FROM people_pair_decisions')).toEqual([]);
        expect(after.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[GLOBAL_CATALOG_SCHEMA_VERSION]]);
        expect(snapshotAllTables(after, tables)).toEqual(snapshot);
      } finally { after.close(); }
    }
  });

  it('W99 A1 normalizes upserts, selects the latest user row and deletes either anchor', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    for (const [obsId, personId] of [['a', 'pa'], ['b', null], ['c', 'pa'], ['d', null]]) {
      if (obsId === undefined || obsId === null || personId === undefined) continue;
      await store.upsertFaceObservation({ obsId, fingerprint: obsId, personId, kind: 'face', media: 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding: Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0), quality: 0.9, cropPath: null });
    }
    const row = { obsAId: 'a', obsBId: 'b', personAId: 'pa', personBId: null, decision: 'different' as const, decidedAt: '2026-01-01T00:00:00.000Z', source: 'user' as const };
    expect((await store.recordPeoplePairDecision(row)).ok).toBe(true);
    expect((await store.recordPeoplePairDecision({ ...row, obsAId: 'b', obsBId: 'a', personAId: null, personBId: 'pa', decision: 'skip' })).ok).toBe(true);
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([{ ...row, decision: 'skip' }]));
    await store.recordPeoplePairDecision({ ...row, obsAId: 'c', obsBId: 'd', source: 'import', decidedAt: '2026-02-01T00:00:00.000Z' });
    expect(await store.latestUserPeoplePairDecision('face')).toEqual(ok({ ...row, decision: 'skip' }));
    await store.deletePeoplePairDecisionsForObservations(['b']);
    expect(await store.latestUserPeoplePairDecision('face')).toEqual(ok(null));
    await store.deletePeoplePairDecisionsForObservations(['c']);
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([]));
    await store.recordPeoplePairDecision(row);
    await store.deletePeoplePairDecision('b', 'a');
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([]));
    await store.dispose();
  });

  it('W99 A5 refreshes decision person columns inside replacement and retains unassigned anchors', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    const embedding = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
    await store.upsertPerson({ personId: 'old', displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 2 });
    for (const obsId of ['a', 'b']) await store.upsertFaceObservation({ obsId, fingerprint: obsId, kind: 'face', media: 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, personId: 'old', cropPath: null });
    const decision = { obsAId: 'a', obsBId: 'b', personAId: 'old', personBId: 'old', decision: 'different' as const, source: 'user' as const, decidedAt: '2026-01-01T00:00:00.000Z' };
    await store.recordPeoplePairDecision(decision);
    await store.replaceFaceClustering({ kind: 'face', people: [{ personId: 'new', displayName: null, kind: 'face', createdAt: decision.decidedAt, centroid: embedding, exemplarCount: 1 }], assignments: [{ obsId: 'a', personId: 'new' }, { obsId: 'b', personId: null }] });
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([{ ...decision, personAId: 'new', personBId: null }]));
    await store.dispose();
  });

  it.each(['forget-person', 'delete-photo', 'forget-video', 'purge', 'hide'])('W99 A6 maintains decisions during %s', async (action) => {
    const store = createStore({ homeDirectory: await tempHome() });
    const embedding = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
    await store.upsertFolder(folder);
    for (const id of ['a', 'b', 'c', 'd']) {
      await store.upsertFile({ ...file, fingerprint: id });
      await store.upsertPerson({ personId: id, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1 });
      await store.upsertFaceObservation({ obsId: id, fingerprint: id, personId: id, kind: 'face', media: action === 'delete-photo' ? 'photo' : 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null });
    }
    const row = { obsAId: 'a', obsBId: 'b', personAId: 'a', personBId: 'b', decision: 'different' as const, source: 'user' as const, decidedAt: '2026-01-01T00:00:00.000Z' };
    const unrelated = { ...row, obsAId: 'c', obsBId: 'd', personAId: 'c', personBId: 'd' };
    await store.recordPeoplePairDecision(row);
    await store.recordPeoplePairDecision(unrelated);
    if (action === 'forget-person') await store.forgetPerson('a');
    if (action === 'delete-photo') await store.deleteFaceObservationsForFile('a', 'face');
    if (action === 'forget-video') await store.forgetEntry('a');
    if (action === 'purge') await store.purgeFaces('face');
    if (action === 'hide') await store.setHidden(['a'], 1);
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok(action === 'purge' ? [] : action === 'hide' ? [row, unrelated] : [unrelated]));
    await store.dispose();
  });

  it('W99 A6 rekeys merges and invalidates only different rows made equal by this merge', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    for (const personId of ['a', 'b', 'c']) await store.upsertPerson({ personId, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: Array.from({ length: 128 }, () => 0), exemplarCount: 0 });
    for (const [obsId, personId] of [['o-a', 'a'], ['o-b', 'b'], ['o-c', 'c'], ['old-mixed-a', 'b'], ['old-mixed-b', 'b']] as const) {
      await store.upsertFaceObservation({ obsId, fingerprint: obsId, personId, kind: 'face', media: 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding: Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0), quality: 0.9, cropPath: null });
    }
    const row = { obsAId: 'o-a', obsBId: 'o-b', personAId: 'a', personBId: 'b', decision: 'different' as const, source: 'user' as const, decidedAt: '2026-01-01T00:00:00.000Z' };
    await store.recordPeoplePairDecision(row);
    await store.recordPeoplePairDecision({ ...row, obsBId: 'o-c', personBId: 'c' });
    await store.recordPeoplePairDecision({ ...row, obsAId: 'old-mixed-a', obsBId: 'old-mixed-b', personAId: 'b', personBId: 'b' });
    expect(await store.mergePeople({ fromPersonId: 'a', toPersonId: 'b' })).toMatchObject({ value: { decisionsInvalidated: 1 } });
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([
      { ...row, obsBId: 'o-c', personAId: 'b', personBId: 'c' },
      { ...row, obsAId: 'old-mixed-a', obsBId: 'old-mixed-b', personAId: 'b', personBId: 'b' },
    ]));
    await store.dispose();
  });

  it('FPR-003 invalidates merge contradictions through observation ownership despite stale cached IDs', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    const embedding = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
    const observations = ['a', 'b'].map((id) => ({ obsId: id, fingerprint: id, personId: null, kind: 'face' as const, media: 'video' as const, frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null }));
    for (const observation of observations) {
      await store.upsertPerson({ personId: observation.obsId, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1 });
      await store.upsertFaceObservation(observation);
    }
    await store.recordPeoplePairDecision({ obsAId: 'a', obsBId: 'b', personAId: null, personBId: null, decision: 'different', source: 'user', decidedAt: '2026-01-01T00:00:00.000Z' });
    for (const observation of observations) await store.upsertFaceObservation({ ...observation, personId: observation.obsId });
    expect(await store.listPeoplePairDecisions('face')).toMatchObject({ value: [{ personAId: null, personBId: null }] });
    expect(await store.mergePeople({ fromPersonId: 'a', toPersonId: 'b' })).toMatchObject({ value: { decisionsInvalidated: 1 } });
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([]));
    await store.dispose();
  });

  it('FPR-003 refreshes both decision endpoints on assignment and invalidates a newly contradictory merge', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    const embedding = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
    for (const id of ['a', 'b']) {
      await store.upsertPerson({ personId: id, displayName: null, kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1 });
      await store.upsertFaceObservation({ obsId: id, fingerprint: id, personId: null, kind: 'face', media: 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null });
    }
    await store.recordPeoplePairDecision({ obsAId: 'a', obsBId: 'b', personAId: null, personBId: null, decision: 'different', source: 'user', decidedAt: '2026-01-01T00:00:00.000Z' });
    await store.assignFaceObservation('a', 'a');
    await store.assignFaceObservation('b', 'b');
    expect(await store.listPeoplePairDecisions('face')).toMatchObject({ value: [{ personAId: 'a', personBId: 'b' }] });
    expect(await store.mergePeople({ fromPersonId: 'a', toPersonId: 'b' })).toMatchObject({ value: { decisionsInvalidated: 1 } });
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([]));
    await store.dispose();
  });

  it.each(['missing', 'reassigned'])('FPR-006 rejects a decision whose selected anchor is %s', async (change) => {
    const store = createStore({ homeDirectory: await tempHome() });
    const embedding = Array.from({ length: 128 }, (_, i) => i === 0 ? 1 : 0);
    for (const id of ['a', 'b']) await store.upsertFaceObservation({ obsId: id, fingerprint: id, personId: id, kind: 'face', media: 'video', frameTsS: 0, bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null });
    if (change === 'missing') await store.deleteFaceObservationsForFile('a', 'face');
    else await store.assignFaceObservation('a', null);
    expect(await store.recordPeoplePairDecision({ obsAId: 'a', obsBId: 'b', personAId: 'a', personBId: 'b', decision: 'different', source: 'user', decidedAt: '2026-01-01T00:00:00.000Z' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await store.listPeoplePairDecisions('face')).toEqual(ok([]));
    await store.dispose();
  });

  it('PE03 defers competing flushes and serializes unrelated batches', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertFolder(folder);
    let enter = (): void => {};
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = store.withBatch(async () => {
      await store.upsertFile(file);
      enter();
      await gate;
      return ok(undefined);
    });
    await entered;
    let flushed = false;
    const flush = store.flush().then((result) => { flushed = true; return result; });
    let secondEntered = false;
    const second = store.withBatch(async () => {
      secondEntered = true;
      return store.upsertFile({ ...file, fingerprint: 'second' });
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const prematureFlush = flushed;
    const overlappingBatch = secondEntered;
    release();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect((await flush).ok).toBe(true);
    expect(prematureFlush).toBe(false);
    expect(overlappingBatch).toBe(false);
    expect(await store.getFile(file.fingerprint)).toMatchObject({ ok: true, value: { fingerprint: file.fingerprint } });
    await store.dispose();
  });

  it('PE02 atomically updates centroids without overwriting names or recreating deleted people', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertPerson(personFor('person-a', 1));
    await store.setPersonName('person-a', 'Renamed');
    expect((await store.updatePersonCentroid('person-a', Array.from({ length: 128 }, () => 0.2))).ok).toBe(true);
    expect(await store.getPerson('person-a')).toMatchObject({ ok: true, value: { displayName: 'Renamed', exemplarCount: 2 } });
    await store.forgetPerson('person-a');
    expect(await store.updatePersonCentroid('person-a', Array.from({ length: 128 }, () => 0.2))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await store.getPerson('person-a')).toEqual(ok(null));
    await store.dispose();
  });

  it('PE07 retains pending crop cleanup across deletion retries and reopening', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPerson(personFor('person-a', 1));
    await store.upsertFaceObservation({ ...observationFor('obs-a', 'fp-a', 'person-a'), cropPath: 'faces/obs/fp-a/crop.jpg' });
    await store.forgetPerson('person-a');
    await store.dispose();
    const reopened = createStore({ homeDirectory: home });
    expect(await reopened.forgetPerson('person-a')).toMatchObject({ ok: true, value: { cropPaths: ['faces/obs/fp-a/crop.jpg'] } });
    expect(await reopened.purgeFaces('face')).toMatchObject({ ok: true, value: { cropPaths: ['faces/obs/fp-a/crop.jpg'] } });
    await reopened.completeFaceCropCleanup('faces/obs/fp-a/crop.jpg');
    expect(await reopened.purgeFaces('face')).toMatchObject({ ok: true, value: { cropPaths: [] } });
    await reopened.dispose();
  });

  it('PE04 rebuilds search for both sides when a merge carries a name', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFile({ ...file, fingerprint: 'target-file' });
    await store.upsertPerson(personFor('source', 1));
    await store.upsertPerson({ ...personFor('target', 1), displayName: null });
    await store.upsertFaceObservation(observationFor('source-obs', file.fingerprint, 'source'));
    await store.upsertFaceObservation(observationFor('target-obs', 'target-file', 'target'));
    expect(await store.mergePeople({ fromPersonId: 'source', toPersonId: 'target' })).toMatchObject({ ok: true, value: { affectedFingerprints: expect.arrayContaining([file.fingerprint, 'target-file']) } });
    await store.flush();

    const client = openReadOnlyDatabase(store.databasePath());
    expect(client.exec("SELECT tags_text FROM search_documents WHERE fingerprint = 'target-file'")[0]?.values[0]?.[0]).toContain('source');
    client.close();
    await store.dispose();
  });

  it('PE05 rebuilds search when a deterministic cluster keeps its id but loses its name', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertPerson(personFor('person-a', 1));
    await store.upsertFaceObservation(observationFor('obs-a', file.fingerprint, 'person-a'));
    expect(await store.replaceFaceClustering({ kind: 'face', people: [{ ...personFor('person-a', 1), displayName: null }], assignments: [{ obsId: 'obs-a', personId: 'person-a' }] })).toMatchObject({ ok: true, value: { observationsReassigned: 0, affectedFingerprints: [file.fingerprint] } });
    await store.flush();

    const client = openReadOnlyDatabase(store.databasePath());
    expect(client.exec('SELECT tags_text FROM search_documents')[0]?.values[0]?.[0]).not.toContain('person-a');
    client.close();
    await store.dispose();
  });

  it('PE14 computes status without selecting observation payloads', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertFaceObservation(observationFor('obs-a', 'fp-a', null));

    const prepare = vi.spyOn(SqliteClient.prototype, 'prepare');
    expect(await store.faceStatus('face')).toMatchObject({ ok: true, value: { observations: 1, unassignedObservations: 1 } });
    expect(prepare.mock.calls.map(([sql]) => sql).filter((sql) => /select.*(?:embedding|bbox_json).*face_observations/iu.test(sql))).toEqual([]);
    prepare.mockRestore();
    await store.dispose();
  });

  it('CP-04 aggregates visible distinct files with stable fallback order', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertPerson({ ...personFor('person-a', 2), displayName: null });
    await store.upsertFaceObservation({ ...observationFor('obs-a', 'photo-a', 'person-a'), media: 'photo' });
    await store.upsertFaceObservation({ ...observationFor('obs-b', 'photo-b', 'person-a'), media: 'photo' });
    expect(await store.listLibraryFacets(['photo-a'])).toMatchObject({ ok: true, value: { people: [{ personId: 'person-a', displayName: null, fallbackIndex: 0, count: 1 }] } });
    await store.dispose();
  });

  it('CAT-06 reads and durably removes thumbnail provenance for rename cleanup', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const state = { outputPath: 'old.grid.jpg', generationVersion: 1, sourcePath: 'old.mp4', sourceKind: 'video', primary: true } as const;
    await store.recordGridThumbnail(state);
    expect(await store.getGridThumbnail(state.outputPath)).toEqual(ok(state));
    expect(await store.deleteGridThumbnail(state.outputPath)).toEqual(ok(undefined));
    await store.dispose();
    const reopened = createStore({ homeDirectory: home });
    expect(await reopened.getGridThumbnail(state.outputPath)).toEqual(ok(null));
    await reopened.dispose();
  });

  it('CP-07 persists generation provenance and returns only missing, stale or fallback thumbnails', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.recordGridThumbnail({ outputPath: 'current.jpg', generationVersion: 1, sourcePath: 'frame.jpg', sourceKind: 'frame', primary: true });
    await store.recordGridThumbnail({ outputPath: 'fallback.jpg', generationVersion: 1, sourcePath: 'video.mp4', sourceKind: 'video', primary: false });
    await store.dispose();
    const reopened = createStore({ homeDirectory: home });
    expect(await reopened.listGridThumbnailCandidates(['current.jpg', 'fallback.jpg', 'missing.jpg'], 1)).toEqual(ok(['fallback.jpg', 'missing.jpg']));
    expect(await reopened.listGridThumbnailCandidates(['current.jpg'], 2)).toEqual(ok(['current.jpg']));
    await reopened.upsertFolder(folder);
    await reopened.upsertFile(file);
    expect(await reopened.listVideoThumbnailFingerprints(folder.currentPath)).toEqual(ok([{ fingerprint: file.fingerprint, fileName: file.fileName, finalName: null }]));
    await reopened.dispose();
  });

  it('PE03 keeps a competing ordinary write outside a rolled-back batch', async () => {
    const store = createStore({ homeDirectory: await tempHome() });
    await store.upsertFolder(folder);
    const write = store.upsertFile(file);
    const batch = store.withBatch(async () => {
      await Promise.resolve();
      return err(appError('validation', 'Rollback requested'));
    });
    expect((await write).ok).toBe(true);
    expect((await batch).ok).toBe(false);
    expect(await store.getFile(file.fingerprint)).toMatchObject({ ok: true, value: { fingerprint: file.fingerprint } });
    await store.dispose();
  });

  it('PE03 suspends an armed auto-flush timer throughout an asynchronous batch', async () => {
    vi.useFakeTimers();
    let persisted = 0;
    const store = createStore({ homeDirectory: await tempHome(), onPersist: () => { persisted += 1; } });
    await store.upsertFolder(folder);
    const result = await store.withBatch(async () => {
      await store.upsertFile(file);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(persisted).toBe(0);
      return ok(undefined);
    });
    expect(result.ok).toBe(true);
    expect(persisted).toBe(1);
    await store.dispose();
  });

  it('migrates a fresh database and persists upserts across reopen', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect(store.databasePath()).toBe(path.join(home, '.ai-video-cataloger', 'catalog.db'));

    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.upsertFile(file)).ok).toBe(true);
    expect((await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    })).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 1, files: 1, analyses: 1 });

    const records = await reopened.listFolderRecords(folder.folderId);
    expect(records.ok && records.value.length).toBe(1);
    if (records.ok) {
      expect(records.value[0]?.file.durationS).toBe(30.5);
      expect(records.value[0]?.analysis?.language).toBe('en');
    }

    const search = await reopened.search({ match: 'clip*', rankingTerms: ['clip'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows[0]?.fingerprint).toBe(file.fingerprint);
    expect(search.ok && search.value.rows[0]?.tags).toEqual(['a-clip']);
  });

  it('excludes hidden files from default search, map locations, and facets', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const hiddenFile: CatalogFile = {
      ...file,
      fingerprint: 'fp-hidden',
      fileName: 'hidden.mp4',
      gpsLat: 52,
      gpsLon: 21,
      capturedAt: '2026-01-04T00:00:00.000Z',
    };
    const visibleFile: CatalogFile = {
      ...file,
      fingerprint: 'fp-visible',
      fileName: 'visible.mp4',
      gpsLat: 50,
      gpsLon: 19,
      capturedAt: '2026-01-05T00:00:00.000Z',
    };
    await store.upsertFolder(folder);
    await store.upsertFile(hiddenFile);
    await store.upsertFile(visibleFile);
    await store.upsertAnalysis({ fingerprint: 'fp-hidden', finalName: null, description: 'hidden clip', transcript: '', language: 'en', tags: ['hidden-tag'] });
    await store.upsertAnalysis({ fingerprint: 'fp-visible', finalName: null, description: 'visible clip', transcript: '', language: 'en', tags: ['visible-tag'] });
    expect(await store.setHidden(['fp-hidden'], 1)).toMatchObject({ ok: true, value: { changed: 1, unchanged: 0 } });

    const defaultSearch = await store.search({ match: null, rankingTerms: [], filters: NO_SEARCH_FILTERS, sort: 'captured_desc', limit: 10, offset: 0 });
    const hiddenSearch = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, hidden: 'only' },
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });
    const includedSearch = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, hidden: 'include' },
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });
    const locations = await store.listLocations();
    const facets = await store.listLibraryFacets();

    expect(defaultSearch.ok && defaultSearch.value.rows.map((row) => row.fingerprint)).toEqual(['fp-visible']);
    expect(hiddenSearch.ok && hiddenSearch.value.rows.map((row) => row.fingerprint)).toEqual(['fp-hidden']);
    expect(includedSearch.ok && includedSearch.value.rows.map((row) => row.fingerprint)).toEqual(['fp-visible', 'fp-hidden']);
    expect(locations.ok && locations.value.rows.map((row) => row.fingerprint)).toEqual(['fp-visible']);
    expect(facets.ok && facets.value.counts).toMatchObject({ total: 1, hidden: 1 });
    expect(facets.ok && facets.value.tags.map((tag) => tag.name)).toEqual(['visible-tag']);
  });

  it('stores variants independently and resolves explicit, folder-default, and newest selection', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const firstDescriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const secondDescriptor = configDescriptorSchema.parse({
      ...firstDescriptor,
      output_language: 'pl',
      promptVersion: 2,
    });
    const first: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(firstDescriptor),
      descriptor: firstDescriptor,
      finalName: 'alpha.mp4',
      description: 'alphaonly description',
      transcript: 'shared words',
      language: 'en',
      tags: ['alpha-tag'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    const second: CatalogVariant = {
      ...first,
      configId: configId(secondDescriptor),
      descriptor: secondDescriptor,
      finalName: 'beta.mp4',
      description: 'betaonly description',
      language: 'pl',
      tags: ['beta-tag'],
      createdAt: '2026-01-04T00:00:00.000Z',
      usage: { inputTokens: 10, outputTokens: 20, estimatedCostUsd: 0.01 },
    };

    expect((await store.upsertVariant(first)).ok).toBe(true);
    expect((await store.upsertVariant(second)).ok).toBe(true);
    const newest = await store.getAnalysis(file.fingerprint);
    expect(newest.ok && newest.value?.description).toBe(second.description);

    expect((await store.setSelectedVariant(file.fingerprint, first.configId)).ok).toBe(true);
    const explicit = await store.getAnalysis(file.fingerprint);
    expect(explicit.ok && explicit.value?.description).toBe(first.description);
    expect(explicit.ok && explicit.value?.tags).toEqual(['alpha-tag']);
    const oldSearch = await store.search({ match: 'betaonly*', rankingTerms: ['betaonly'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(oldSearch.ok && oldSearch.value.rows).toEqual([]);
    const selectedSearch = await store.search({ match: 'alphaonly*', rankingTerms: ['alphaonly'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(selectedSearch.ok && selectedSearch.value.rows[0]).toMatchObject({
      description: first.description,
      variantCount: 2,
    });

    expect((await store.setSelectedVariant(file.fingerprint, null)).ok).toBe(true);
    expect((await store.setFolderDefaultVariant(folder.folderId, first.configId)).ok).toBe(true);
    const folderSelected = await store.getAnalysis(file.fingerprint);
    expect(folderSelected.ok && folderSelected.value?.finalName).toBe(first.finalName);
    expect((await store.setSelectedVariant(file.fingerprint, 'cfg_000000000000')).ok).toBe(true);
    const danglingFallsToFolder = await store.getAnalysis(file.fingerprint);
    expect(danglingFallsToFolder.ok && danglingFallsToFolder.value?.description).toBe(first.description);
    expect((await store.setFolderDefaultVariant(folder.folderId, 'cfg_111111111111')).ok).toBe(true);
    const danglingFallsToNewest = await store.getAnalysis(file.fingerprint);
    expect(danglingFallsToNewest.ok && danglingFallsToNewest.value?.description).toBe(second.description);
    expect((await store.upsertVariant({ ...first, createdAt: second.createdAt })).ok).toBe(true);
    const tiedFallback = await store.getAnalysis(file.fingerprint);
    const tiedWinner = first.configId.localeCompare(second.configId) < 0 ? first : second;
    expect(tiedFallback.ok && tiedFallback.value?.description).toBe(tiedWinner.description);
    expect((await store.upsertVariant(first)).ok).toBe(true);
    expect((await store.setSelectedVariant(file.fingerprint, null)).ok).toBe(true);
    expect((await store.setFolderDefaultVariant(folder.folderId, first.configId)).ok).toBe(true);

    const variants = await store.listVariants(file.fingerprint);
    expect(variants.ok && variants.value.map((variant) => variant.configId)).toEqual([
      second.configId,
      first.configId,
    ]);
    const storedSecond = await store.getVariant(file.fingerprint, second.configId);
    expect(storedSecond.ok && storedSecond.value).toEqual(second);

    expect((await store.deleteVariant(file.fingerprint, first.configId)).ok).toBe(true);
    const survivor = await store.getAnalysis(file.fingerprint);
    expect(survivor.ok && survivor.value?.description).toBe(second.description);
    expect(survivor.ok && survivor.value?.tags).toEqual(['beta-tag']);
    const promotedSearch = await store.search({ match: 'betaonly*', rankingTerms: ['betaonly'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(promotedSearch.ok && promotedSearch.value.rows[0]).toMatchObject({
      description: second.description,
      variantCount: 1,
    });
    expect((await store.rebuildSearchIndex()).ok).toBe(true);
    const rebuiltSearch = await store.search({ match: 'betaonly*', rankingTerms: ['betaonly'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(rebuiltSearch.ok && rebuiltSearch.value.rows[0]?.description).toBe(second.description);
    expect(await store.deleteVariant(file.fingerprint, second.configId))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await store.clearAnalysisVariants(file.fingerprint)).ok).toBe(true);
    expect(await store.listVariants(file.fingerprint)).toEqual({ ok: true, value: [] });
    expect(await store.getAnalysis(file.fingerprint)).toEqual({ ok: true, value: null });
    expect(await store.getSelectedConfigId(file.fingerprint)).toEqual({ ok: true, value: null });
  });

  it('commits variant batches atomically and refreshes search after the final selection', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const descriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const variant: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(descriptor),
      descriptor,
      finalName: null,
      description: 'batchonly description',
      transcript: 'batch transcript',
      language: 'en',
      tags: ['batch-tag'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: 'en',
      resolvedTagLanguage: 'en',
    };

    const rolledBack = await store.withBatch(async () => {
      const upserted = await store.upsertVariant(variant);
      if (!upserted.ok) return upserted;
      return err(appError('internal', 'rollback'));
    });
    expect(rolledBack).toMatchObject({ ok: false, error: { message: 'rollback' } });
    expect(await store.listVariants(file.fingerprint)).toEqual({ ok: true, value: [] });

    const committed = await store.withBatch(async () => {
      const upserted = await store.upsertVariant(variant);
      if (!upserted.ok) return upserted;
      return store.setSelectedVariant(file.fingerprint, variant.configId);
    });
    expect(committed.ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const search = await reopened.search({
      match: 'batchonly*',
      rankingTerms: ['batchonly'],
      filters: NO_SEARCH_FILTERS,
      sort: 'relevance',
      limit: 10,
      offset: 0,
    });
    expect(search.ok && search.value.rows[0]).toMatchObject({
      fingerprint: file.fingerprint,
      description: variant.description,
      tags: variant.tags,
    });
  });

  it('rejects a second writer with catalog_locked and the owner PID', async () => {
    const home = await tempHome();
    await writeLock(home, {
      pid: 123456,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: 'host-a',
    });

    const second = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: (pid) => pid === 123456,
    });
    const blocked = await second.upsertFolder({ ...folder, folderId: '33333333-3333-4333-8333-333333333333' });

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe('catalog_locked');
      expect(blocked.error.message).toContain('PID 123456');
      expect(blocked.error.message).toContain('Catalog is in use by gui');
    }
  });

  it('takes over a stale catalog lock', async () => {
    const home = await tempHome();
    await writeLock(home, {
      pid: 987654,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: hostname(),
    });
    const store = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => false,
    });

    expect((await store.upsertFolder(folder)).ok).toBe(true);
    const status = await store.lockStatus();

    expect(status.ok && status.value.owner?.processName).toBe('cli');
    await store.dispose();
  });

  it('treats a corrupt (0-byte) lock file as stale and takes it over', async () => {
    const home = await tempHome();
    await mkdir(path.dirname(lockPath(home)), { recursive: true });
    await writeFile(lockPath(home), '', 'utf8');
    const store = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
    });

    expect((await store.upsertFolder(folder)).ok).toBe(true);
    const status = await store.lockStatus();

    expect(status.ok && status.value.owner?.processName).toBe('cli');
    await store.dispose();
  });

  it('does not crash the eager constructor on a corrupt lock file', async () => {
    const home = await tempHome();
    await mkdir(path.dirname(lockPath(home)), { recursive: true });
    await writeFile(lockPath(home), '{ not json', 'utf8');

    expect(() => createStore({
      homeDirectory: home,
      processName: 'gui',
      lockMode: 'eager',
      isProcessAlive: () => true,
    })).not.toThrow();
  });

  it('never auto-takes over a lock held by a foreign hostname', async () => {
    const home = await tempHome();
    await writeLock(home, {
      pid: 987654,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: `${hostname()}-other-machine`,
    });
    const store = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => false,
    });

    const blocked = await store.upsertFolder(folder);
    const status = await store.lockStatus();

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('catalog_locked');
    expect(status.ok && status.value.writable).toBe(false);
    expect(status.ok && status.value.blockedBy?.hostname).toBe(`${hostname()}-other-machine`);
  });

  it('reports a lazy store with no lock file as writable', async () => {
    const home = await tempHome();
    const store = createStore({
      homeDirectory: home,
      processName: 'cli',
    });

    const status = await store.lockStatus();

    expect(status.ok && status.value.writable).toBe(true);
    expect(status.ok && status.value.owner).toBeNull();
    expect(status.ok && status.value.blockedBy).toBeNull();
  });

  it('does not persist a fresh database on a read while a foreign process holds the lock', async () => {
    const home = await tempHome();
    await writeLock(home, {
      pid: 123456,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: hostname(),
    });
    const reader = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
    });

    expect((await reader.counts()).ok).toBe(true);

    const databasePath = path.join(home, '.ai-video-cataloger', 'catalog.db');
    await expect(readFile(databasePath)).rejects.toThrow();
  });

  it('does not double-hold when a competing writer wins the re-read after create', async () => {
    const home = await tempHome();
    const foreign = {
      pid: 999999,
      processName: 'gui' as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: hostname(),
    };
    let created = false;
    const store = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
      lockFs: {
        mkdirSync: () => undefined,
        openSync: () => {
          if (created) {
            const error: NodeJS.ErrnoException = new Error('exists');
            error.code = 'EEXIST';
            throw error;
          }
          created = true;
          return 1;
        },
        writeFileSync: () => undefined,
        fsyncSync: () => undefined,
        closeSync: () => undefined,
        readFileSync: () => `${JSON.stringify(foreign)}\n`,
        unlinkSync: () => undefined,
      },
    });

    const blocked = await store.upsertFolder(folder);

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('catalog_locked');
  });

  it('recomputes person exemplar counts and prunes empty persons when a file loses its faces', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFile({ ...file, fingerprint: 'fp-second', fileName: 'second.mp4' });
    await store.upsertPerson(personFor('person-shared', 2));
    await store.upsertPerson(personFor('person-solo', 1));
    await store.upsertFaceObservation(observationFor('obs-1', file.fingerprint, 'person-shared'));
    await store.upsertFaceObservation(observationFor('obs-2', 'fp-second', 'person-shared'));
    await store.upsertFaceObservation(observationFor('obs-3', file.fingerprint, 'person-solo'));

    const deleted = await store.deleteFaceObservationsForFile(file.fingerprint, 'face');
    expect(deleted.ok).toBe(true);

    const survivor = await store.getPerson('person-shared');
    const pruned = await store.getPerson('person-solo');
    expect(survivor.ok && survivor.value?.exemplarCount).toBe(1);
    expect(pruned.ok && pruned.value).toBeNull();
    await store.dispose();
  });

  it('allows reads while another process holds the catalog lock', async () => {
    const home = await tempHome();
    await writeLock(home, {
      pid: 123456,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: 'host-a',
    });
    const reader = createStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
    });

    const counts = await reader.counts();
    const lock = await readFile(lockPath(home), 'utf8');

    expect(counts.ok && counts.value).toEqual({ folders: 0, files: 0, analyses: 0 });
    expect(lock).toContain('"pid":123456');
    expect(lock).toContain('"processName":"gui"');
  });

  it('keeps the lock file while a lease is active and persists one-off mutations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home, processName: 'gui' });
    expect((await store.acquireLease()).ok).toBe(true);
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);
    expect(existsSync(lockPath(home))).toBe(true);

    expect((await store.upsertFile(file)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);
    expect(existsSync(lockPath(home))).toBe(true);

    expect((await store.releaseLease()).ok).toBe(true);
    expect(existsSync(lockPath(home))).toBe(false);

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 1, files: 1, analyses: 0 });
    await reopened.dispose();
  });

  it('releases the lock only after the final nested lease is released', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home, processName: 'gui' });
    expect((await store.acquireLease()).ok).toBe(true);
    expect((await store.acquireLease()).ok).toBe(true);
    expect((await store.upsertFolder(folder)).ok).toBe(true);

    expect((await store.releaseLease()).ok).toBe(true);
    expect(existsSync(lockPath(home))).toBe(true);

    expect((await store.releaseLease()).ok).toBe(true);
    expect(existsSync(lockPath(home))).toBe(false);
  });

  it('releases its lock on dispose', async () => {
    const home = await tempHome();
    const first = createStore({ homeDirectory: home, processName: 'gui' });
    expect((await first.upsertFolder(folder)).ok).toBe(true);
    await first.dispose();

    const second = createStore({ homeDirectory: home, processName: 'cli' });
    const written = await second.upsertFolder({ ...folder, folderId: '33333333-3333-4333-8333-333333333333' });

    expect(written.ok).toBe(true);
    await second.dispose();
  });

  it('overwrites a row on conflicting fingerprint upsert', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFile({ ...file, fileName: 'renamed.mp4', processedAt: '2026-05-01T00:00:00.000Z' });

    const stored = await store.getFile(file.fingerprint);
    expect(stored.ok && stored.value?.fileName).toBe('renamed.mp4');
    const counts = await store.counts();
    expect(counts.ok && counts.value.files).toBe(1);

    const search = await store.search({ match: 'renamed*', rankingTerms: ['renamed'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows.map((row) => row.fileName)).toEqual(['renamed.mp4']);
  });

  it('P1: a re-probe that finds no GPS no longer erases a stored coordinate', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({ ...file, gpsLat: 10, gpsLon: 20, gpsSource: 'camera' });
    await store.upsertFile({ ...file, gpsLat: null, gpsLon: null, gpsSource: null });

    const stored = await store.getFile(file.fingerprint);
    expect(stored.ok && stored.value?.gpsLat).toBe(10);
    expect(stored.ok && stored.value?.gpsLon).toBe(20);
    expect(stored.ok && stored.value?.gpsSource).toBe('camera');
  });

  it('P2: a timeline write never overwrites camera GPS, but camera always wins over timeline', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);

    await store.upsertFile({ ...file, gpsLat: 1, gpsLon: 1, gpsSource: 'camera' });
    await store.upsertFile({ ...file, gpsLat: 2, gpsLon: 2, gpsSource: 'timeline' });
    const afterTimelineAttempt = await store.getFile(file.fingerprint);
    expect(afterTimelineAttempt.ok && afterTimelineAttempt.value?.gpsLat).toBe(1);
    expect(afterTimelineAttempt.ok && afterTimelineAttempt.value?.gpsSource).toBe('camera');

    const reversedFingerprint = { ...file, fingerprint: 'fp-reversed' };
    await store.upsertFile({ ...reversedFingerprint, gpsLat: 3, gpsLon: 3, gpsSource: 'timeline' });
    await store.upsertFile({ ...reversedFingerprint, gpsLat: 4, gpsLon: 4, gpsSource: 'camera' });
    const afterCameraOverwrite = await store.getFile(reversedFingerprint.fingerprint);
    expect(afterCameraOverwrite.ok && afterCameraOverwrite.value?.gpsLat).toBe(4);
    expect(afterCameraOverwrite.ok && afterCameraOverwrite.value?.gpsSource).toBe('camera');
  });

  it('P5: a place name reaches the search index through the new place column', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({
      ...file,
      place: { name: 'Fjordvik', region: null, country: 'Norway', countryCode: 'NO', distanceM: 120, dataset: 'test-dataset' },
    });

    const search = await store.search({ match: 'fjordvik*', rankingTerms: ['fjordvik'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows.map((row) => row.fingerprint)).toEqual([file.fingerprint]);
  });

  it('carries stored dimensions onto a search row without disturbing the place columns', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({
      ...file,
      width: 1080,
      height: 1920,
      place: { name: 'Fjordvik', region: null, country: 'Norway', countryCode: 'NO', distanceM: 120, dataset: 'test-dataset' },
    });

    const search = await store.search({ match: 'fjordvik*', rankingTerms: ['fjordvik'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows[0]?.width).toBe(1080);
    expect(search.ok && search.value.rows[0]?.height).toBe(1920);
    expect(search.ok && search.value.rows[0]?.place).toEqual({
      name: 'Fjordvik',
      region: null,
      country: 'Norway',
      countryCode: 'NO',
      distanceM: 120,
      dataset: 'test-dataset',
    });
  });

  it.each([false, true])('recovers committed writes after a writer exits; abrupt exit: %s', async (abrupt) => {
    const home = await tempHome();
    const storeModule = new URL('./global-catalog.ts', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { SqliteGlobalCatalogStore } from ${JSON.stringify(storeModule)};
      const store = new SqliteGlobalCatalogStore({ homeDirectory: process.argv[1] });
      const folder = await store.upsertFolder(${JSON.stringify(folder)});
      if (!folder.ok) throw new Error(folder.error.message);
      const file = await store.upsertFile(${JSON.stringify(file)});
      if (!file.ok) throw new Error(file.error.message);
      if (!store.durabilityStatus().pendingWrites) throw new Error('Expected uncheckpointed WAL commits');
      if (${String(abrupt)}) process.kill(process.pid, 'SIGKILL');
    `, home], { encoding: 'utf8', timeout: scaledTimeout(5000) });
    expect(child.error).toBeUndefined();
    expect(child.stderr).toBe('');
    expect(child.signal).toBe(abrupt ? 'SIGKILL' : null);
    expect(child.status).toBe(abrupt ? null : 0);
    const databasePath = catalogPath(home);
    expect(existsSync(`${databasePath}-wal`)).toBe(abrupt);
    expect(existsSync(`${databasePath}-shm`)).toBe(abrupt);
    const reopened = createStore({ homeDirectory: home });
    expect(await reopened.counts()).toEqual(ok({ folders: 1, files: 1, analyses: 0 }));
    expect(await reopened.dispose()).toEqual(ok(undefined));
    expect(existsSync(`${databasePath}-wal`)).toBe(false);
    expect(existsSync(`${databasePath}-shm`)).toBe(false);
  });

  it('checkpoints a single-row write in place in a catalog of 5000 files', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect(await store.upsertFolder(folder)).toEqual(ok(undefined));
    const databasePath = store.databasePath();
    const seed = openHomeDatabase(databasePath);
    try {
      seed.run(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 5000)
        INSERT INTO files (fingerprint, folder_id, file_name, size, processed_at)
        SELECT 'seed-' || n, ?, 'clip-' || n || '.mp4', 1024, ? FROM numbers`, [folder.folderId, file.processedAt]);
      expect(seed.journalMode).toBe('wal');
    } finally {
      seed.close();
    }
    expect(await store.flush()).toEqual(ok(undefined));
    const before = statSync(databasePath).ino;
    expect(await store.upsertFile(file)).toEqual(ok(undefined));
    const walPath = `${databasePath}-wal`;
    expect(statSync(walPath).size).toBeGreaterThan(0);
    expect(await store.flush()).toEqual(ok(undefined));
    expect(statSync(databasePath).ino).toBe(before);
    expect(existsSync(walPath) ? statSync(walPath).size : 0).toBe(0);

    const reader = createStore({ homeDirectory: home, processName: 'cli' });
    expect(await reader.counts()).toEqual(ok({ folders: 1, files: 5001, analyses: 0 }));
    expect(await reader.getFile(file.fingerprint)).toEqual(ok({ ...file, hiddenAt: null }));
    expect(await reader.dispose()).toEqual(ok(undefined));
    expect(await store.dispose()).toEqual(ok(undefined));
    expect(existsSync(walPath)).toBe(false);
    expect(existsSync(`${databasePath}-shm`)).toBe(false);
  });

  it('refreshes a detached reader when a database appears and when its older schema gains WAL commits', async () => {
    const home = await tempHome();
    const foreignHostname = `${hostname()}-foreign`;
    await writeLock(home, { pid: 123456, processName: 'gui', startedAt: folder.firstSeenAt, hostname: foreignHostname });
    const reader = createStore({ homeDirectory: home, processName: 'cli' });
    const databasePath = reader.databasePath();
    expect(await reader.counts()).toEqual(ok({ folders: 0, files: 0, analyses: 0 }));
    expect(existsSync(databasePath)).toBe(false);
    await writeV1Catalog(home);
    const historicalWriter = openHomeDatabase(databasePath);
    try {
      expect(await reader.getFolder(folder.folderId)).toEqual(ok(null));
      const mainBefore = statSync(databasePath).mtimeMs;
      historicalWriter.run(
        'INSERT INTO folders (folder_id, current_path, display_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
        [folder.folderId, folder.currentPath, folder.displayName, folder.firstSeenAt, folder.lastSeenAt],
      );
      expect(statSync(databasePath).mtimeMs).toBe(mainBefore);
      expect(await reader.getFolder(folder.folderId)).toEqual(ok(folder));
      expect(historicalWriter.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[1]]);
      expect(await reader.upsertFolder(folder)).toMatchObject({ ok: false, error: { code: 'catalog_locked' } });
    } finally {
      historicalWriter.close();
    }
    await rm(lockPath(home));
    expect(await reader.upsertFolder({ ...folder, displayName: 'new name' })).toEqual(ok(undefined));
    const actual = openReadOnlyDatabase(databasePath);
    try {
      expect(actual.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[GLOBAL_CATALOG_SCHEMA_VERSION]]);
      expect(actual.exec('SELECT display_name FROM folders')[0]?.values).toEqual([['new name']]);
    } finally {
      actual.close();
    }
  });

  it('rolls back all schema steps after a late migration failure without replacing or changing the old file', async () => {
    const home = await tempHome();
    await writeV6Catalog(home);
    const store = createStore({ homeDirectory: home });
    const databasePath = store.databasePath();
    const before = await readFile(databasePath);
    const inode = statSync(databasePath).ino;
    const run = SqliteClient.prototype.run;
    const injected = vi.spyOn(SqliteClient.prototype, 'run').mockImplementation(function (this: SqliteClient, ...args) {
      if (args[0].startsWith('CREATE TABLE IF NOT EXISTS pending_face_crop_cleanup')) throw new Error('Injected late migration failure');
      return run.apply(this, args);
    });
    expect(await store.counts()).toMatchObject({ ok: false, error: { message: 'Injected late migration failure' } });
    expect(await readFile(databasePath)).toEqual(before);
    expect(statSync(databasePath).ino).toBe(inode);
    injected.mockRestore();
    expect(await store.counts()).toMatchObject({ ok: true });
  });

  it.each([false, true])('rolls back only a failing write, with a batch open: %s', async (inBatch) => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect(await store.upsertFolder(folder)).toEqual(ok(undefined));
    const run = SqliteClient.prototype.run;
    const failingFile = { ...file, fingerprint: 'fp-failed', fileName: 'rejected.mp4' };
    const injected = vi.spyOn(SqliteClient.prototype, 'run').mockImplementation(function (this: SqliteClient, ...args) {
      if (args[0].startsWith('INSERT INTO search_documents_fts')) throw new Error('Injected FTS refresh failure');
      return run.apply(this, args);
    });
    const writes = async () => {
      const surviving = { ...folder, displayName: 'surviving write' };
      expect(await store.upsertFolder(surviving)).toEqual(ok(undefined));
      expect(await store.upsertFile(failingFile)).toMatchObject({ ok: false, error: { message: 'Injected FTS refresh failure' } });
      expect(await store.getFile(failingFile.fingerprint)).toEqual(ok(null));
      expect(await store.getFolder(folder.folderId)).toEqual(ok(surviving));
      injected.mockRestore();
      return store.upsertFile(file);
    };
    expect(await (inBatch ? store.withBatch(writes) : writes())).toEqual(ok(undefined));
    const reader = createStore({ homeDirectory: home, processName: 'cli' });
    expect(await reader.getFile(failingFile.fingerprint)).toEqual(ok(null));
    expect(await reader.getFile(file.fingerprint)).toEqual(ok({ ...file, hiddenAt: null }));
    expect(await reader.getFolder(folder.folderId)).toEqual(ok({ ...folder, displayName: 'surviving write' }));
  });

  it('retries a busy checkpoint at the next cadence without marking durability degraded', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const onPersist = vi.fn();
    const store = createStore({ homeDirectory: await tempHome(), onPersist });
    expect(await store.upsertFolder(folder)).toEqual(ok(undefined));
    const reader = openReadOnlyDatabase(store.databasePath());
    const exec = SqliteClient.prototype.exec;
    const checkpoints = vi.spyOn(SqliteClient.prototype, 'exec').mockImplementation(function (this: SqliteClient, ...args) {
      if (args[0] === 'PRAGMA wal_checkpoint(TRUNCATE)') this.run('PRAGMA busy_timeout = 0');
      return exec.apply(this, args);
    });
    try {
      reader.run('BEGIN');
      reader.exec('SELECT * FROM folders');
      expect(await store.upsertFile(file)).toEqual(ok(undefined));
      expect(await store.flush()).toEqual(ok(undefined));
      expect(store.durabilityStatus()).toEqual({ degraded: false, pendingWrites: true, lastErrorCode: null });
      expect(onPersist).not.toHaveBeenCalled();
      reader.run('ROLLBACK');
      await vi.advanceTimersByTimeAsync(29_999);
      expect(onPersist).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onPersist).toHaveBeenCalledOnce();
      expect(store.durabilityStatus()).toEqual({ degraded: false, pendingWrites: false, lastErrorCode: null });
    } finally {
      checkpoints.mockRestore();
      reader.close();
    }
  });

  it('does not auto-flush from mutation count alone during rapid writes', async () => {
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => 1_000, onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    for (let index = 0; index < 25; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-${String(index)}`, fileName: `clip-${String(index)}.mp4` });
    }

    expect(persistCount).toBe(0);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value.files).toBe(25);
    expect((await store.flush()).ok).toBe(true);
  });

  it('auto-flushes after enough writes and elapsed time', async () => {
    const home = await tempHome();
    let nowMs = 1_000;
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => nowMs, onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    for (let index = 0; index < 24; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-${String(index)}`, fileName: `clip-${String(index)}.mp4` });
    }
    nowMs = 31_000;
    await store.upsertFile({ ...file, fingerprint: 'fp-24', fileName: 'clip-24.mp4' });

    expect(persistCount).toBe(1);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value.files).toBe(25);
  });

  it('keeps a write applied and reports the persist failure through durabilityStatus', async () => {
    const home = await tempHome();
    let nowMs = 1_000;
    const store = createStore({ homeDirectory: home, nowMs: () => nowMs });
    await store.upsertFolder(folder);
    for (let index = 0; index < 24; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-degraded-${String(index)}`, fileName: `degraded-${String(index)}.mp4` });
    }
    const checkpoint = failCheckpoints();
    nowMs = 31_000;

    expect(await store.upsertFile({ ...file, fingerprint: 'fp-degraded-24', fileName: 'degraded-24.mp4' }))
      .toEqual({ ok: true, value: undefined });
    expect(store.durabilityStatus()).toEqual({ degraded: true, pendingWrites: true, lastErrorCode: 'internal' });
    const counts = await store.counts();
    expect(counts.ok && counts.value.files).toBe(25);

    checkpoint.mockRestore();
    expect((await store.flush()).ok).toBe(true);
  });

  it('auto-flushes from wall-clock time without another mutation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => Date.now(), onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    for (let index = 0; index < 24; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-idle-${String(index)}`, fileName: `idle-${String(index)}.mp4` });
    }

    expect(persistCount).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(persistCount).toBe(1);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value.files).toBe(24);
  });

  it('keeps dirty global catalog writes after a timer flush persist failure and retries them', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => Date.now(), onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    for (let index = 0; index < 24; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-retry-${String(index)}`, fileName: `retry-${String(index)}.mp4` });
    }
    const checkpoint = failCheckpoints();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(persistCount).toBe(0);
    expect(store.durabilityStatus()).toEqual({
      degraded: true,
      pendingWrites: true,
      lastErrorCode: 'internal',
    });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('internal'), expect.any(String));

    checkpoint.mockRestore();
    expect(await store.flush()).toEqual({ ok: true, value: undefined });

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value.files).toBe(24);
    expect(store.durabilityStatus()).toEqual({
      degraded: false,
      pendingWrites: false,
      lastErrorCode: null,
    });
  });

  it('serves every keyset anchor the exact tail of the ordered result', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    const rows = [
      { fingerprint: 'fp-k1', fileName: 'dup.mp4', capturedAt: '2026-01-01T00:00:00.000Z', finalName: 'shared.mp4' },
      { fingerprint: 'fp-k2', fileName: 'dup.mp4', capturedAt: '2026-01-01T00:00:00.000Z', finalName: 'shared.mp4' },
      { fingerprint: 'fp-k3', fileName: 'alpha.mp4', capturedAt: '2026-01-01T00:00:00.000Z', finalName: null },
      { fingerprint: 'fp-k4', fileName: 'beta.mp4', capturedAt: null, finalName: 'shared.mp4' },
      { fingerprint: 'fp-k5', fileName: 'gamma.mp4', capturedAt: null, finalName: null },
      { fingerprint: 'fp-k6', fileName: 'delta.mp4', capturedAt: '2026-02-01T00:00:00.000Z', finalName: 'zulu.mp4' },
    ];
    for (const row of rows) {
      await store.upsertFile({ ...file, fingerprint: row.fingerprint, fileName: row.fileName, capturedAt: row.capturedAt });
      await store.upsertAnalysis({
        fingerprint: row.fingerprint,
        finalName: row.finalName,
        description: 'drone survey',
        transcript: null,
        language: 'en',
        tags: [],
      });
    }

    for (const sort of ['captured_desc', 'captured_asc', 'name_asc'] as const) {
      const ordered = await store.search({ match: null, rankingTerms: [], filters: NO_SEARCH_FILTERS, sort, limit: 50, offset: 0 });
      expect(ordered.ok).toBe(true);
      if (!ordered.ok) return;
      expect(ordered.value.rows).toHaveLength(rows.length);
      for (const [index, row] of ordered.value.rows.entries()) {
        const page = await store.search({
          match: null,
          rankingTerms: [],
          filters: NO_SEARCH_FILTERS,
          sort,
          limit: 50,
          offset: 0,
          after: {
            capturedAt: row.capturedAt,
            fileName: row.fileName,
            displayName: row.finalName !== null && row.finalName.length > 0 ? row.finalName : row.fileName,
            fingerprint: row.fingerprint,
          },
        });
        expect(page.ok).toBe(true);
        if (!page.ok) return;
        expect(page.value.rows.map((tail) => tail.fingerprint))
          .toEqual(ordered.value.rows.slice(index + 1).map((tail) => tail.fingerprint));
      }
    }

    const relevance = await store.search({ match: 'drone*', rankingTerms: ['drone'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 50, offset: 0 });
    expect(relevance.ok).toBe(true);
    if (!relevance.ok) return;
    const relevancePage = await store.search({ match: 'drone*', rankingTerms: ['drone'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 2, offset: 2 });
    expect(relevancePage.ok && relevancePage.value.rows.map((row) => row.fingerprint))
      .toEqual(relevance.value.rows.slice(2, 4).map((row) => row.fingerprint));
    expect(relevancePage.ok && relevancePage.value.total).toBe(rows.length);
  });

  it('keeps holding the catalog lock while a failed checkpoint leaves pending WAL writes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const home = await tempHome();
    const store = createStore({ homeDirectory: home, processName: 'cli', nowMs: () => Date.now() });
    const lockPath = path.join(home, '.ai-video-cataloger', 'catalog.lock');
    await store.upsertFolder(folder);
    for (let index = 0; index < 24; index += 1) {
      await store.upsertFile({ ...file, fingerprint: `fp-lock-${String(index)}`, fileName: `lock-${String(index)}.mp4` });
    }
    const checkpoint = failCheckpoints();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(store.durabilityStatus().pendingWrites).toBe(true);
    expect(existsSync(lockPath)).toBe(true);

    checkpoint.mockRestore();
    expect(await store.flush()).toEqual({ ok: true, value: undefined });

    expect(existsSync(lockPath)).toBe(false);
  });

  it('unrefs the auto-flush timer so pending dirty state does not keep the process alive', async () => {
    const probeTimer = setTimeout(() => undefined, 1);
    const unrefSpy = vi.spyOn(Object.getPrototypeOf(probeTimer), 'unref');
    clearTimeout(probeTimer);
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });

    await store.upsertFolder(folder);

    expect(unrefSpy).toHaveBeenCalled();
    expect((await store.dispose()).ok).toBe(true);
  });

  it('explicit flush persists writes below the auto-flush threshold', async () => {
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => 1_000, onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    expect((await store.flush()).ok).toBe(true);
    expect(persistCount).toBe(1);

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 1, files: 1, analyses: 0 });
  });

  it('mergePeople keeps the source display name when the target is unnamed', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    for (const [personId, displayName] of [['named', 'Ada'], ['unnamed', null]] as const) {
      await store.upsertPerson({
        personId,
        displayName,
        kind: 'face',
        createdAt: '2026-01-04T00:00:00.000Z',
        centroid: Array.from({ length: 128 }, () => 0.1),
        exemplarCount: 1,
      });
    }
    await store.upsertFaceObservation({
      obsId: 'obs-named',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.1),
      quality: 0.9,
      personId: 'named',
      cropPath: null,
    });

    const merged = await store.mergePeople({ fromPersonId: 'named', toPersonId: 'unnamed' });

    expect(merged.ok && merged.value.movedObservations).toBe(1);
    const people = await store.listPeople('face');
    expect(people.ok && people.value.map((person) => [person.personId, person.displayName]))
      .toEqual([['unnamed', 'Ada']]);
  });

  it('forgetPerson deletes the person and its face observations including embeddings', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertPerson({
      personId: 'person-1',
      displayName: 'Ada',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.1),
      exemplarCount: 1,
    });
    await store.upsertFaceObservation({
      obsId: 'obs-1',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-1',
      cropPath: null,
    });

    const forgotten = await store.forgetPerson('person-1');
    expect(forgotten.ok && forgotten.value.deleted).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const people = await reopened.listPeople('face');
    expect(people.ok && people.value.length).toBe(0);
    const observations = await reopened.listFaceObservations({ kind: 'face' });
    expect(observations.ok && observations.value.length).toBe(0);
    const status = await reopened.faceStatus('face');
    expect(status.ok && status.value.observations).toBe(0);
  });

  it('stores a photo observation with a null frame timestamp and pools it with a video observation under one person', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertPerson({
      personId: 'person-1',
      displayName: 'Person 1',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.2),
      exemplarCount: 2,
    });
    await store.upsertFaceObservation({
      obsId: `${file.fingerprint}:face:2:1`,
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 4.5,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-1',
      cropPath: null,
    });
    await store.upsertFaceObservation({
      obsId: 'ph_0123456789abcdef:face:1:1',
      fingerprint: 'ph_0123456789abcdef',
      kind: 'face',
      media: 'photo',
      frameTsS: null,
      bbox: { x: 1, y: 2, width: 3, height: 4, sourceWidth: 1280, sourceHeight: 720 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.8,
      personId: 'person-1',
      cropPath: '/home/faces/obs/ph_0123456789abcdef/1-1.jpg',
    });
    expect((await store.flush()).ok).toBe(true);

    const raw: SqliteClient = openReadOnlyDatabase(store.databasePath());
    const stored = raw.exec('SELECT obs_id, frame_ts_s, media FROM face_observations ORDER BY obs_id')[0]?.values ?? [];
    raw.close();
    expect(stored).toEqual([
      ['fp-abc:face:2:1', 4.5, 'video'],
      ['ph_0123456789abcdef:face:1:1', null, 'photo'],
    ]);

    const reopened = createStore({ homeDirectory: home });
    const pooled = await reopened.listFaceObservations({ kind: 'face', personId: 'person-1' });
    expect(pooled.ok && pooled.value.map((observation) => ({
      obsId: observation.obsId,
      media: observation.media,
      frameTsS: observation.frameTsS,
      bbox: observation.bbox,
    }))).toEqual([
      { obsId: 'fp-abc:face:2:1', media: 'video', frameTsS: 4.5, bbox: { x: 0, y: 0, width: 1, height: 1 } },
      {
        obsId: 'ph_0123456789abcdef:face:1:1',
        media: 'photo',
        frameTsS: null,
        bbox: { x: 1, y: 2, width: 3, height: 4, sourceWidth: 1280, sourceHeight: 720 },
      },
    ]);
    const status = await reopened.faceStatus('face');
    expect(status.ok && status.value).toMatchObject({
      filesIndexed: 2,
      videosIndexed: 1,
      photosWithFaces: 1,
      staleVersionFiles: 0,
    });
  });

  it('projects face observations without their embedding blobs', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertPerson({
      personId: 'person-1',
      displayName: 'Person 1',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.2),
      exemplarCount: 1,
    });
    await store.upsertFaceObservation({
      obsId: `${file.fingerprint}:face:2:1`,
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 4.5,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-1',
      cropPath: '/home/faces/obs/fp-abc/2-1.jpg',
    });
    await store.upsertFaceObservation({
      obsId: 'ph_0123456789abcdef:face:1:1',
      fingerprint: 'ph_0123456789abcdef',
      kind: 'face',
      media: 'photo',
      frameTsS: null,
      bbox: { x: 1, y: 2, width: 3, height: 4 },
      embedding: Array.from({ length: 128 }, () => 0.3),
      quality: 0.4,
      personId: null,
      cropPath: null,
    });
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const summaries = await reopened.listFaceObservationSummaries('face');

    expect(summaries.ok && summaries.value).toEqual([
      {
        obsId: 'fp-abc:face:2:1',
        fingerprint: 'fp-abc',
        personId: 'person-1',
        quality: 0.9,
        cropPath: '/home/faces/obs/fp-abc/2-1.jpg',
        media: 'video',
      },
      {
        obsId: 'ph_0123456789abcdef:face:1:1',
        fingerprint: 'ph_0123456789abcdef',
        personId: null,
        quality: 0.4,
        cropPath: null,
        media: 'photo',
      },
    ]);
  });

  it('replaceFaceClustering rebuilds people and reassigns observations in one write', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertPerson({
      personId: 'person-old',
      displayName: 'Old',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.1),
      exemplarCount: 1,
    });
    await store.upsertFaceObservation({
      obsId: 'obs-1',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-old',
      cropPath: '/home/.ai-video-cataloger/faces/person-old/exemplar-001.jpg',
    });
    await store.completeFaceIndex(file.fingerprint, 2, 'face');

    const replaced = await store.replaceFaceClustering({
kind: 'face',
      people: [{
        personId: 'person-new',
        displayName: null,
        kind: 'face',
        createdAt: '2026-02-01T00:00:00.000Z',
        centroid: Array.from({ length: 128 }, () => 0.2),
        exemplarCount: 1,
      }],
      assignments: [{ obsId: 'obs-1', personId: 'person-new' }],
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) throw new Error('expected ok');
    expect(replaced.value.personsDeleted).toBe(1);
    expect(replaced.value.personsCreated).toBe(1);
    expect(replaced.value.observationsReassigned).toBe(1);
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const people = await reopened.listPeople('face');
    expect(people.ok && people.value.map((person) => person.personId)).toEqual(['person-new']);
    const observations = await reopened.listFaceObservations({ kind: 'face' });
    expect(observations.ok && observations.value[0]?.personId).toBe('person-new');
    expect(observations.ok && observations.value[0]?.cropPath).toBe('/home/.ai-video-cataloger/faces/person-old/exemplar-001.jpg');
    const status = await reopened.faceStatus('face');
    expect(status.ok && status.value.staleVersionFiles).toBe(0);
  });

  it('forgetEntry returns the crop paths of the removed face observations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFaceObservation({
      obsId: 'obs-1',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-1',
      cropPath: '/home/faces/person-1/exemplar-001.jpg',
    });

    const forgotten = await store.forgetEntry(file.fingerprint);
    expect(forgotten.ok && forgotten.value.cropPaths).toEqual(['/home/faces/person-1/exemplar-001.jpg']);
  });

  it('relocateFile moves a row to another folder and keeps the search document in sync', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const folderB: CatalogFolder = {
      ...folder,
      folderId: '33333333-3333-4333-8333-333333333333',
      currentPath: '/media/drive-b',
      displayName: 'drive-b',
    };
    await store.upsertFolder(folder);
    await store.upsertFolder(folderB);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: [],
    });

    const relocated = await store.relocateFile(file.fingerprint, folderB.folderId, 'renamed.mp4');
    expect(relocated.ok).toBe(true);

    const moved = await store.getFile(file.fingerprint);
    expect(moved.ok && moved.value?.folderId).toBe(folderB.folderId);
    expect(moved.ok && moved.value?.fileName).toBe('renamed.mp4');

    const results = await store.search({ match: 'renamed*', rankingTerms: ['renamed'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(results.ok && results.value.rows[0]?.fingerprint).toBe(file.fingerprint);
    expect(results.ok && results.value.rows[0]?.folder.currentPath).toBe('/media/drive-b');
  });

  it('forgetEntry recomputes affected person centroids and removes people with no remaining observations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const other: CatalogFile = { ...file, fingerprint: 'fp-two', fileName: 'two.mp4' };
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFile(other);
    await store.upsertPerson({
      personId: 'person-shared',
      displayName: 'Ada',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.1),
      exemplarCount: 2,
    });
    await store.upsertPerson({
      personId: 'person-only',
      displayName: 'Bo',
      kind: 'face',
      createdAt: '2026-01-04T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.1),
      exemplarCount: 1,
    });
    await store.upsertFaceObservation({
      obsId: 'obs-shared-a',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-shared',
      cropPath: null,
    });
    await store.upsertFaceObservation({
      obsId: 'obs-shared-b',
      fingerprint: other.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.5),
      quality: 0.9,
      personId: 'person-shared',
      cropPath: null,
    });
    await store.upsertFaceObservation({
      obsId: 'obs-only',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 2,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.3),
      quality: 0.9,
      personId: 'person-only',
      cropPath: null,
    });

    const forgotten = await store.forgetEntry(file.fingerprint);
    expect(forgotten.ok && forgotten.value.deleted).toBe(true);

    const shared = await store.getPerson('person-shared');
    expect(shared.ok && shared.value?.exemplarCount).toBe(1);
    expect(shared.ok && shared.value?.centroid[0]).toBeCloseTo(1 / Math.sqrt(128), 6);
    const removed = await store.getPerson('person-only');
    expect(removed.ok && removed.value).toBe(null);
  });

  it('deleteFaceObservationsForFile returns the crop paths of the removed observations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFaceObservation({
      obsId: 'obs-1',
      fingerprint: file.fingerprint,
      kind: 'face',
      media: 'video',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      embedding: Array.from({ length: 128 }, () => 0.2),
      quality: 0.9,
      personId: 'person-1',
      cropPath: '/home/faces/person-1/exemplar-001.jpg',
    });

    const removed = await store.deleteFaceObservationsForFile(file.fingerprint, 'face');
    expect(removed.ok && removed.value.cropPaths).toEqual(['/home/faces/person-1/exemplar-001.jpg']);
    const observations = await store.listFaceObservations({ kind: 'face', fingerprint: file.fingerprint });
    expect(observations.ok && observations.value.length).toBe(0);
  });

  it('reconcileFolder marks absent files, clears returning files, and skips duplicates elsewhere', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const other: CatalogFile = { ...file, fingerprint: 'fp-two', fileName: 'two.mp4' };
    await store.upsertFile(other);

    const present = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [file.fingerprint, other.fingerprint],
      now: 1000,
    });
    expect(present.ok && present.value).toEqual({ marked: 0, cleared: 0 });

    const marked = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [file.fingerprint],
      now: 2000,
    });
    expect(marked.ok && marked.value.marked).toBe(1);
    const missingRow = await store.getFile(other.fingerprint);
    expect(missingRow.ok && missingRow.value?.missingAt).toBe(2000);

    const cleared = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [file.fingerprint, other.fingerprint],
      now: 3000,
    });
    expect(cleared.ok && cleared.value.cleared).toBe(1);
    const healed = await store.getFile(other.fingerprint);
    expect(healed.ok && healed.value?.missingAt).toBe(null);

    const elsewhere = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [file.fingerprint],
      fingerprintsPresentElsewhere: [other.fingerprint],
      now: 4000,
    });
    expect(elsewhere.ok && elsewhere.value.marked).toBe(0);
    const stillPresent = await store.getFile(other.fingerprint);
    expect(stillPresent.ok && stillPresent.value?.missingAt).toBe(null);
  });

  it('reconcileFolder never marks files missing when markMissing is false', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);

    const guarded = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [],
      markMissing: false,
      now: 1000,
    });
    expect(guarded.ok && guarded.value).toEqual({ marked: 0, cleared: 0 });
    const stillPresent = await store.getFile(file.fingerprint);
    expect(stillPresent.ok && stillPresent.value?.missingAt).toBe(null);

    const marked = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [],
      now: 2000,
    });
    expect(marked.ok && marked.value.marked).toBe(1);
  });

  it('keeps buffered acknowledged mutations after a controlled operation error', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.upsertFile(file)).ok).toBe(true);

    const failed = await store.setPersonName('missing-person', 'Nobody');
    expect(failed.ok).toBe(false);

    expect((await store.flush()).ok).toBe(true);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 1, files: 1, analyses: 0 });
  });

  it('search exposes the missing flag from reconciliation', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    });

    const before = await store.search({ match: 'clip*', rankingTerms: ['clip'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(before.ok && before.value.rows[0]?.missing).toBe(false);

    await store.reconcileFolder({ folderId: folder.folderId, presentFingerprints: [], now: 5000 });
    const after = await store.search({ match: 'clip*', rankingTerms: ['clip'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(after.ok && after.value.rows[0]?.missing).toBe(true);
  });

  it('listLocations returns only the file that carries GPS, keyed to its folder', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const secondFolder: CatalogFolder = {
      ...folder,
      folderId: '33333333-3333-4333-8333-333333333333',
      currentPath: '/media/drive-b',
      displayName: 'drive-b',
    };
    await store.upsertFolder(folder);
    await store.upsertFolder(secondFolder);
    await store.upsertFile({ ...file, gpsLat: 50.0614, gpsLon: 19.9366 });
    await store.upsertFile({ ...file, fingerprint: 'fp-no-gps', folderId: secondFolder.folderId, fileName: 'other.mp4' });
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    });

    const result = await store.listLocations();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.totalFiles).toBe(2);
    expect(result.value.rows).toEqual([{
      fingerprint: file.fingerprint,
      fileName: file.fileName,
      finalName: 'a-clip.mp4',
      lat: 50.0614,
      lon: 19.9366,
      missing: false,
      folder,
      source: 'camera',
      accuracyM: null,
      intervalKind: null,
      place: null,
    }]);
  });

  it('listLocations carries provenance and place through to the row', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({
      ...file,
      gpsLat: 10.5,
      gpsLon: 20.5,
      gpsSource: 'timeline',
      gpsAccuracyM: 150,
      gpsIntervalKind: 'visit',
      gpsResolvedAt: '2026-08-01T00:00:00.000Z',
      place: { name: 'Fjordvik', region: 'Nordland', country: 'Norway', countryCode: 'NO', distanceM: 12, dataset: 'test-dataset' },
    });

    const result = await store.listLocations();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows[0]?.source).toBe('timeline');
    expect(result.value.rows[0]?.accuracyM).toBe(150);
    expect(result.value.rows[0]?.intervalKind).toBe('visit');
    expect(result.value.rows[0]?.place).toEqual({
      name: 'Fjordvik', region: 'Nordland', country: 'Norway', countryCode: 'NO', distanceM: 12, dataset: 'test-dataset',
    });
  });

  it('listLocations resolves the selected variant instead of duplicating a row per variant', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({ ...file, gpsLat: 50.0614, gpsLon: 19.9366 });
    const firstDescriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const secondDescriptor = configDescriptorSchema.parse({
      ...firstDescriptor,
      output_language: 'pl',
      promptVersion: 2,
    });
    const first: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(firstDescriptor),
      descriptor: firstDescriptor,
      finalName: 'alpha.mp4',
      description: 'alpha description',
      transcript: 'shared words',
      language: 'en',
      tags: ['alpha-tag'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    const second: CatalogVariant = {
      ...first,
      configId: configId(secondDescriptor),
      descriptor: secondDescriptor,
      finalName: 'beta.mp4',
      description: 'beta description',
      language: 'pl',
      tags: ['beta-tag'],
      createdAt: '2026-01-04T00:00:00.000Z',
      usage: null,
    };
    expect((await store.upsertVariant(first)).ok).toBe(true);
    expect((await store.upsertVariant(second)).ok).toBe(true);
    expect((await store.setSelectedVariant(file.fingerprint, first.configId)).ok).toBe(true);

    const result = await store.listLocations();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.totalFiles).toBe(1);
    expect(result.value.rows).toHaveLength(1);
    expect(result.value.rows[0]?.finalName).toBe('alpha.mp4');
  });

  it('listGeoBackfillCandidates returns non-missing files scoped to a root and excludes nothing by kind', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({ ...file, capturedAt: '2026-01-01T10:00:00.000Z' });
    await store.upsertFile({ ...file, fingerprint: 'fp-missing', missingAt: 1_700_000_000 });

    const scoped = await store.listGeoBackfillCandidates({ root: folder.currentPath });
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    expect(scoped.value.map((row) => row.fingerprint)).toEqual([file.fingerprint]);
    expect(scoped.value[0]?.capturedAt).toBe('2026-01-01T10:00:00.000Z');

    const unscoped = await store.listGeoBackfillCandidates({ root: null });
    expect(unscoped.ok && unscoped.value.length).toBe(1);

    const otherRoot = await store.listGeoBackfillCandidates({ root: '/media/nowhere' });
    expect(otherRoot.ok && otherRoot.value.length).toBe(0);
  });

  it('applyGeoBackfill respects precedence, is idempotent, and refreshes the search document with the place', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({ ...file, gpsLat: 1, gpsLon: 1, gpsSource: 'camera' });

    const cameraAttempt = await store.applyGeoBackfill({
      fingerprint: file.fingerprint,
      location: { lat: 2, lon: 2, source: 'timeline', accuracyM: 150, intervalKind: 'visit', resolvedAt: '2026-01-01T00:00:00.000Z' },
    });
    expect(cameraAttempt.ok && cameraAttempt.value).toBe('skipped_precedence');
    const untouched = await store.getFile(file.fingerprint);
    expect(untouched.ok && untouched.value?.gpsLat).toBe(1);

    await store.upsertFile({ ...file, fingerprint: 'fp-empty', gpsLat: null, gpsLon: null });
    const location = { lat: 60.1, lon: 24.9, source: 'timeline' as const, accuracyM: 150, intervalKind: 'visit' as const, resolvedAt: '2026-01-01T00:00:00.000Z' };
    const first = await store.applyGeoBackfill({
      fingerprint: 'fp-empty',
      location,
      place: { name: 'Fjordvik', region: null, country: 'Norway', countryCode: 'NO', distanceM: 30, dataset: 'test-dataset' },
    });
    expect(first.ok && first.value).toBe('written');

    const second = await store.applyGeoBackfill({ fingerprint: 'fp-empty', location, place: { name: 'Fjordvik', region: null, country: 'Norway', countryCode: 'NO', distanceM: 30, dataset: 'test-dataset' } });
    expect(second.ok && second.value).toBe('unchanged');

    const found = await store.search({ match: 'fjordvik*', rankingTerms: ['fjordvik'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(found.ok && found.value.rows[0]?.fingerprint).toBe('fp-empty');
  });

  it('listLocations skips a row whose stored latitude is out of range', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({ ...file, gpsLat: 50, gpsLon: 19 });
    await store.flush();

    const dbPath = path.join(home, '.ai-video-cataloger', 'catalog.db');

    const rawClient = openHomeDatabase(dbPath);
    rawClient.run('UPDATE files SET gps_lat = 91 WHERE fingerprint = $fingerprint', { $fingerprint: file.fingerprint });
    rawClient.close();

    const reopened = createStore({ homeDirectory: home });
    const result = await reopened.listLocations();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toEqual([]);
  });

  it('forgetEntry deletes the file, analysis, and search rows including FTS', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    });

    const forgotten = await store.forgetEntry(file.fingerprint);
    expect(forgotten.ok && forgotten.value).toEqual({
      fingerprint: file.fingerprint,
      deleted: true,
      folderId: folder.folderId,
      cropPaths: [],
    });
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 1, files: 0, analyses: 0 });
    const search = await reopened.search({ match: 'clip*', rankingTerms: ['clip'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows.length).toBe(0);

    const raw = openReadOnlyDatabase(reopened.databasePath());
    const docRows = raw.exec('SELECT COUNT(*) FROM search_documents');
    const ftsRows = raw.exec('SELECT COUNT(*) FROM search_documents_fts');
    raw.close();
    expect(docRows[0]?.values[0]?.[0]).toBe(0);
    expect(ftsRows[0]?.values[0]?.[0]).toBe(0);

    const forgetMissing = await reopened.forgetEntry('nope');
    expect(forgetMissing.ok && forgetMissing.value).toEqual({ fingerprint: 'nope', deleted: false, folderId: null, cropPaths: [] });
  });

  it('migrates an existing v6 database to the current version and persists a reconciled missing_at value', async () => {
    const home = await tempHome();
    await writeV6Catalog(home);

    const store = createStore({ homeDirectory: home });
    const reconciled = await store.reconcileFolder({
      folderId: folder.folderId,
      presentFingerprints: [],
      now: 7000,
    });
    expect(reconciled.ok && reconciled.value.marked).toBe(1);
    expect((await store.flush()).ok).toBe(true);

    const reopened = openReadOnlyDatabase(store.databasePath());
    const versionResult = reopened.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    const columnResult = reopened.exec('PRAGMA table_info(files)');
    const driveRunColumnResult = reopened.exec('PRAGMA table_info(drive_runs)');
    const missingResult = reopened.exec('SELECT missing_at FROM files WHERE fingerprint = ?', [file.fingerprint]);
    reopened.close();

    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    const columnNames = columnResult[0]?.values.map((row) => row[1]) ?? [];
    expect(columnNames).toContain('missing_at');
    expect(driveRunColumnResult[0]?.values.map((row) => row[1]) ?? []).toContain('batch_json');
    expect(missingResult[0]?.values[0]?.[0]).toBe(7000);
  });

  it('migrates the captured v8 fixture to v10 without changing analysis or tags, and rebuilds search with the new place column', async () => {
    const home = await tempHome();
    const before = await writeV8CatalogFixture(home);
    const store = createStore({ homeDirectory: home });

    const analysis = await store.getAnalysis('fixture-v8-analysis');
    const variant = await store.getVariant('fixture-v8-analysis', 'legacy');
    const search = await store.search({ match: 'skyline*', rankingTerms: ['skyline'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });

    expect(analysis.ok && analysis.value).toEqual({
      fingerprint: 'fixture-v8-analysis',
      finalName: '2026-01-02-night-sky.mp4',
      description: 'A blue-hour skyline — preserved byte for byte.',
      transcript: 'First line.\\nSecond line with “quotes”.',
      language: 'en',
      tags: ['night-sky', 'warsaw'],
    });
    expect(variant.ok && variant.value).toMatchObject({
      configId: 'legacy',
      descriptor: null,
      analyzer: 'harness:claude-code',
      model: 'claude-sonnet-4',
      createdAt: '2026-01-02T03:04:05.678Z',
      usage: null,
    });
    expect(search.ok && search.value.rows.map((row) => row.fingerprint)).toEqual(['fixture-v8-analysis']);

    const migrated = openReadOnlyDatabase(store.databasePath());
    const after = catalogContentsSnapshot(migrated);
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    const analysisColumns = migrated.exec('PRAGMA table_info(analyses)')[0]?.values ?? [];
    const fileSelections = migrated.exec(
      'SELECT fingerprint, selected_config_id FROM files ORDER BY fingerprint',
    )[0]?.values;
    const folderDefaults = migrated.exec('SELECT default_config_id FROM folders')[0]?.values;
    const legacyConfig = migrated.exec(
      'SELECT config_id, descriptor_json, label FROM analysis_configs',
    )[0]?.values;
    const migratedVariant = migrated.exec(
      `SELECT config_id, config_json, analyzer, model, created_at, usage_json
        FROM analyses WHERE fingerprint = 'fixture-v8-analysis'`,
    )[0]?.values;
    const migratedTags = migrated.exec(
      'SELECT fingerprint, config_id, tag_id FROM file_tags ORDER BY tag_id',
    )[0]?.values;
    migrated.close();

    expect(after.analysis).toEqual(before.analysis);
    expect(after.tags).toEqual(before.tags);
    expect(JSON.parse(after.searchHits)).toEqual([[
      'fixture-v8-analysis',
      'source clip.mp4',
      '2026-01-02-night-sky.mp4',
      'A blue-hour skyline — preserved byte for byte.',
      'First line.\\nSecond line with “quotes”.',
      'night-sky\nwarsaw',
    ]]);
    expect(JSON.parse(after.searchColumns).map((column: unknown[]) => column[1])).toEqual([
      'docid', 'fingerprint', 'file_name', 'final_name', 'description', 'transcript', 'tags_text', 'place',
    ]);
    expect(after.searchFtsSql).toContain('place');
    expect(version).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    expect(analysisColumns.filter((column) => column[5] !== 0).map((column) => [column[1], column[5]])).toEqual([
      ['fingerprint', 1],
      ['config_id', 2],
    ]);
    expect(fileSelections).toEqual([
      ['fixture-v8-analysis', 'legacy'],
      ['fixture-v8-unprocessed', null],
    ]);
    expect(folderDefaults).toEqual([[null]]);
    expect(legacyConfig).toEqual([['legacy', null, 'settings partly unknown']]);
    expect(migratedVariant).toEqual([[
      'legacy',
      null,
      'harness:claude-code',
      'claude-sonnet-4',
      '2026-01-02T03:04:05.678Z',
      null,
    ]]);
    expect(migratedTags).toEqual([
      ['fixture-v8-analysis', 'legacy', 1],
      ['fixture-v8-analysis', 'legacy', 2],
    ]);
  });

  it('migrates a v10 catalog to the current version losslessly, adding media=video to face_observations and width/height to files', async () => {
    const home = await tempHome();
    await writeV10Catalog(home);
    const tableNames = ['folders', 'files', 'analyses', 'tags', 'file_tags', 'tag_aliases', 'drive_runs', 'people', 'face_index_state'];

    const before = openReadOnlyDatabase(path.join(home, '.ai-video-cataloger', 'catalog.db'));
    const beforeSnapshot = snapshotAllTables(before, tableNames);
    const beforeObservations = before.exec('SELECT obs_id, fingerprint, kind, frame_ts_s, bbox_json, quality, person_id, crop_path FROM face_observations')[0]?.values ?? [];
    before.close();

    const store = createStore({ homeDirectory: home });
    expect((await store.counts()).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const after = openReadOnlyDatabase(store.databasePath());
    const versionResult = after.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    const afterSnapshot = snapshotAllTables(after, tableNames);
    const afterObservations = after.exec('SELECT obs_id, fingerprint, kind, frame_ts_s, bbox_json, quality, person_id, crop_path, media FROM face_observations')[0]?.values ?? [];
    after.close();

    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    expect(afterSnapshot).toEqual({
      ...beforeSnapshot,
      analyses: (beforeSnapshot.analyses ?? []).map((row) => [...row, null, null]),
      files: (beforeSnapshot.files ?? []).map((row) => [...row, null, null, null]),
    });
    expect(afterObservations).toEqual(beforeObservations.map((row) => [...row, 'video']));
  });

  it('migrates a v11 catalog to v12, adding the read-path indexes', async () => {
    const home = await tempHome();

    await writeV10Catalog(home);
    const client = openHomeDatabase(catalogPath(home));
    for (const statement of migrateGlobalCatalogSchemaSqlV11) client.run(statement);
    client.run('UPDATE schema_meta SET version = 11');
    client.close();

    const store = createStore({ homeDirectory: home });
    expect((await store.counts()).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const after = openReadOnlyDatabase(store.databasePath());
    const versionResult = after.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    const indexNames = (table: string): string[] =>
      (after.exec(`PRAGMA index_list('${table}')`)[0]?.values ?? []).map((row) => String(row[1]));
    expect(indexNames('files')).toEqual(expect.arrayContaining(['idx_files_captured_at', 'idx_files_folder_id', 'idx_files_place_name']));
    expect(indexNames('file_tags')).toEqual(expect.arrayContaining(['idx_file_tags_tag_id']));
    expect(indexNames('face_observations')).toEqual(expect.arrayContaining(['idx_face_observations_person', 'idx_face_observations_fingerprint']));
    expect(indexNames('analyses')).toEqual(expect.arrayContaining(['idx_analyses_fingerprint']));
    after.close();
  });

  it('migrates a v12 catalog to the current schema, adding nullable file and analysis columns', async () => {
    const home = await tempHome();

    await writeV10Catalog(home);
    const client = openHomeDatabase(catalogPath(home));
    for (const statement of migrateGlobalCatalogSchemaSqlV11) client.run(statement);
    for (const statement of migrateGlobalCatalogSchemaSqlV12) client.run(statement);
    client.run('UPDATE schema_meta SET version = 12');
    client.close();

    const store = createStore({ homeDirectory: home });
    expect((await store.counts()).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const after = openReadOnlyDatabase(store.databasePath());
    const versionResult = after.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    const columnNames = (after.exec('PRAGMA table_info(files)')[0]?.values ?? []).map((row) => row[1]);
    expect(columnNames).toEqual(expect.arrayContaining(['width', 'height']));
    after.close();
  });

  it('backs up and drops imported photo observations when migrating v15 to v16', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFaceObservation({
      obsId: 'fp-abc:face:1:1',
      fingerprint: file.fingerprint,
      kind: 'face',
      frameTsS: 1,
      bbox: { x: 1, y: 2, width: 80, height: 90 },
      embedding: Array.from({ length: 128 }, (_value, index) => index / 128),
      quality: 0.9,
      personId: null,
      cropPath: path.join(home, '.ai-video-cataloger', 'faces', 'obs', file.fingerprint, '1-1.jpg'),
      media: 'video',
    });
    await store.upsertFaceObservation({
      obsId: 'ph_0000000000000001:face:1:1',
      fingerprint: 'ph_0000000000000001',
      kind: 'face',
      frameTsS: null,
      bbox: { x: 3, y: 4, width: 50, height: 60 },
      embedding: Array.from({ length: 128 }, (_value, index) => (128 - index) / 128),
      quality: 0.8,
      personId: null,
      cropPath: null,
      media: 'photo',
    });
    await store.flush();
    await store.dispose();

    const videoCrop = path.join(home, '.ai-video-cataloger', 'faces', 'obs', file.fingerprint, '1-1.jpg');
    await mkdir(path.dirname(videoCrop), { recursive: true });
    await writeFile(videoCrop, 'video-crop');

    const seeded = openHomeDatabase(store.databasePath());
    const preservedTables = ['folders', 'files', 'analyses', 'analysis_configs', 'tags', 'file_tags', 'tag_aliases', 'drive_runs', 'people', 'face_index_state', 'search_documents'];
    const before = snapshotAllTables(seeded, preservedTables);
    const photoEmbedding = seeded.exec("SELECT embedding FROM face_observations WHERE media = 'photo'")[0]?.values[0]?.[0];
    seeded.run('UPDATE schema_meta SET version = 15');
    seeded.close();

    const reopened = createStore({ homeDirectory: home });
    expect((await reopened.faceStatus('face')).ok).toBe(true);
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const after = snapshotAllTables(migrated, preservedTables);
    const observations = migrated.exec('SELECT obs_id, media, crop_path FROM face_observations ORDER BY obs_id')[0]?.values ?? [];
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    migrated.close();
    const backupDirectory = path.join(home, '.ai-video-cataloger', 'backups');
    const backupNames = (await readdir(backupDirectory)).filter((name) => /^face-observations-photo-libra-.+\.ndjson$/.test(name));
    expect(backupNames).toHaveLength(1);
    const backupText = await readFile(path.join(backupDirectory, backupNames[0] ?? ''), 'utf8');
    const backupRows: unknown[] = backupText.trim().split('\n').map((line) => JSON.parse(line));
    expect(backupRows).toEqual([
      {
        obsId: 'ph_0000000000000001:face:1:1',
        fingerprint: 'ph_0000000000000001',
        kind: 'face',
        frameTsS: null,
        bboxJson: '{"x":3,"y":4,"width":50,"height":60}',
        quality: 0.8,
        personId: null,
        cropPath: null,
        media: 'photo',
        embeddingBase64: photoEmbedding instanceof Uint8Array ? Buffer.from(photoEmbedding).toString('base64') : null,
      },
    ]);
    const backedUpEmbedding = backupRows[0] !== null && typeof backupRows[0] === 'object' && 'embeddingBase64' in backupRows[0]
      ? Buffer.from(String(backupRows[0].embeddingBase64), 'base64')
      : null;
    expect(backedUpEmbedding).toEqual(photoEmbedding instanceof Uint8Array ? Buffer.from(photoEmbedding) : null);
    expect(version).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    expect(observations).toEqual([['fp-abc:face:1:1', 'video', videoCrop]]);
    expect(after).toEqual(before);
    expect(await readFile(videoCrop, 'utf8')).toBe('video-crop');
    await reopened.dispose();
    const secondOpen = createStore({ homeDirectory: home });
    expect((await secondOpen.faceStatus('face')).ok).toBe(true);
    await secondOpen.dispose();
    const backupNamesAfterSecondOpen = (await readdir(backupDirectory))
      .filter((name) => /^face-observations-photo-libra-.+\.ndjson$/.test(name));
    expect(backupNamesAfterSecondOpen).toEqual(backupNames);
  });

  it('adds nullable resolved-language columns without invalidating existing variants', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const descriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'auto',
      promptVersion: 1,
    });
    const variant: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(descriptor),
      descriptor,
      finalName: 'clip.mp4',
      description: 'description',
      transcript: null,
      language: 'auto',
      tags: [],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertVariant(variant, { outputLanguage: 'en', tagLanguage: 'en' });
    await store.flush();

    const downgraded = openHomeDatabase(store.databasePath());
    downgraded.run('ALTER TABLE analyses DROP COLUMN resolved_output_language');
    downgraded.run('ALTER TABLE analyses DROP COLUMN resolved_tag_language');
    downgraded.run('UPDATE schema_meta SET version = 13');
    downgraded.close();

    const reopened = createStore({ homeDirectory: home });
    const migratedVariant = await reopened.getVariant(file.fingerprint, variant.configId);
    const migratedResolution = await reopened.getVariantLanguageResolution(file.fingerprint, variant.configId);
    expect(migratedVariant.ok && migratedVariant.value?.description).toBe('description');
    expect(migratedResolution.ok && migratedResolution.value).toBeNull();
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const row = migrated.exec('SELECT resolved_output_language, resolved_tag_language FROM analyses')[0]?.values[0];
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    migrated.close();
    expect(row).toEqual([null, null]);
    expect(version).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
  });

  it('migrates recoverable non-ASCII tags and dedupes collisions without losing file links', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'clip.mp4',
      description: 'description',
      transcript: null,
      language: 'pl',
      tags: ['jezowak'],
    });
    await store.flush();

    const seeded = openHomeDatabase(store.databasePath());
    seeded.run("INSERT INTO tags (name) VALUES ('jeżowak'), ('gałęzie')");
    seeded.run(`INSERT INTO file_tags (fingerprint, config_id, tag_id)
      SELECT ?, config_id, (SELECT tag_id FROM tags WHERE name = 'jeżowak')
      FROM file_tags WHERE fingerprint = ? LIMIT 1`, [file.fingerprint, file.fingerprint]);
    seeded.run(`INSERT INTO file_tags (fingerprint, config_id, tag_id)
      SELECT ?, config_id, (SELECT tag_id FROM tags WHERE name = 'gałęzie')
      FROM file_tags WHERE fingerprint = ? LIMIT 1`, [file.fingerprint, file.fingerprint]);
    seeded.run("INSERT INTO tag_aliases (alias, tag_id) VALUES ('urchin', (SELECT tag_id FROM tags WHERE name = 'jeżowak'))");
    seeded.run('UPDATE schema_meta SET version = 14');
    seeded.close();

    const reopened = createStore({ homeDirectory: home });
    const analysis = await reopened.getAnalysis(file.fingerprint);
    expect(analysis.ok && analysis.value?.tags).toEqual(['galezie', 'jezowak']);
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const tags = migrated.exec('SELECT name FROM tags ORDER BY name')[0]?.values ?? [];
    const links = migrated.exec('SELECT COUNT(*) FROM file_tags WHERE fingerprint = ?', [file.fingerprint])[0]?.values[0]?.[0];
    const aliasTarget = migrated.exec(`SELECT t.name FROM tag_aliases a JOIN tags t ON t.tag_id = a.tag_id WHERE a.alias = 'urchin'`)[0]?.values[0]?.[0];
    const searchTags = migrated.exec('SELECT tags_text FROM search_documents WHERE fingerprint = ?', [file.fingerprint])[0]?.values[0]?.[0];
    migrated.close();

    expect(tags).toEqual([['galezie'], ['jezowak']]);
    expect(links).toBe(2);
    expect(aliasTarget).toBe('jezowak');
    expect(searchTags).toBe('galezie\njezowak');
  });

  it('preserves resolved-language provenance when a later write only updates variant materialization', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const descriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'auto',
      promptVersion: 1,
    });
    const variant: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(descriptor),
      descriptor,
      finalName: null,
      description: 'description',
      transcript: null,
      language: 'auto',
      tags: [],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertVariant(variant, { outputLanguage: 'en', tagLanguage: 'en' });
    await store.upsertVariant({ ...variant, finalName: 'materialized.mp4' });

    const storedVariant = await store.getVariant(file.fingerprint, variant.configId);
    const resolution = await store.getVariantLanguageResolution(file.fingerprint, variant.configId);
    expect(storedVariant.ok && storedVariant.value).toMatchObject({
      resolvedOutputLanguage: 'en',
      resolvedTagLanguage: 'en',
    });
    expect(resolution.ok && resolution.value).toEqual({ outputLanguage: 'en', tagLanguage: 'en' });
  });

  it('creates the read-path indexes on a fresh database', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.counts()).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const after = openReadOnlyDatabase(store.databasePath());
    const indexNames = (table: string): string[] =>
      (after.exec(`PRAGMA index_list('${table}')`)[0]?.values ?? []).map((row) => String(row[1]));
    expect(indexNames('files')).toEqual(expect.arrayContaining(['idx_files_captured_at', 'idx_files_folder_id', 'idx_files_place_name']));
    expect(indexNames('file_tags')).toEqual(expect.arrayContaining(['idx_file_tags_tag_id']));
    expect(indexNames('face_observations')).toEqual(expect.arrayContaining(['idx_face_observations_person', 'idx_face_observations_fingerprint']));
    expect(indexNames('analyses')).toEqual(expect.arrayContaining(['idx_analyses_fingerprint']));
    after.close();
  });

  it('fails closed when the catalog schema is newer than the binary', async () => {
    const home = await tempHome();
    await writeV8CatalogFixture(home, GLOBAL_CATALOG_SCHEMA_VERSION + 1);
    const store = createStore({ homeDirectory: home });

    const result = await store.counts();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('snapshot_incompatible');
      expect(result.error.message).toContain('newer than the supported version');
    }
  });

  it('returns a typed error instead of throwing when a stored variant descriptor is corrupted', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const descriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const variant: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(descriptor),
      descriptor,
      finalName: 'alpha.mp4',
      description: 'alpha description',
      transcript: 'shared words',
      language: 'en',
      tags: ['alpha-tag'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    expect((await store.upsertVariant(variant)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const raw = openHomeDatabase(store.databasePath());
    raw.run('UPDATE analyses SET config_json = ? WHERE fingerprint = ?', ['{not-json', file.fingerprint]);
    raw.close();

    const reopened = createStore({ homeDirectory: home });
    const result = await reopened.getVariant(file.fingerprint, variant.configId);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('read_error');
    }
  });

  it('migrates an existing v1 database to the current version and persists the migrated schema immediately', async () => {
    const home = await tempHome();
    await writeV1Catalog(home);

    const store = createStore({ homeDirectory: home });
    const counts = await store.counts();
    expect(counts.ok && counts.value).toEqual({ folders: 0, files: 0, analyses: 0 });

    const reopened = openReadOnlyDatabase(store.databasePath());
    const versionResult = reopened.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    const columnResult = reopened.exec('PRAGMA table_info(files)');
    const facesTablesResult = reopened.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('face_index_state', 'people', 'face_observations') ORDER BY name",
    );
    reopened.close();

    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    const columnNames = columnResult[0]?.values.map((row) => row[1]).filter((value) => typeof value === 'string') ?? [];
    expect(columnNames).toContain('gps_lat');
    expect(columnNames).toContain('gps_lon');
    expect(columnNames).toContain('missing_at');
    expect(facesTablesResult[0]?.values.map((row) => row[0])).toEqual(['face_index_state', 'face_observations', 'people']);
  });

  it('migrates an existing v5 database to the current version and backfills stale face index state', async () => {
    const home = await tempHome();
    await writeV5Catalog(home);

    const store = createStore({ homeDirectory: home });
    const status = await store.faceStatus('face');
    expect(status.ok).toBe(true);
    if (!status.ok) throw new Error(status.error.message);
    expect(status.value.observations).toBe(1);
    expect(status.value.staleVersionFiles).toBe(1);

    const reopened = openReadOnlyDatabase(store.databasePath());
    const versionResult = reopened.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    const stateResult = reopened.exec('SELECT fingerprint, engine_version FROM face_index_state');
    reopened.close();

    expect(versionResult[0]?.values[0]?.[0]).toBe(GLOBAL_CATALOG_SCHEMA_VERSION);
    expect(stateResult[0]?.values).toEqual([['fp-abc', 1]]);
  });

  it('migrates an existing v2 database to the current version and persists drive run bookkeeping, batch state included', async () => {
    const home = await tempHome();
    await writeV2Catalog(home);
    const descriptor = configDescriptorSchema.parse({
      family: 'gemini-native',
      providerId: 'gemini',
      model: 'gemini-3.6-flash',
      output_language: 'auto',
      promptVersion: 1,
    });

    const store = createStore({ homeDirectory: home });
    const started = await store.startDriveRun({
      runId: 'run-1',
      root: '/drive',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null,
      foldersTotal: 2,
      foldersDone: 0,
      filesDone: 0,
      filesSkipped: 0,
      filesFailed: 0,
      lastActivityAt: '2026-01-01T00:00:00.000Z',
      batch: null,
    });
    expect(started.ok).toBe(true);
    const updated = await store.updateDriveRun({
      runId: 'run-1',
      root: '/drive',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:10:00.000Z',
      foldersTotal: 2,
      foldersDone: 2,
      filesDone: 3,
      filesSkipped: 1,
      filesFailed: 1,
      lastActivityAt: '2026-01-01T00:10:00.000Z',
      batch: {
        displayName: 'avc-drive-run-1',
        jobName: 'batches/9',
        state: 'submitted',
        model: 'gemini-3.6-flash',
        configIdentity: { descriptor, configId: configId(descriptor) },
        requests: [{ key: '/drive/a.mp4', videoPath: '/drive/a.mp4', fileName: 'files/a', fileUri: 'https://files/a' }],
      },
    });
    expect(updated.ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const latest = await reopened.latestDriveRun();
    expect(latest.ok && latest.value).toMatchObject({
      runId: 'run-1',
      foldersDone: 2,
      filesDone: 3,
      filesSkipped: 1,
      filesFailed: 1,
      batch: {
        jobName: 'batches/9',
        state: 'submitted',
        configIdentity: {
          configId: configId(descriptor),
          descriptor: { output_language: 'auto', promptVersion: 1 },
        },
        requests: [{ key: '/drive/a.mp4', fileUri: 'https://files/a' }],
      },
    });
  });

  it('migrates an existing v3 database to v5 with a persisted FTS backfill', async () => {
    const home = await tempHome();
    await writeV3Catalog(home);

    const store = createStore({ homeDirectory: home });
    const search = await store.search({ match: 'coast*', rankingTerms: ['coast'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(search.ok && search.value.rows[0]?.fingerprint).toBe('fp-v3');

    const reopened = createStore({ homeDirectory: home });
    const persisted = await reopened.search({ match: 'coast*', rankingTerms: ['coast'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(persisted.ok && persisted.value.rows[0]?.fileName).toBe('coast.mp4');
  });

  it('keeps FTS current across alias remap and explicit rebuild', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'traffic.mp4',
      description: 'Cars passing',
      transcript: '',
      language: null,
      tags: ['automobile'],
    });

    const aliased = await store.aliasTag({ from: 'automobile', to: 'car' });
    const byAlias = await store.search({ match: 'car*', rankingTerms: ['car'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    const rebuilt = await store.rebuildSearchIndex();
    const afterRebuild = await store.search({ match: 'car*', rankingTerms: ['car'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });

    expect(aliased.ok && aliased.value.remappedFiles).toBe(1);
    expect(byAlias.ok && byAlias.value.rows[0]?.tags).toEqual(['car']);
    expect(rebuilt.ok && rebuilt.value.indexed).toBe(1);
    expect(afterRebuild.ok && afterRebuild.value.rows[0]?.fingerprint).toBe(file.fingerprint);
  });

  it('resolves a new analysis tag through an existing alias, never writing the aliased name', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.aliasTag({ from: 'dogs', to: 'psy' });

    const descriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'pl',
      tag_language: 'en',
      promptVersion: 1,
    });
    await store.upsertVariant({
      fingerprint: file.fingerprint,
      configId: configId(descriptor),
      descriptor,
      finalName: 'walk.mp4',
      description: 'A dog walks in the park',
      transcript: '',
      language: null,
      tags: ['dogs'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    });

    const found = await store.search({ match: 'psy*', rankingTerms: ['psy'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(found.ok && found.value.rows[0]?.tags).toEqual(['psy']);

    const notFound = await store.search({ match: 'dogs*', rankingTerms: ['dogs'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    expect(notFound.ok && notFound.value.rows).toEqual([]);

    const reAliased = await store.aliasTag({ from: 'dogs', to: 'psy' });
    expect(reAliased.ok && reAliased.value.remappedFiles).toBe(0);
  });

  it('re-points a dangling alias when its canonical tag is merged again, preserving the chain', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['dogs'],
    });

    await store.aliasTag({ from: 'dogs', to: 'psy' });
    await store.aliasTag({ from: 'psy', to: 'pieski' });

    const aliases = await store.listTagAliases();
    expect(aliases.ok && aliases.value).toEqual([
      { alias: 'dogs', canonical: 'pieski' },
      { alias: 'psy', canonical: 'pieski' },
    ]);

    const expanded = await store.expandTagTerms(['dogs']);
    expect(expanded.ok && expanded.value).toEqual([
      { term: 'dogs', equivalents: ['pieski', 'psy'] },
    ]);
  });

  it('resolves a tag term through tag_aliases in both directions', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['dogs'],
    });

    await store.aliasTag({ from: 'dogs', to: 'psy' });

    const fromAlias = await store.expandTagTerms(['dogs']);
    expect(fromAlias.ok && fromAlias.value).toEqual([{ term: 'dogs', equivalents: ['psy'] }]);

    const fromCanonical = await store.expandTagTerms(['psy']);
    expect(fromCanonical.ok && fromCanonical.value).toEqual([{ term: 'psy', equivalents: ['dogs'] }]);
  });

  it('ignores a dangling alias row whose tag was already deleted', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: [],
    });
    expect((await store.flush()).ok).toBe(true);

    const raw = openHomeDatabase(store.databasePath());
    raw.run("INSERT INTO tag_aliases(alias, tag_id) VALUES ('dogs', 999999)");
    raw.close();

    const reopened = createStore({ homeDirectory: home });
    const aliases = await reopened.listTagAliases();
    expect(aliases.ok && aliases.value).toEqual([]);

    const expanded = await reopened.expandTagTerms(['dogs']);
    expect(expanded.ok && expanded.value).toEqual([]);
  });

  it('finds a file through the alternation match built from an alias in both directions', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['psy'],
    });
    await store.aliasTag({ from: 'dogs', to: 'psy' });

    const search = await store.search({ match: '(dogs* OR psy)', rankingTerms: ['dogs'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });

    expect(search.ok && search.value.rows.map((row) => row.fingerprint)).toEqual([file.fingerprint]);
  });

  it('does not resurrect a merged-away tag when ingesting through a chained alias', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['dogs'],
    });

    await store.aliasTag({ from: 'dogs', to: 'psy' });
    await store.aliasTag({ from: 'psy', to: 'pieski' });

    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['dogs'],
    });

    const tagsList = await store.listTags();
    expect(tagsList.ok && tagsList.value).toEqual([{ name: 'pieski', count: 1 }]);
  });

  it('drops stale terms from the FTS index when a document is re-analyzed', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: 'sunrise over the mountains',
      transcript: 'zeppelin narration',
      language: null,
      tags: ['dawn'],
    });
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: 'twilight over the valley',
      transcript: 'kayak narration',
      language: null,
      tags: ['dusk'],
    });

    const stale = await store.search({ match: 'sunrise*', rankingTerms: ['sunrise'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    const staleTag = await store.search({ match: 'dawn*', rankingTerms: ['dawn'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    const staleTranscript = await store.search({ match: 'zeppelin*', rankingTerms: ['zeppelin'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });
    const current = await store.search({ match: 'twilight*', rankingTerms: ['twilight'], filters: NO_SEARCH_FILTERS, sort: 'relevance', limit: 10, offset: 0 });

    expect(stale.ok && stale.value.rows).toEqual([]);
    expect(staleTag.ok && staleTag.value.rows).toEqual([]);
    expect(staleTranscript.ok && staleTranscript.value.rows).toEqual([]);
    expect(current.ok && current.value.rows[0]?.fingerprint).toBe(file.fingerprint);
  });

  it('matches an NFC-stored folder from an NFD root query', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const nfcFolder: CatalogFolder = { ...folder, currentPath: '/media/Å-ring'.normalize('NFC') };
    await store.upsertFolder(nfcFolder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    });

    const nfdRoot = '/media/Å-ring'.normalize('NFD');
    const scope = await store.listFaceIndexCandidates(nfdRoot, 'face');

    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    expect(scope.value.foldersMatched).toBe(1);
    expect(scope.value.filesInScope).toBe(1);
    expect(scope.value.candidates).toHaveLength(1);
  });

  it('matches an NFD-stored legacy folder from an NFC root query', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const nfdFolder: CatalogFolder = { ...folder, currentPath: '/media/Å-ring'.normalize('NFD') };
    await store.upsertFolder(nfdFolder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: 'a-clip.mp4',
      description: 'A clip',
      transcript: 'words',
      language: 'en',
      tags: ['a-clip'],
    });

    const nfcRoot = '/media/Å-ring'.normalize('NFC');
    const scope = await store.listFaceIndexCandidates(nfcRoot, 'face');

    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    expect(scope.value.foldersMatched).toBe(1);
    expect(scope.value.filesInScope).toBe(1);
    expect(scope.value.candidates).toHaveLength(1);
  });
});

describe('SqliteGlobalCatalogStore search filters (Library spec 1)', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('honors the selected variant, not just the newest one, when filtering by tag', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const firstDescriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const secondDescriptor = configDescriptorSchema.parse({ ...firstDescriptor, promptVersion: 2 });
    const selected: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(firstDescriptor),
      descriptor: firstDescriptor,
      finalName: 'skyline.mp4',
      description: 'selected variant',
      transcript: null,
      language: 'en',
      tags: ['skyline'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    const newer: CatalogVariant = {
      ...selected,
      configId: configId(secondDescriptor),
      descriptor: secondDescriptor,
      tags: ['no-skyline'],
      createdAt: '2026-01-05T00:00:00.000Z',
    };
    await store.upsertVariant(selected);
    await store.upsertVariant(newer);
    await store.setSelectedVariant(file.fingerprint, selected.configId);

    const found = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, tagTermSets: [['skyline']] },
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });
    const notFound = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, tagTermSets: [['no-skyline']] },
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });

    expect(found.ok && found.value.rows.map((row) => row.fingerprint)).toEqual([file.fingerprint]);
    expect(notFound.ok && notFound.value.total).toBe(0);
  });

  it('orders a text-query search by capture date in the direction the sort names', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    const capturedAts = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z'];
    for (const [index, capturedAt] of capturedAts.entries()) {
      const fingerprint = `fp-sorted-${String(index)}`;
      await store.upsertFile({ ...file, fingerprint, fileName: `clip-${String(index)}.mp4`, capturedAt });
      await store.upsertAnalysis({
        fingerprint,
        finalName: null,
        description: 'skyline over the bay',
        transcript: null,
        language: 'en',
        tags: [],
      });
    }

    const newestFirst = await store.search({
      match: 'skyline*',
      rankingTerms: ['skyline'],
      filters: NO_SEARCH_FILTERS,
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });
    const oldestFirst = await store.search({
      match: 'skyline*',
      rankingTerms: ['skyline'],
      filters: NO_SEARCH_FILTERS,
      sort: 'captured_asc',
      limit: 10,
      offset: 0,
    });

    expect(newestFirst.ok && newestFirst.value.rows.map((row) => row.capturedAt)).toEqual([...capturedAts].reverse());
    expect(oldestFirst.ok && oldestFirst.value.rows.map((row) => row.capturedAt)).toEqual(capturedAts);
  });

  it('paginates a date-range no-query search with an accurate total', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    const capturedAts = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', '2026-01-04T00:00:00.000Z'];
    for (const [index, capturedAt] of capturedAts.entries()) {
      await store.upsertFile({ ...file, fingerprint: `fp-range-${String(index)}`, fileName: `clip-${String(index)}.mp4`, capturedAt });
    }

    const page = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, capturedFrom: '2026-01-01T00:00:00.000Z', capturedTo: '2026-01-04T00:00:00.000Z' },
      sort: 'captured_asc',
      limit: 2,
      offset: 2,
    });

    expect(page.ok && page.value.total).toBe(4);
    expect(page.ok && page.value.rows.map((row) => row.fingerprint)).toEqual(['fp-range-2', 'fp-range-3']);
  });

  it('combines hasGps, person and place filters over a no-query search', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({
      ...file,
      fingerprint: 'fp-gps-match',
      fileName: 'match.mp4',
      gpsLat: 51.1,
      gpsLon: 17.0,
      place: { name: 'Wrocław', region: 'Lower Silesia', country: 'Poland', countryCode: 'PL', distanceM: 0, dataset: 'test' },
    });
    await store.upsertFile({ ...file, fingerprint: 'fp-gps-nogps', fileName: 'nogps.mp4' });
    await store.upsertFile({
      ...file,
      fingerprint: 'fp-gps-otherplace',
      fileName: 'otherplace.mp4',
      gpsLat: 1,
      gpsLon: 2,
      place: { name: 'Berlin', region: null, country: 'Germany', countryCode: 'DE', distanceM: 0, dataset: 'test' },
    });
    await store.upsertPerson(personFor('person-range', 1));
    await store.upsertFaceObservation(observationFor('obs-range-1', 'fp-gps-match', 'person-range'));
    await store.upsertFaceObservation(observationFor('obs-range-2', 'fp-gps-otherplace', 'person-range'));

    const found = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, hasGps: true, personIds: ['person-range'], place: 'wroc' },
      sort: 'name_asc',
      limit: 10,
      offset: 0,
    });

    expect(found.ok && found.value.rows.map((row) => row.fingerprint)).toEqual(['fp-gps-match']);
  });

  it('drops excluded folders and missing rows from both the page and the total, in match and browse mode', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const excludedFolder: CatalogFolder = {
      folderId: '44444444-4444-4444-8444-444444444444',
      currentPath: '/media/unplugged',
      displayName: 'unplugged',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-02T00:00:00.000Z',
    };
    await store.upsertFolder(folder);
    await store.upsertFolder(excludedFolder);
    const rows: CatalogFile[] = [
      { ...file, fingerprint: 'fp-here', fileName: 'here.mp4' },
      { ...file, fingerprint: 'fp-missing', fileName: 'missing.mp4', missingAt: 1767225600000 },
      { ...file, fingerprint: 'fp-elsewhere', fileName: 'elsewhere.mp4', folderId: excludedFolder.folderId },
    ];
    for (const row of rows) {
      await store.upsertFile(row);
      await store.upsertAnalysis({
        fingerprint: row.fingerprint,
        finalName: null,
        description: 'a clip',
        transcript: null,
        language: null,
        tags: [],
      });
    }
    const filters: CatalogSearchFilters = {
      ...NO_SEARCH_FILTERS,
      excludeFolderIds: [excludedFolder.folderId],
      excludeMissing: true,
    };

    const browse = await store.search({ match: null, rankingTerms: [], filters, sort: 'name_asc', limit: 10, offset: 0 });
    expect(browse.ok && browse.value.rows.map((row) => row.fingerprint)).toEqual(['fp-here']);
    expect(browse.ok && browse.value.total).toBe(1);

    const matched = await store.search({ match: 'clip*', rankingTerms: ['clip'], filters, sort: 'name_asc', limit: 10, offset: 0 });
    expect(matched.ok && matched.value.rows.map((row) => row.fingerprint)).toEqual(['fp-here']);
    expect(matched.ok && matched.value.total).toBe(1);
  });

  it('matches a tag filter through an alias-expanded term set', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertAnalysis({
      fingerprint: file.fingerprint,
      finalName: null,
      description: null,
      transcript: null,
      language: null,
      tags: ['dogs'],
    });
    await store.aliasTag({ from: 'psy', to: 'dogs' });

    const found = await store.search({
      match: null,
      rankingTerms: [],
      filters: { ...NO_SEARCH_FILTERS, tagTermSets: [['psy']] },
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });

    expect(found.ok && found.value.rows.map((row) => row.fingerprint)).toEqual([file.fingerprint]);
  });
});

describe('SqliteGlobalCatalogStore listLibraryFacets (Library spec 2)', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('returns empty facets and zero counts for an empty catalog', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });

    const result = await store.listLibraryFacets();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      tags: [],
      people: [],
      places: [],
      years: [],
      folders: [],
      counts: { total: 0, withGps: 0, withoutCaptureDate: 0, missing: 0, hidden: 0 },
    });
  });

  it('reports the tag facet through the selected variant only, never a non-selected variant tag', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    const firstDescriptor = configDescriptorSchema.parse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      whisper_mode: 'skip',
      frames: 3,
      output_language: 'en',
      promptVersion: 1,
    });
    const secondDescriptor = configDescriptorSchema.parse({ ...firstDescriptor, promptVersion: 2 });
    const selected: CatalogVariant = {
      fingerprint: file.fingerprint,
      configId: configId(firstDescriptor),
      descriptor: firstDescriptor,
      finalName: 'skyline.mp4',
      description: 'selected variant',
      transcript: null,
      language: 'en',
      tags: ['skyline'],
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    };
    const nonSelected: CatalogVariant = {
      ...selected,
      configId: configId(secondDescriptor),
      descriptor: secondDescriptor,
      tags: ['hidden-tag'],
      createdAt: '2026-01-05T00:00:00.000Z',
    };
    await store.upsertVariant(selected);
    await store.upsertVariant(nonSelected);
    await store.setSelectedVariant(file.fingerprint, selected.configId);

    const result = await store.listLibraryFacets();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tags).toEqual([{ name: 'skyline', count: 1 }]);
  });

  it('aggregates people, places, years and counts across the whole catalog', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile({
      ...file,
      fingerprint: 'fp-facet-a',
      fileName: 'a.mp4',
      gpsLat: 51.1,
      gpsLon: 17.0,
      capturedAt: '2026-03-01T00:00:00.000Z',
      place: { name: 'Wrocław', region: null, country: 'Poland', countryCode: 'PL', distanceM: 0, dataset: 'test' },
    });
    await store.upsertFile({
      ...file,
      fingerprint: 'fp-facet-b',
      fileName: 'b.mp4',
      capturedAt: null,
    });
    await store.upsertFile({
      ...file,
      fingerprint: 'fp-facet-missing',
      fileName: 'c.mp4',
      missingAt: 1_700_000_000,
    });
    await store.upsertPerson(personFor('person-facet', 1));
    await store.upsertFaceObservation(observationFor('obs-facet-1', 'fp-facet-a', 'person-facet'));

    const result = await store.listLibraryFacets();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.people).toEqual([{ personId: 'person-facet', kind: 'face', displayName: 'person-facet', count: 1, fallbackIndex: 0 }]);
    expect(result.value.places).toEqual([{ name: 'Wrocław', country: 'Poland', countryCode: 'PL', count: 1 }]);
    expect(result.value.years).toEqual([{ year: '2026', count: 1 }]);
    expect(result.value.counts).toEqual({ total: 3, withGps: 1, withoutCaptureDate: 2, missing: 1, hidden: 0 });
    expect(result.value.folders).toEqual([
      { folderId: folder.folderId, displayName: folder.displayName, currentPath: folder.currentPath, count: 3 },
    ]);
  });

  it('orders the tag facet by descending count, then alphabetically for ties', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    const descriptorFor = (fingerprint: string, tags: string[]): CatalogVariant => ({
      fingerprint,
      configId: configId(configDescriptorSchema.parse({
        family: 'local', providerId: 'local', modelTag: 'gemma3:12b',
        whisper_mode: 'skip', frames: 3, output_language: 'en', promptVersion: 1,
      })),
      descriptor: configDescriptorSchema.parse({
        family: 'local', providerId: 'local', modelTag: 'gemma3:12b',
        whisper_mode: 'skip', frames: 3, output_language: 'en', promptVersion: 1,
      }),
      finalName: `${fingerprint}.mp4`,
      description: null,
      transcript: null,
      language: 'en',
      tags,
      analyzer: 'local',
      model: 'gemma3:12b',
      createdAt: '2026-01-03T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    });
    for (const fingerprint of ['fp-tag-1', 'fp-tag-2', 'fp-tag-3']) {
      await store.upsertFile({ ...file, fingerprint, fileName: `${fingerprint}.mp4` });
    }
    const variantA = descriptorFor('fp-tag-1', ['apple']);
    const variantB1 = descriptorFor('fp-tag-2', ['zebra', 'mid']);
    const variantB2 = descriptorFor('fp-tag-3', ['zebra']);
    await store.upsertVariant(variantA);
    await store.setSelectedVariant('fp-tag-1', variantA.configId);
    await store.upsertVariant(variantB1);
    await store.setSelectedVariant('fp-tag-2', variantB1.configId);
    await store.upsertVariant(variantB2);
    await store.setSelectedVariant('fp-tag-3', variantB2.configId);

    const result = await store.listLibraryFacets();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tags).toEqual([
      { name: 'zebra', count: 2 },
      { name: 'apple', count: 1 },
      { name: 'mid', count: 1 },
    ]);
  });

  it('shares the selected-variant COALESCE resolution SQL constant across listLocations, search, facets and the tag list', async () => {
    const source = await readFile(new URL('./global-catalog.ts', import.meta.url), 'utf8');
    const occurrences = source.match(/SELECTED_ANALYSIS_CONFIG_ID_SQL/g) ?? [];
    expect(occurrences.length).toBe(6);
  });
});

describe('SqliteGlobalCatalogStore listPeopleForFile', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('returns the distinct named people observed on a file, and none for a file with no observations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);
    await store.upsertFile({ ...file, fingerprint: 'fp-other', fileName: 'other.mp4' });
    await store.upsertPerson(personFor('person-a', 1));
    await store.upsertPerson(personFor('person-b', 1));
    await store.upsertFaceObservation(observationFor('obs-1', file.fingerprint, 'person-a'));
    await store.upsertFaceObservation(observationFor('obs-2', file.fingerprint, 'person-a'));
    await store.upsertFaceObservation(observationFor('obs-3', file.fingerprint, 'person-b'));
    await store.upsertFaceObservation(observationFor('obs-4', file.fingerprint, null));

    const found = await store.listPeopleForFile(file.fingerprint);
    const empty = await store.listPeopleForFile('fp-other');

    expect(found).toEqual({
      ok: true,
      value: [
        { personId: 'person-a', kind: 'face', displayName: 'person-a', fallbackIndex: 0 },
        { personId: 'person-b', kind: 'face', displayName: 'person-b', fallbackIndex: 1 },
      ],
    });
    expect(empty).toEqual({ ok: true, value: [] });
  });

  it('invalidates stateRevision and cached counts after dispose/reopen and rolled-back withBatch', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertFile(file);

    const beforeCounts = await store.counts();
    const beforeRev = store.stateRevision();
    expect(beforeCounts.ok && beforeCounts.value.files).toBe(1);
    expect(beforeRev).not.toBeNull();

    const rolledBack = await store.withBatch(async () => {
      await store.upsertFile({ ...file, fingerprint: 'fp-rollback', fileName: 'rollback.mp4' });
      const midCounts = await store.counts();
      expect(midCounts.ok && midCounts.value.files).toBe(2);
      throw new Error('force rollback');
    });
    expect(rolledBack.ok).toBe(false);

    const afterRollbackRev = store.stateRevision();
    const afterRollbackCounts = await store.counts();
    expect(afterRollbackRev).not.toBe(beforeRev);
    expect(afterRollbackCounts.ok && afterRollbackCounts.value.files).toBe(1);

    expect((await store.dispose()).ok).toBe(true);
    const afterReopenCounts = await store.counts();
    const afterReopenRev = store.stateRevision();
    expect(afterReopenCounts.ok && afterReopenCounts.value.files).toBe(1);
    expect(afterReopenRev).not.toBeNull();
    expect(afterReopenRev).not.toBe(afterRollbackRev);
  });
});

const lockPath = (home: string): string => path.join(home, '.ai-video-cataloger', 'catalog.lock');

const writeLock = async (
  home: string,
  lock: {
    pid: number;
    processName: 'gui' | 'cli';
    startedAt: string;
    hostname: string;
  },
): Promise<void> => {
  await mkdir(path.dirname(lockPath(home)), { recursive: true });
  await writeFile(lockPath(home), `${JSON.stringify(lock)}\n`, 'utf8');
};

const personFor = (personId: string, exemplarCount: number): Person => ({
  personId,
  displayName: personId,
  kind: 'face',
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: Array.from({ length: 128 }, () => 0.1),
  exemplarCount,
});

const observationFor = (obsId: string, fingerprint: string, personId: string | null): FaceObservation => ({
  obsId,
  fingerprint,
  kind: 'face',
  media: 'video',
  frameTsS: 1,
  bbox: { x: 0, y: 0, width: 10, height: 10 },
  embedding: Array.from({ length: 128 }, () => 0.2),
  quality: 0.9,
  personId,
  cropPath: null,
});

const writeV1Catalog = async (home: string): Promise<void> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  client.run('INSERT INTO schema_meta(version) VALUES (1)');
  client.close();
};

const writeV2Catalog = async (home: string): Promise<void> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  client.run('ALTER TABLE files ADD COLUMN gps_lat REAL');
  client.run('ALTER TABLE files ADD COLUMN gps_lon REAL');
  client.run(`CREATE TABLE tags (
      tag_id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    )`);
  client.run(`CREATE TABLE file_tags (
      fingerprint TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (fingerprint, tag_id)
    )`);
  client.run(`CREATE TABLE tag_aliases (
      alias TEXT PRIMARY KEY,
      tag_id INTEGER NOT NULL
    )`);
  client.run('INSERT INTO schema_meta(version) VALUES (2)');
  client.close();
};

const writeV3Catalog = async (home: string): Promise<void> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV2) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV3) client.run(statement);
  client.run('INSERT INTO folders(folder_id, current_path, display_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', [
    folder.folderId,
    folder.currentPath,
    folder.displayName,
    folder.firstSeenAt,
    folder.lastSeenAt,
  ]);
  client.run('INSERT INTO files(fingerprint, folder_id, file_name, size, duration_s, processed_at, analyzer, model, gps_lat, gps_lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    'fp-v3',
    folder.folderId,
    'coast.mp4',
    2048,
    null,
    '2026-02-01T00:00:00.000Z',
    null,
    null,
    null,
    null,
  ]);
  client.run('INSERT INTO analyses(fingerprint, final_name, description, transcript, language) VALUES (?, ?, ?, ?, ?)', [
    'fp-v3',
    'coast-final.mp4',
    'A coastal cliff',
    'ocean words',
    null,
  ]);
  client.run('INSERT INTO tags(name) VALUES (?)', ['coast']);
  client.run('INSERT INTO file_tags(fingerprint, tag_id) VALUES (?, ?)', ['fp-v3', 1]);
  client.run('INSERT INTO schema_meta(version) VALUES (3)');
  client.close();
};

const writeV5Catalog = async (home: string): Promise<void> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV2) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV3) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV4) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV5) client.run(statement);
  client.run('INSERT INTO folders(folder_id, current_path, display_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', [
    folder.folderId,
    folder.currentPath,
    folder.displayName,
    folder.firstSeenAt,
    folder.lastSeenAt,
  ]);
  client.run('INSERT INTO files(fingerprint, folder_id, file_name, size, duration_s, processed_at, analyzer, model, gps_lat, gps_lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    file.fingerprint,
    folder.folderId,
    file.fileName,
    file.size,
    null,
    file.processedAt,
    null,
    null,
    null,
    null,
  ]);
  client.run('INSERT INTO face_observations(obs_id, fingerprint, kind, frame_ts_s, bbox_json, quality, person_id, crop_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    `${file.fingerprint}:face:1:1`,
    file.fingerprint,
    'face',
    1,
    '{"x":0,"y":0,"width":50,"height":50}',
    0.9,
    null,
    null,
  ]);
  client.run('INSERT INTO schema_meta(version) VALUES (5)');
  client.close();
};

const writeV6Catalog = async (home: string): Promise<void> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV2) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV3) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV4) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV5) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV6) client.run(statement);
  client.run('INSERT INTO folders(folder_id, current_path, display_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', [
    folder.folderId,
    folder.currentPath,
    folder.displayName,
    folder.firstSeenAt,
    folder.lastSeenAt,
  ]);
  client.run('INSERT INTO files(fingerprint, folder_id, file_name, size, duration_s, processed_at, analyzer, model, gps_lat, gps_lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    file.fingerprint,
    folder.folderId,
    file.fileName,
    file.size,
    null,
    file.processedAt,
    null,
    null,
    null,
    null,
  ]);
  client.run('INSERT INTO schema_meta(version) VALUES (6)');
  client.close();
};

interface CatalogContentsSnapshot {
  analysis: string;
  tags: string;
  searchHits: string;
  searchColumns: string;
  searchFtsSql: string;
}

const catalogContentsSnapshot = (client: SqliteClient): CatalogContentsSnapshot => ({
  analysis: JSON.stringify(client.exec(
    'SELECT fingerprint, final_name, description, transcript, language FROM analyses ORDER BY fingerprint',
  )[0]?.values ?? []),
  tags: JSON.stringify(client.exec(
    `SELECT ft.fingerprint, t.name
      FROM file_tags ft
      JOIN tags t ON t.tag_id = ft.tag_id
      ORDER BY ft.fingerprint, t.name`,
  )[0]?.values ?? []),
  searchHits: JSON.stringify(client.exec(
    `SELECT sd.fingerprint, sd.file_name, sd.final_name, sd.description, sd.transcript, sd.tags_text
      FROM search_documents_fts
      JOIN search_documents sd ON sd.docid = search_documents_fts.docid
      WHERE search_documents_fts MATCH 'skyline*'`,
  )[0]?.values ?? []),
  searchColumns: JSON.stringify(client.exec('PRAGMA table_info(search_documents)')[0]?.values ?? []),
  searchFtsSql: JSON.stringify(client.exec(
    `SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name = 'search_documents_fts'`,
  )[0]?.values ?? []),
});

const writeV10Catalog = async (home: string): Promise<{ observation: string[] }> => {

  const client = await createLegacyCatalog(home);
  for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV2) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV3) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV4) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV5) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV6) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV7) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV8) client.run(statement);
  client.run('INSERT INTO folders(folder_id, current_path, display_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', [
    folder.folderId,
    folder.currentPath,
    folder.displayName,
    folder.firstSeenAt,
    folder.lastSeenAt,
  ]);
  client.run('INSERT INTO files(fingerprint, folder_id, file_name, size, duration_s, processed_at, analyzer, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    file.fingerprint,
    folder.folderId,
    file.fileName,
    file.size,
    file.durationS,
    file.processedAt,
    file.analyzer,
    file.model,
  ]);
  client.run('INSERT INTO analyses(fingerprint, final_name, description, transcript, language) VALUES (?, ?, ?, ?, ?)', [
    file.fingerprint,
    'final.mp4',
    'a description',
    'a transcript',
    'en',
  ]);
  for (const statement of migrateGlobalCatalogSchemaSqlV9) client.run(statement);
  for (const statement of migrateGlobalCatalogSchemaSqlV10) client.run(statement);
  const observation = [`${file.fingerprint}:face:1:1`, file.fingerprint, 'face', '1', '{"x":0,"y":0,"width":50,"height":50}', '0.9', '', ''];
  client.run('INSERT INTO face_observations(obs_id, fingerprint, kind, frame_ts_s, bbox_json, quality, person_id, crop_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    observation[0] ?? '',
    observation[1] ?? '',
    observation[2] ?? '',
    1,
    observation[4] ?? '',
    0.9,
    null,
    null,
  ]);
  client.run('INSERT INTO schema_meta(version) VALUES (10)');
  client.close();
  return { observation };
};

const snapshotAllTables = (client: SqliteClient, tableNames: readonly string[]): Record<string, unknown[][]> =>
  Object.fromEntries(tableNames.map((table) => [table, client.exec(`SELECT * FROM ${table}`)[0]?.values ?? []]));

const writeV8CatalogFixture = async (
  home: string,
  schemaVersion = 8,
): Promise<CatalogContentsSnapshot> => {

  const client = await createLegacyCatalog(home);
  const fixtureSql = await readFile(new URL('./fixtures/global-catalog-v8.sql', import.meta.url), 'utf8');
  client.run(fixtureSql);
  if (schemaVersion !== 8) client.run('UPDATE schema_meta SET version = ?', [schemaVersion]);
  const snapshot = catalogContentsSnapshot(client);
  client.close();
  return snapshot;
};
