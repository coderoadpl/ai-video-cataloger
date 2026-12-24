import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PhotoRecord } from '@core/server/index.js';

import { SqlitePhotosStore } from './photos-store.js';
import { observeSqliteQueries, sqlitePlanLines, type CapturedStatement } from './test-support/sqlite-queries.js';

const AT = '2026-01-01T00:00:00.000Z';
const FIRST = 'cfg_000000000001';
const SECOND = 'cfg_000000000002';
const ROOT = '/media/trip';
const OTHER_ROOT = '/media/trip-archive';
const FOLDERS = { day: `${ROOT}/day`, copies: `${ROOT}/copies`, archive: OTHER_ROOT, empty: `${ROOT}/empty` };

const statements: CapturedStatement[] = [];
let home = '';
let store: SqlitePhotosStore;

const photo = (index: number, folderId: keyof typeof FOLDERS): PhotoRecord => ({
  fingerprint: `ph_${String(index).padStart(16, '0')}`,
  folderId,
  fileName: `${String(index)}.jpg`,
  currentPath: `${FOLDERS[folderId]}/${String(index)}.jpg`,
  ext: 'jpg',
  size: 1024,
  width: null,
  height: null,
  orientation: null,
  cameraMake: null,
  cameraModel: null,
  lens: null,
  iso: null,
  fNumber: null,
  exposureTime: null,
  exifRating: null,
  capturedAt: AT,
  capturedAtSource: 'file_mtime',
  gpsLat: null,
  gpsLon: null,
  gpsSource: null,
  gpsAccuracyM: null,
  gpsIntervalKind: null,
  gpsResolvedAt: null,
  placeName: null,
  placeRegion: null,
  placeCountry: null,
  placeCountryCode: null,
  placeDistanceM: null,
  placeDataset: null,
  discoveredAt: AT,
  exifReadAt: null,
  proxyState: 'done',
  proxyWidth: null,
  proxyHeight: null,
  thumbState: 'done',
  missingAt: null,
  hiddenAt: null,
  selectedConfigId: null,
});

const must = async <T>(result: Promise<{ ok: true; value: T } | { ok: false; error: { message: string } }>): Promise<T> => {
  const settled = await result;
  if (!settled.ok) throw new Error(settled.error.message);
  return settled.value;
};

const see = (index: number, folderId: keyof typeof FOLDERS, fileName = `${String(index)}.jpg`): Promise<void> =>
  must(store.upsertSighting({
    fingerprint: photo(index, folderId).fingerprint,
    currentPath: `${FOLDERS[folderId]}/${fileName}`,
    folderId,
    size: 1024,
    mtimeMs: 1,
    lastSeenAt: AT,
  }));

const analyse = (index: number, configId: string, tags: string[], createdAt = AT): Promise<unknown> =>
  must(store.recordPhotoAnalysis({
    fingerprint: photo(index, 'day').fingerprint,
    configId,
    description: 'opis',
    scene: 'outdoor',
    quality: 'good',
    language: 'pl',
    analyzer: 'harness',
    model: 'harness-1',
    batchSize: 1,
    usageJson: null,
    tags,
    createdAt,
  }));

const collection = async (filters: { folderId?: string; tags?: string[][] }): Promise<{ total: number; indexes: number[] }> => {
  const page = await must(store.collectionPage({
    match: null,
    rankingTerms: [],
    from: null,
    to: null,
    folderId: filters.folderId ?? null,
    fingerprints: null,
    tagTermSets: filters.tags ?? [],
    excludeMissing: false,
    hidden: 'exclude',
    sort: 'name_asc',
    limit: 50,
    offset: 0,
    after: null,
  }));
  return { total: page.total, indexes: page.rows.map((row) => Number.parseInt(row.fileName, 10)) };
};

