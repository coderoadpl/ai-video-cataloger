import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CatalogFile, CatalogFolder } from '@core/domain/index.js';
import type { CatalogSearchFilters } from '@core/server/ports.js';

import { SqliteGlobalCatalogStore } from './global-catalog.js';
import { SqlitePhotosStore } from './photos-store.js';
import { observeSqliteQueries, sqlitePlanLines as planLines, type CapturedStatement } from './test-support/sqlite-queries.js';

const captured: { statements: CapturedStatement[] } = { statements: [] };

beforeEach(() => observeSqliteQueries(captured.statements));

const tempRoots: string[] = [];
const stores: (SqliteGlobalCatalogStore | SqlitePhotosStore)[] = [];

const tempHome = async (): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'avc-library-plan-'));
  tempRoots.push(home);
  return home;
};

afterEach(async () => {
  vi.restoreAllMocks();
  captured.statements.length = 0;
  for (const store of stores.splice(0).reverse()) await store.dispose();
  while (tempRoots.length > 0) {
    const home = tempRoots.pop();
    if (home !== undefined) await rm(home, { recursive: true, force: true });
  }
});

const folder: CatalogFolder = {
  folderId: '55555555-5555-4555-8555-555555555555',
  currentPath: '/media/plan',
  displayName: 'plan',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const fileOf = (index: number): CatalogFile => ({
  fingerprint: `fp-${String(index)}`,
  folderId: folder.folderId,
  fileName: `wakacje-${String(index)}.mp4`,
  size: 1024,
  durationS: 10,
  width: null,
  height: null,
  gpsLat: null,
  gpsLon: null,
  processedAt: '2026-01-02T00:00:00.000Z',
  analyzer: 'harness',
  model: 'harness-1',
  missingAt: null,
  capturedAt: '2026-01-02T00:00:00.000Z',
  capturedAtSource: null,
  gpsSource: null,
  gpsAccuracyM: null,
  gpsIntervalKind: null,
  gpsResolvedAt: null,
  place: null,
});

const EMPTY_FILTERS: CatalogSearchFilters = {
  tagTermSets: [],
  personIds: [],
  place: null,
  capturedFrom: null,
  capturedTo: null,
  hasGps: null,
  folderId: null,
  excludeFolderIds: [],
  excludeMissing: false,
  hidden: 'exclude',
};

const capturedMatching = (needles: readonly string[]): CapturedStatement => {
  const match = [...captured.statements].reverse().find((statement) =>
    needles.every((needle) => statement.sql.includes(needle)));
  if (match === undefined) throw new Error(`no captured statement containing ${needles.join(' + ')}`);
  return match;
};

describe('full-text collection queries', () => {
  it('drives the catalog match from the full-text index, never once per catalogued file', async () => {
    const home = await tempHome();
    const store = new SqliteGlobalCatalogStore({ homeDirectory: home });
    stores.push(store);
    await store.upsertFolder(folder);
    await store.withBatch(async () => {
      for (let index = 0; index < 30; index += 1) {
        const file = await store.upsertFile(fileOf(index));
        if (!file.ok) return file;
        const analysis = await store.upsertAnalysis({
          fingerprint: `fp-${String(index)}`,
          finalName: null,
          description: 'wakacje nad jeziorem',
          transcript: 'wakacje',
          language: 'pl',
          tags: ['wakacje'],
        });
        if (!analysis.ok) return analysis;
      }
      return { ok: true as const, value: undefined };
    });
    expect((await store.flush()).ok).toBe(true);

    captured.statements.length = 0;
    const searched = await store.search({
      match: 'wakacj*',
      rankingTerms: ['wakacj'],
      filters: EMPTY_FILTERS,
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
      after: null,
    });
    expect(searched.ok && searched.value.total).toBe(30);

    for (const needles of [['COUNT(*)', 'search_documents_fts MATCH'], ['ORDER BY', 'search_documents_fts MATCH']]) {
      const plan = await planLines(store.databasePath(), capturedMatching(needles));
      expect(plan[0]?.startsWith('SCAN search_documents_fts')).toBe(true);
    }
  });

  it('drives the photo match from the full-text index, never once per catalogued photo', async () => {
    const home = await tempHome();
    const store = new SqlitePhotosStore({ homeDirectory: home });
    stores.push(store);
    expect((await store.upsertFolder({
      folderId: 'path-plan0001',
      currentPath: '/media/plan',
      displayName: 'plan',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      defaultConfigId: null,
    })).ok).toBe(true);
    expect((await store.upsertAnalysisConfig({
      configId: 'cfg_000000000001',
      descriptorJson: '{"analyzer":"harness"}',
      label: 'harness',
      now: '2026-01-01T00:00:00.000Z',
    })).ok).toBe(true);
    await store.withBatch(async () => {
      for (let index = 0; index < 30; index += 1) {
        const fingerprint = `ph_${index.toString(16).padStart(16, '0')}`;
        const photo = await store.upsertPhoto({
          fingerprint,
          folderId: 'path-plan0001',
          fileName: `wakacje-${String(index)}.jpg`,
          currentPath: `/media/plan/wakacje-${String(index)}.jpg`,
          ext: 'jpg',
          size: 2048,
          width: 4000,
          height: 3000,
          orientation: 1,
          cameraMake: null,
          cameraModel: null,
          lens: null,
          iso: null,
          fNumber: null,
          exposureTime: null,
          exifRating: null,
          capturedAt: '2026-01-02T00:00:00.000Z',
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
          discoveredAt: '2026-01-01T00:00:00.000Z',
          exifReadAt: null,
          proxyState: 'done',
          proxyWidth: null,
          proxyHeight: null,
          thumbState: 'done',
          missingAt: null,
          selectedConfigId: null,
        });
        if (!photo.ok) return photo;
        const analysis = await store.recordPhotoAnalysis({
          fingerprint,
          configId: 'cfg_000000000001',
          description: 'wakacje nad jeziorem',
          scene: 'outdoor',
          quality: 'good',
          language: 'pl',
          analyzer: 'harness',
          model: 'harness-1',
          batchSize: 1,
          usageJson: null,
          tags: ['wakacje'],
          createdAt: '2026-01-02T00:00:00.000Z',
        });
        if (!analysis.ok) return analysis;
      }
      return { ok: true as const, value: undefined };
    });
    expect((await store.flush()).ok).toBe(true);

    captured.statements.length = 0;
    const page = await store.collectionPage({
      match: 'wakacj*',
      rankingTerms: ['wakacj'],
      from: null,
      to: null,
      folderId: null,
      fingerprints: null,
      tagTermSets: [],
      excludeMissing: false,
      hidden: 'exclude',
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
      after: null,
    });
    expect(page.ok && page.value.total).toBe(30);

    for (const needles of [
      ['COUNT(*)', 'photo_search_documents_fts MATCH'],
      ['ORDER BY', 'photo_search_documents_fts MATCH'],
    ]) {
      const plan = await planLines(store.databasePath(), capturedMatching(needles));
      expect(plan[0]?.startsWith('SCAN photo_search_documents_fts')).toBe(true);
    }
  });

  it('counts video locations with COUNT instead of materializing visible files', async () => {
    const home = await tempHome();
    const store = new SqliteGlobalCatalogStore({ homeDirectory: home });
    stores.push(store);
    await store.upsertFolder(folder);
    await store.withBatch(async () => {
      for (let index = 0; index < 12; index += 1) {
        const file = await store.upsertFile(fileOf(index));
        if (!file.ok) return file;
      }
      return { ok: true as const, value: undefined };
    });
    expect((await store.flush()).ok).toBe(true);

    captured.statements.length = 0;
    const locations = await store.listLocations();
    expect(locations.ok && locations.value.totalFiles).toBe(12);

    expect(captured.statements.some((statement) =>
      statement.sql.trimStart().startsWith('SELECT COUNT(*)')
      && statement.sql.includes('FROM files')
      && statement.sql.includes('hidden_at IS NULL'))).toBe(true);
  });

  it('counts zero-limit relevance video searches without ranking or hydrating matches', async () => {
    const home = await tempHome();
    const store = new SqliteGlobalCatalogStore({ homeDirectory: home });
    stores.push(store);
    await store.upsertFolder(folder);
    await store.withBatch(async () => {
      for (let index = 0; index < 12; index += 1) {
        const file = await store.upsertFile(fileOf(index));
        if (!file.ok) return file;
        const analysis = await store.upsertAnalysis({
          fingerprint: `fp-${String(index)}`,
          finalName: null,
          description: 'wakacje nad jeziorem',
          transcript: 'wakacje',
          language: 'pl',
          tags: ['wakacje'],
        });
        if (!analysis.ok) return analysis;
      }
      return { ok: true as const, value: undefined };
    });
    expect((await store.flush()).ok).toBe(true);

    captured.statements.length = 0;
    const searched = await store.search({
      match: 'wakacj*',
      rankingTerms: ['wakacj'],
      filters: EMPTY_FILTERS,
      sort: 'relevance',
      limit: 0,
      offset: 0,
      after: null,
    });
    expect(searched).toMatchObject({ ok: true, value: { total: 12, rows: [] } });

    const matchSql = [...new Set(captured.statements
      .filter((statement) => statement.sql.includes('search_documents_fts MATCH'))
      .map((statement) => statement.sql))];
    expect(matchSql).toHaveLength(1);
    expect(matchSql[0]?.trimStart().startsWith('SELECT COUNT(*)')).toBe(true);
  });

  it('orders captured-date video pages from indexes for each visibility scope', async () => {
    const home = await tempHome();
    const store = new SqliteGlobalCatalogStore({ homeDirectory: home });
    stores.push(store);
    await store.upsertFolder(folder);
    await store.withBatch(async () => {
      for (let index = 0; index < 24; index += 1) {
        const file = await store.upsertFile(fileOf(index));
        if (!file.ok) return file;
        const analysis = await store.upsertAnalysis({
          fingerprint: `fp-${String(index)}`,
          finalName: null,
          description: 'indexed',
          transcript: 'indexed',
          language: 'pl',
          tags: ['indexed'],
        });
        if (!analysis.ok) return analysis;
      }
      return { ok: true as const, value: undefined };
    });
    expect((await store.setHidden(['fp-1', 'fp-3'], 1)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    for (const hidden of ['exclude', 'only', 'include'] as const) {
      captured.statements.length = 0;
      const searched = await store.search({
        match: null,
        rankingTerms: [],
        filters: { ...EMPTY_FILTERS, hidden },
        sort: 'captured_desc',
        limit: 6,
        offset: 0,
        after: null,
      });
      expect(searched.ok && searched.value.rows).toHaveLength(hidden === 'only' ? 2 : 6);
      const plan = await planLines(store.databasePath(), capturedMatching(['ORDER BY f.captured_at IS NULL']));
      expect(plan.some((line) => line.includes('TEMP B-TREE FOR ORDER BY'))).toBe(false);
      expect(plan.some((line) => line.includes('captured_desc'))).toBe(true);
    }
  });
});