const plansOf = async (needle: string): Promise<string[]> => {
  const matching = statements.filter((statement) => statement.sql.includes(needle));
  expect(matching.length).toBeGreaterThan(0);
  const plans = await Promise.all(matching.map((statement) => sqlitePlanLines(store.databasePath(), statement)));
  return plans.flat();
};

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'avc-photo-queries-'));
  store = new SqlitePhotosStore({ homeDirectory: home });
  for (const [folderId, currentPath] of Object.entries(FOLDERS)) {
    await must(store.upsertFolder({ folderId, currentPath, displayName: folderId, firstSeenAt: AT, lastSeenAt: AT, defaultConfigId: null }));
  }
  for (const configId of [FIRST, SECOND]) {
    await must(store.upsertAnalysisConfig({ configId, descriptorJson: '{}', label: configId, now: AT }));
  }
  for (const [runId, root] of [['run-1', ROOT], ['run-2', OTHER_ROOT], ['run-3', ROOT]] as const) {
    await must(store.startPhotoRun({
      runId, root, stage: 'scan', startedAt: AT, finishedAt: AT, filesTotal: 0, filesDone: 0, filesSkipped: 0, filesFailed: 0, lastActivityAt: AT, batchJson: null,
    }));
  }
  for (const index of [1, 2, 3, 4]) {
    await must(store.upsertPhoto(photo(index, 'day')));
    await see(index, 'day');
  }
  await must(store.upsertPhoto(photo(5, 'archive')));
  await see(5, 'archive');
  await see(1, 'day', 'duplicate.jpg');
  await see(1, 'copies');
  await see(1, 'copies', 'copy-again.jpg');
  await see(3, 'copies');
  await see(5, 'copies');
  await analyse(1, FIRST, ['beach']);
  await analyse(2, FIRST, ['beach']);
  await analyse(2, SECOND, ['mountain'], '2026-02-01T00:00:00.000Z');
  await analyse(3, FIRST, ['beach']);
  await analyse(5, FIRST, ['beach', 'mountain']);
  await must(store.setPhotosHidden([photo(3, 'day').fingerprint], 1));
  observeSqliteQueries(statements);
});

afterEach(async () => {
  vi.restoreAllMocks();
  statements.length = 0;
  await store.dispose();
  await rm(home, { recursive: true, force: true });
});

describe('photo queries that must not grow with photos times folder size', () => {
  it('filters the Collection by folder, counting a second sighting once and never scanning sightings per photo', async () => {
    expect(await collection({ folderId: 'day' })).toEqual({ total: 2, indexes: [1, 2] });
    expect(await collection({ folderId: 'copies' })).toEqual({ total: 2, indexes: [1, 5] });
    expect(await collection({ folderId: 'empty' })).toEqual({ total: 0, indexes: [] });
    expect((await must(store.listPhotosInFolder('copies'))).map((item) => item.fileName)).toEqual(['1.jpg', '3.jpg', '5.jpg']);
    const plan = await plansOf('$folderId');
    expect(plan).toContain('SEARCH photo_paths USING INDEX idx_photo_paths_folder (folder_id=?)');
    expect(plan.filter((line) => line.startsWith('SEARCH pp') || line.startsWith('SEARCH folder_path'))).toEqual([]);
  });

  it('filters by the tags of the selected variant only, starting from the tag', async () => {
    expect(await collection({ tags: [['beach']] })).toEqual({ total: 2, indexes: [1, 5] });
    expect(await collection({ tags: [['mountain']] })).toEqual({ total: 2, indexes: [2, 5] });
    expect(await collection({ tags: [['beach'], ['mountain']] })).toEqual({ total: 1, indexes: [5] });
    expect(await collection({ tags: [['beach', 'mountain']], folderId: 'copies' })).toEqual({ total: 2, indexes: [1, 5] });
    await must(store.setSelectedPhotoVariant(photo(2, 'day').fingerprint, FIRST));
    expect(await collection({ tags: [['beach']] })).toEqual({ total: 3, indexes: [1, 2, 5] });
    expect(await plansOf('pt.name IN')).toContain('SEARCH pft USING COVERING INDEX idx_photo_file_tags_tag_fp (tag_id=?)');
  });

  it('counts each visible photo once per folder facet', async () => {
    const facets = await must(store.listCollectionFolderFacets());
    expect(facets.map(({ folderId, count }) => ({ folderId, count }))).toEqual([
      { folderId: 'archive', count: 1 },
      { folderId: 'copies', count: 2 },
      { folderId: 'day', count: 2 },
    ]);
  });

  it('scopes roots by path range and lists root paths without counting photos', async () => {
    const roots = await must(store.listRoots());
    expect(roots.map(({ root, photos }) => ({ root, photos }))).toEqual([
      { root: ROOT, photos: 5 },
      { root: OTHER_ROOT, photos: 1 },
    ]);
    const plan = await plansOf('$scopeLower');
    expect(plan.filter((line) => line.startsWith('SCAN photos') || line.includes('CORRELATED'))).toEqual([]);
    expect(await must(store.listProxyCandidates(OTHER_ROOT))).toHaveLength(1);

    statements.length = 0;
    expect(await must(store.listRootPaths())).toEqual([ROOT, OTHER_ROOT]);
    expect(statements.some((statement) => statement.sql.includes('FROM photos'))).toBe(false);
  });
});
