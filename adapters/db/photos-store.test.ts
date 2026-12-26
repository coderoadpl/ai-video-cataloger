import * as fs from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FACE_ENGINE_VERSION } from '@core/domain/index.js';
import {
  photosForget,
  type PhotoFolderRecord,
  type PhotoRecord,
  type PhotoRunRecord,
  type PhotoSightingRecord,
  type PhotosDeps,
} from '@core/server/index.js';

import {
  FakeExifPort,
  FakePhotoMediaPort,
  InMemoryAnalyzer,
  InMemoryConfig,
  InMemoryFileSystem,
  InMemoryJobs,
  InMemoryMedia,
} from '../../test/server/usecases/test-fakes.js';
import { scaledTimeout } from '../../test/helpers/gate-timeout.js';

import { SqlitePhotosStore, type PhotosAdapterOptions } from './photos-store.js';
import { PHOTOS_SCHEMA_VERSION } from './photos-schema.js';
import { SqliteClient, openReadOnlyDatabase } from './sqlite-client.js';
import { failCheckpoints } from './test-support/sqlite-queries.js';

const tempRoots: string[] = [];
const stores: SqlitePhotosStore[] = [];

const createStore = (options: PhotosAdapterOptions): SqlitePhotosStore => {
  const store = new SqlitePhotosStore(options);
  stores.push(store);
  return store;
};

const tempHome = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-photos-'));
  tempRoots.push(root);
  return root;
};

const fingerprintListParam = (params: Parameters<SqliteClient['exec']>[1]): unknown =>
  params != null && '$fingerprintList' in params ? params.$fingerprintList : undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0).reverse()) await store.dispose();
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

const folder: PhotoFolderRecord = {
  folderId: 'path-aaaaaaaa',
  currentPath: '/media/photos',
  displayName: 'photos',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
  defaultConfigId: null,
};

const photo = (overrides: Partial<PhotoRecord> = {}): PhotoRecord => ({
  fingerprint: 'ph_0000000000000001',
  folderId: folder.folderId,
  fileName: 'a.jpg',
  currentPath: '/media/photos/a.jpg',
  ext: 'jpg',
  size: 1024,
  width: 100,
  height: 100,
  orientation: 1,
  cameraMake: null,
  cameraModel: null,
  lens: null,
  iso: null,
  fNumber: null,
  exposureTime: null,
  exifRating: null,
  capturedAt: '2026-01-01T00:00:00.000Z',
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
  proxyState: 'pending',
  proxyWidth: null,
  proxyHeight: null,
  thumbState: 'pending',
  missingAt: null,
  hiddenAt: null,
  selectedConfigId: null,
  ...overrides,
});

const sighting = (overrides: Partial<PhotoSightingRecord> = {}): PhotoSightingRecord => ({
  fingerprint: 'ph_0000000000000001',
  currentPath: '/media/photos/a.jpg',
  folderId: folder.folderId,
  size: 1024,
  mtimeMs: 1000,
  lastSeenAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const run = (overrides: Partial<PhotoRunRecord> = {}): PhotoRunRecord => ({
  runId: 'photo-run-1',
  root: '/media/photos',
  stage: 'scan',
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: null,
  filesTotal: 1,
  filesDone: 0,
  filesSkipped: 0,
  filesFailed: 0,
  lastActivityAt: '2026-01-01T00:00:00.000Z',
  batchJson: null,
  ...overrides,
});

describe('SqlitePhotosStore', () => {
  it('declares every index required for query planning at 50k rows', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const client = openReadOnlyDatabase(store.databasePath());
    const rows = client.exec("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_photo%' ORDER BY name")[0]?.values ?? [];
    client.close();

    expect(rows.map((row) => row[0])).toEqual([
      'idx_photo_analyses_config',
      'idx_photo_face_index_engine',
      'idx_photo_file_tags_tag_fp',
      'idx_photo_paths_folder',
      'idx_photo_paths_path',
      'idx_photo_pet_index_engine',
      'idx_photos_captured_at',
      'idx_photos_collection_all_captured_desc',
      'idx_photos_collection_hidden_captured_desc',
      'idx_photos_collection_only_hidden_captured_desc',
      'idx_photos_collection_visible_captured_asc',
      'idx_photos_collection_visible_captured_desc',
      'idx_photos_collection_visible_name_asc',
      'idx_photos_current_path',
      'idx_photos_folder',
      'idx_photos_gps_visible',
      'idx_photos_hidden_fingerprint',
      'idx_photos_proxy_state_path',
    ]);
  });

  it('reads a missing database without the write lock and switches to the live database on its first write', async () => {
    const home = await tempHome();
    const reader = createStore({ homeDirectory: home, processName: 'cli', isProcessAlive: () => true });
    const lockPath = path.join(path.dirname(reader.databasePath()), 'catalog.lock');
    await mkdir(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid + 1,
      processName: 'gui',
      startedAt: '2026-01-01T00:00:00.000Z',
      hostname: hostname(),
    }));

    expect(await reader.getFolder(folder.folderId)).toEqual({ ok: true, value: null });
    expect(await reader.upsertFolder(folder)).toMatchObject({ ok: false, error: { code: 'catalog_locked' } });
    expect(fs.readdirSync(path.dirname(lockPath))).toEqual(['catalog.lock']);
    await rm(lockPath);

    const writer = createStore({ homeDirectory: home, processName: 'gui' });
    expect((await writer.upsertFolder(folder)).ok).toBe(true);
    expect(await reader.getFolder(folder.folderId)).toEqual({ ok: true, value: folder });
    expect((await writer.flush()).ok).toBe(true);
    expect((await reader.upsertPhoto(photo())).ok).toBe(true);
    expect(await writer.getPhoto(photo().fingerprint)).toEqual({ ok: true, value: photo() });
  });

  it('serves a privately migrated view and rolls back all migration steps if opening for a write fails', async () => {
    const home = await tempHome();
    const writer = createStore({ homeDirectory: home, processName: 'gui' });
    expect((await writer.upsertFolder(folder)).ok).toBe(true);
    expect((await writer.upsertPhoto(photo())).ok).toBe(true);
    expect((await writer.dispose()).ok).toBe(true);
    const dbPath = writer.databasePath();
    const legacy = new SqliteClient(dbPath, false);
    try {
      legacy.run('DROP INDEX idx_photos_current_path; DROP INDEX idx_photos_proxy_state_path; UPDATE schema_meta SET version = 1');
    } finally {
      legacy.close();
    }

    const reader = createStore({ homeDirectory: home, processName: 'cli' });
    expect(await reader.getPhoto(photo().fingerprint)).toEqual({ ok: true, value: photo() });
    const expectLegacySchema = (): void => {
      const client = openReadOnlyDatabase(dbPath);
      try {
        expect(client.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[1]]);
        expect(client.exec("SELECT name FROM sqlite_master WHERE name = 'idx_photos_current_path'")).toEqual([]);
      } finally {
        client.close();
      }
    };
    expectLegacySchema();

    const run = SqliteClient.prototype.run;
    const migrationFault = vi.spyOn(SqliteClient.prototype, 'run').mockImplementation(function (this: SqliteClient, ...args) {
      if (args[0] === 'DELETE FROM schema_meta') throw new Error('Injected late migration failure');
      return run.apply(this, args);
    });
    try {
      expect(await reader.upsertSighting(sighting())).toMatchObject({ ok: false, error: { code: 'internal' } });
      expectLegacySchema();
    } finally {
      migrationFault.mockRestore();
    }
    expect((await reader.upsertSighting(sighting())).ok).toBe(true);
    expect((await reader.dispose()).ok).toBe(true);
    const migrated = openReadOnlyDatabase(dbPath);
    try {
      expect(migrated.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[PHOTOS_SCHEMA_VERSION]]);
    } finally {
      migrated.close();
    }
  });

  it('migrates a version 1 database to the current schema without touching its rows', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.upsertPhoto(photo())).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const downgraded = new SqliteClient(store.databasePath(), false);
    downgraded.run('DROP INDEX idx_photos_current_path');
    downgraded.run('DROP INDEX idx_photos_proxy_state_path');
    downgraded.run('CREATE INDEX idx_photos_proxy_state ON photos(proxy_state)');
    downgraded.run('DELETE FROM schema_meta');
    downgraded.run('INSERT INTO schema_meta (version) VALUES (1)');
    downgraded.close();

    const reopened = createStore({ homeDirectory: home });
    const migratedPhoto = await reopened.getPhoto(photo().fingerprint);
    expect(migratedPhoto.ok && migratedPhoto.value?.currentPath).toBe(photo().currentPath);
    expect((await reopened.upsertSighting(sighting())).ok).toBe(true);
    expect((await reopened.flush()).ok).toBe(true);

    const client = openReadOnlyDatabase(reopened.databasePath());
    const indexes = client.exec("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_photos%' ORDER BY name")[0]?.values ?? [];
    const version = client.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    client.close();

    expect(indexes.map((row) => row[0])).toEqual([
      'idx_photos_captured_at',
      'idx_photos_collection_all_captured_desc',
      'idx_photos_collection_hidden_captured_desc',
      'idx_photos_collection_only_hidden_captured_desc',
      'idx_photos_collection_visible_captured_asc',
      'idx_photos_collection_visible_captured_desc',
      'idx_photos_collection_visible_name_asc',
      'idx_photos_current_path',
      'idx_photos_folder',
      'idx_photos_gps_visible',
      'idx_photos_hidden_fingerprint',
      'idx_photos_proxy_state_path',
    ]);
    expect(version).toBe(PHOTOS_SCHEMA_VERSION);
  });

  it('migrates recoverable non-ASCII photo tags and dedupes collisions without losing file links', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ tags: ['jezowak'] }));
    await store.flush();

    const seeded = new SqliteClient(store.databasePath(), false);
    seeded.run("INSERT INTO photo_tags (name) VALUES ('jeżowak'), ('gałęzie')");
    seeded.run(`INSERT INTO photo_file_tags (fingerprint, config_id, tag_id)
      SELECT ?, config_id, (SELECT tag_id FROM photo_tags WHERE name = 'jeżowak')
      FROM photo_file_tags WHERE fingerprint = ? LIMIT 1`, [photo().fingerprint, photo().fingerprint]);
    seeded.run(`INSERT INTO photo_file_tags (fingerprint, config_id, tag_id)
      SELECT ?, config_id, (SELECT tag_id FROM photo_tags WHERE name = 'gałęzie')
      FROM photo_file_tags WHERE fingerprint = ? LIMIT 1`, [photo().fingerprint, photo().fingerprint]);
    seeded.run("INSERT INTO photo_tag_aliases (alias, tag_id) VALUES ('urchin', (SELECT tag_id FROM photo_tags WHERE name = 'jeżowak'))");
    seeded.run('UPDATE schema_meta SET version = 4');
    seeded.close();

    const reopened = createStore({ homeDirectory: home });
    const config = await reopened.upsertAnalysisConfig({
      configId: 'cfg_aaaaaaaaaaaa',
      descriptorJson: '{}',
      label: 'A',
      now: '2026-01-02T00:00:00.000Z',
    });
    expect(config.ok ? '' : config.error.message).toBe('');
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const tags = migrated.exec('SELECT name FROM photo_tags ORDER BY name')[0]?.values ?? [];
    const links = migrated.exec('SELECT COUNT(*) FROM photo_file_tags WHERE fingerprint = ?', [photo().fingerprint])[0]?.values[0]?.[0];
    const aliasTarget = migrated.exec(`SELECT t.name FROM photo_tag_aliases a JOIN photo_tags t ON t.tag_id = a.tag_id WHERE a.alias = 'urchin'`)[0]?.values[0]?.[0];
    const searchTags = migrated.exec('SELECT tags_text FROM photo_search_documents WHERE fingerprint = ?', [photo().fingerprint])[0]?.values[0]?.[0];
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    migrated.close();

    expect(version).toBe(PHOTOS_SCHEMA_VERSION);
    expect(tags).toEqual([['galezie'], ['jezowak']]);
    expect(links).toBe(2);
    expect(aliasTarget).toBe('jezowak');
    expect(searchTags).toBe('galezie\njezowak');
  });

  it('clears imported completion state in v6 so a completed photo becomes a candidate again', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ proxyState: 'done', proxyWidth: 1280, proxyHeight: 720 }));
    await store.upsertSighting(sighting());
    await store.completePhotoFaceIndex(photo().fingerprint, FACE_ENGINE_VERSION, 'face');
    await store.flush();
    await store.dispose();

    const seeded = new SqliteClient(store.databasePath(), false);
    seeded.run('UPDATE schema_meta SET version = 5');
    seeded.close();

    const reopened = createStore({ homeDirectory: home });
    const candidates = await reopened.listPhotoFaceIndexCandidates(folder.currentPath, 'face');
    expect(candidates.ok).toBe(true);
    if (!candidates.ok) throw new Error(candidates.error.message);
    expect(candidates.value).toEqual({
      inScope: 1,
      candidates: [{
        fingerprint: photo().fingerprint,
        currentPath: photo().currentPath,
        previousEngineVersion: null,
      }],
    });
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const stateRows = migrated.exec('SELECT * FROM photo_face_index_state')[0]?.values ?? [];
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    migrated.close();
    expect(stateRows).toEqual([]);
    expect(version).toBe(PHOTOS_SCHEMA_VERSION);
  });

  it('exposes committed mid-batch work through WAL without checkpointing inside the batch', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const batched = await store.withBatch(async () => {
      const inserted = await store.upsertPhoto(photo());
      if (!inserted.ok) return inserted;
      const walPath = `${store.databasePath()}-wal`;
      const walSize = fs.statSync(walPath).size;
      expect(walSize).toBeGreaterThan(0);
      const checkpointed = await store.checkpoint();
      if (!checkpointed.ok) return checkpointed;
      expect(fs.statSync(walPath).size).toBe(walSize);

      const observer = createStore({ homeDirectory: home, processName: 'cli' });
      const seen = await observer.getPhoto(photo().fingerprint);
      expect(seen.ok && seen.value?.fingerprint).toBe(photo().fingerprint);

      const second = await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg' }));
      if (!second.ok) return second;
      return { ok: true, value: undefined } as const;
    });

    expect(batched.ok).toBe(true);
    const reopened = createStore({ homeDirectory: home });
    const both = await reopened.listPhotosPage({ root: null, offset: 0, limit: 10 });
    expect(both.ok && both.value.total).toBe(2);
  });

  it('round-trips folders, photos and sightings', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });

    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.upsertPhoto(photo())).ok).toBe(true);
    expect((await store.upsertSighting(sighting())).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);

    const reopened = createStore({ homeDirectory: home });
    const gotFolder = await reopened.getFolder(folder.folderId);
    const gotPhoto = await reopened.getPhoto(photo().fingerprint);
    const gotSighting = await reopened.getSightingByPath('/media/photos/a.jpg');
    const sightings = await reopened.listSightings(photo().fingerprint);
    const underRoot = await reopened.listSightingsUnderRoot('/media/photos');

    expect(gotFolder.ok && gotFolder.value).toEqual(folder);
    expect(gotPhoto.ok && gotPhoto.value).toEqual(photo());
    expect(gotSighting.ok && gotSighting.value).toEqual(sighting());
    expect(sightings.ok && sightings.value).toEqual([sighting()]);
    expect(underRoot.ok && underRoot.value).toEqual([sighting()]);

    expect((await reopened.deleteSighting(photo().fingerprint, '/media/photos/a.jpg')).ok).toBe(true);
    const afterDelete = await reopened.listSightings(photo().fingerprint);
    expect(afterDelete.ok && afterDelete.value).toEqual([]);
  });

  it('keeps the main photos file in place during nested batches and checkpoints once at the end', async () => {
    const home = await tempHome();
    const onPersist = vi.fn();
    const store = createStore({ homeDirectory: home, onPersist });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);
    onPersist.mockClear();
    const mainFile = (): { ino: number; size: number } => {
      const { ino, size } = fs.statSync(store.databasePath());
      return { ino, size };
    };
    const beforeBatch = mainFile();

    const result = await store.withBatch(async () => {
      const first = await store.upsertFolder(folder);
      if (!first.ok) return first;
      expect(mainFile()).toEqual(beforeBatch);
      const second = await store.withBatch(() => store.upsertPhoto(photo()));
      if (!second.ok) return second;
      expect(mainFile()).toEqual(beforeBatch);
      const third = await store.upsertSighting(sighting());
      expect(mainFile()).toEqual(beforeBatch);
      expect(onPersist).not.toHaveBeenCalled();
      return third;
    });

    expect(result.ok).toBe(true);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(mainFile().ino).toBe(beforeBatch.ino);
    expect(fs.statSync(`${store.databasePath()}-wal`).size).toBe(0);
    expect((await store.dispose()).ok).toBe(true);
    expect(fs.readdirSync(path.dirname(store.databasePath()))).toEqual(['photos.db']);
    const reopened = createStore({ homeDirectory: home, processName: 'cli' });
    expect(await reopened.getPhoto(photo().fingerprint)).toMatchObject({ ok: true, value: photo() });
    expect(await reopened.listSightings(photo().fingerprint)).toMatchObject({ ok: true, value: [sighting()] });
  });

  it('rolls back only the failing write even when it ends a batch', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    const blockedPhoto = photo({ fingerprint: 'ph_blocked', currentPath: '/media/photos/blocked.jpg' });
    const client = new SqliteClient(store.databasePath(), false);
    try {
      client.run(`CREATE TRIGGER reject_photo_index BEFORE INSERT ON photo_search_documents
        WHEN NEW.fingerprint = 'ph_blocked' BEGIN SELECT RAISE(FAIL, 'Injected photo index failure'); END`);
    } finally {
      client.close();
    }

    const result = await store.withBatch(async () => {
      const inserted = await store.upsertPhoto(photo());
      if (!inserted.ok) return inserted;
      return store.upsertPhoto(blockedPhoto);
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'internal', message: expect.stringContaining('Injected photo index failure') } });
    expect((await store.dispose()).ok).toBe(true);
    const reopened = createStore({ homeDirectory: home });
    expect(await reopened.getPhoto(photo().fingerprint)).toEqual({ ok: true, value: photo() });
    expect(await reopened.getPhoto(blockedPhoto.fingerprint)).toEqual({ ok: true, value: null });
    expect((await reopened.upsertSighting(sighting())).ok).toBe(true);
  });

  it('retries a busy checkpoint at the next cadence without marking durability degraded', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const onPersist = vi.fn();
    const store = createStore({ homeDirectory: await tempHome(), onPersist });
    expect((await store.upsertFolder(folder)).ok).toBe(true);
    const reader = openReadOnlyDatabase(store.databasePath());
    const exec = SqliteClient.prototype.exec;
    const checkpoints = vi.spyOn(SqliteClient.prototype, 'exec').mockImplementation(function (this: SqliteClient, ...args) {
      if (args[0] === 'PRAGMA wal_checkpoint(TRUNCATE)') this.run('PRAGMA busy_timeout = 0');
      return exec.apply(this, args);
    });
    try {
      reader.run('BEGIN');
      reader.exec('SELECT * FROM photo_folders');
      expect((await store.upsertPhoto(photo())).ok).toBe(true);
      expect((await store.flush()).ok).toBe(true);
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
    await store.upsertPhoto(photo());

    for (let index = 0; index < 26; index += 1) {
      const result = await store.upsertSighting(sighting({ currentPath: `/media/photos/${String(index)}.jpg` }));
      expect(result.ok).toBe(true);
    }

    expect(persistCount).toBe(0);
    const walPath = `${store.databasePath()}-wal`;
    expect(fs.statSync(walPath).size).toBeGreaterThan(0);
    const reopened = createStore({ homeDirectory: home, processName: 'cli' });
    const counts = await reopened.counts(null);
    expect(counts.ok && counts.value.paths).toBe(26);
    expect((await store.flush()).ok).toBe(true);
    expect(fs.statSync(walPath).size).toBe(0);
  });

  it('auto-flushes after enough writes and elapsed time', async () => {
    const home = await tempHome();
    let nowMs = 1_000;
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => nowMs, onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    for (let index = 0; index < 23; index += 1) {
      const result = await store.upsertSighting(sighting({ currentPath: `/media/photos/${String(index)}.jpg` }));
      expect(result.ok).toBe(true);
    }
    nowMs = 31_000;
    const result = await store.upsertSighting(sighting({ currentPath: '/media/photos/23.jpg' }));
    expect(result.ok).toBe(true);

    expect(persistCount).toBe(1);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts(null);
    expect(counts.ok && counts.value.paths).toBe(24);
  });

  it('auto-flushes from wall-clock time without another mutation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => Date.now(), onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    for (let index = 0; index < 23; index += 1) {
      const result = await store.upsertSighting(sighting({ currentPath: `/media/photos/idle-${String(index)}.jpg` }));
      expect(result.ok).toBe(true);
    }

    expect(persistCount).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(persistCount).toBe(1);
    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts(null);
    expect(counts.ok && counts.value.paths).toBe(23);
  });

  it('keeps committed photo writes after a failed timer checkpoint and retries it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const home = await tempHome();
    let persistCount = 0;
    const store = createStore({ homeDirectory: home, nowMs: () => Date.now(), onPersist: () => { persistCount += 1; } });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    for (let index = 0; index < 23; index += 1) {
      await store.upsertSighting(sighting({ currentPath: `/media/photos/retry-${String(index)}.jpg` }));
    }
    const blockedCheckpoint = failCheckpoints();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(persistCount).toBe(0);
    expect(store.durabilityStatus()).toEqual({
      degraded: true,
      pendingWrites: true,
      lastErrorCode: 'internal',
    });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('internal'), expect.any(String));

    blockedCheckpoint.mockRestore();
    expect(await store.flush()).toEqual({ ok: true, value: undefined });

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts(null);
    expect(counts.ok && counts.value.paths).toBe(23);
    expect(store.durabilityStatus()).toEqual({
      degraded: false,
      pendingWrites: false,
      lastErrorCode: null,
    });
  });

  it('keeps holding the catalog lock while a failed photos checkpoint leaves committed writes pending in the WAL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const home = await tempHome();
    const store = createStore({ homeDirectory: home, processName: 'cli', nowMs: () => Date.now() });
    const lockPath = path.join(home, '.ai-video-cataloger', 'catalog.lock');
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    for (let index = 0; index < 23; index += 1) {
      await store.upsertSighting(sighting({ currentPath: `/media/photos/lock-${String(index)}.jpg` }));
    }
    const blockedCheckpoint = failCheckpoints();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(store.durabilityStatus().pendingWrites).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(true);

    blockedCheckpoint.mockRestore();
    expect(await store.flush()).toEqual({ ok: true, value: undefined });

    expect(fs.existsSync(lockPath)).toBe(false);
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
    await store.upsertPhoto(photo());
    await store.upsertSighting(sighting());
    expect((await store.flush()).ok).toBe(true);
    expect(persistCount).toBe(1);

    const reopened = createStore({ homeDirectory: home });
    const counts = await reopened.counts(null);
    expect(counts.ok && counts.value.paths).toBe(1);
  });

  it('deletes a photo and every dependent row in order', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertSighting(sighting());
    await store.flush();

    const deleted = await store.deletePhoto(photo().fingerprint);
    expect(deleted.ok).toBe(true);

    const gotPhoto = await store.getPhoto(photo().fingerprint);
    const sightings = await store.listSightings(photo().fingerprint);
    expect(gotPhoto.ok && gotPhoto.value).toBeNull();
    expect(sightings.ok && sightings.value).toEqual([]);
  });

  it('counts photos, paths and duplicates, scoped to a root with a sibling-prefix guard', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertSighting(sighting());
    await store.upsertSighting(sighting({ currentPath: '/media/photos/copy-of-a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photoscope/b.jpg' }));
    await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photoscope/b.jpg' }));

    const overall = await store.counts(null);
    const scoped = await store.counts('/media/photos');

    expect(overall.ok && overall.value).toEqual({
      photos: 2,
      paths: 3,
      exifRead: 0,
      exifFailed: 2,
      missing: 0,
      duplicates: 1,
      proxied: 0,
      proxyFailed: 0,
      analysed: 0,
      facesIndexed: 0,
    });
    expect(scoped.ok && scoped.value).toEqual({
      photos: 1,
      paths: 2,
      exifRead: 0,
      exifFailed: 1,
      missing: 0,
      duplicates: 1,
      proxied: 0,
      proxyFailed: 0,
      analysed: 0,
      facesIndexed: 0,
    });
  });

  it('counts proxied and proxy-failed photos', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ proxyState: 'done' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', proxyState: 'failed' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photos/c.jpg', proxyState: 'pending' }));

    const counts = await store.counts(null);
    expect(counts.ok && counts.value).toMatchObject({ proxied: 1, proxyFailed: 1 });
  });

  describe('photo face index state', () => {
    const seedProxied = async (store: SqlitePhotosStore): Promise<void> => {
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ proxyState: 'done' }));
      await store.upsertSighting(sighting());
      await store.upsertPhoto(photo({
        fingerprint: 'ph_0000000000000002',
        currentPath: '/media/photos/b.jpg',
        proxyState: 'done',
      }));
      await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg' }));
    };

    it('lists every proxied photo under the root as a candidate and counts it in scope', async () => {
      const store = createStore({ homeDirectory: await tempHome() });
      await seedProxied(store);
      await store.upsertPhoto(photo({
        fingerprint: 'ph_0000000000000003',
        currentPath: '/media/photos/c.jpg',
        proxyState: 'pending',
      }));
      await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photos/c.jpg' }));
      await store.upsertPhoto(photo({
        fingerprint: 'ph_0000000000000004',
        currentPath: '/media/photos/d.jpg',
        proxyState: 'done',
        missingAt: 1767225600000,
      }));
      await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000004', currentPath: '/media/photos/d.jpg' }));

      const listed = await store.listPhotoFaceIndexCandidates('/media/photos', 'face');
      expect(listed.ok && listed.value).toEqual({
        inScope: 2,
        candidates: [
          { fingerprint: 'ph_0000000000000001', currentPath: '/media/photos/a.jpg', previousEngineVersion: null },
          { fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', previousEngineVersion: null },
        ],
      });
    });

    it('scopes candidates to the root without matching a sibling prefix', async () => {
      const store = createStore({ homeDirectory: await tempHome() });
      await seedProxied(store);
      await store.upsertPhoto(photo({
        fingerprint: 'ph_0000000000000009',
        currentPath: '/media/photoscope/e.jpg',
        proxyState: 'done',
      }));
      await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000009', currentPath: '/media/photoscope/e.jpg' }));

      const listed = await store.listPhotoFaceIndexCandidates('/media/photos', 'face');
      expect(listed.ok && listed.value.candidates.map((candidate) => candidate.fingerprint))
        .toEqual(['ph_0000000000000001', 'ph_0000000000000002']);
    });

    it('drops a photo completed at the current engine version and keeps a stale one', async () => {
      const store = createStore({ homeDirectory: await tempHome() });
      await seedProxied(store);
      expect((await store.completePhotoFaceIndex('ph_0000000000000001', FACE_ENGINE_VERSION, 'face')).ok).toBe(true);
      expect((await store.completePhotoFaceIndex('ph_0000000000000002', FACE_ENGINE_VERSION - 1, 'face')).ok).toBe(true);

      const listed = await store.listPhotoFaceIndexCandidates('/media/photos', 'face');
      expect(listed.ok && listed.value).toEqual({
        inScope: 2,
        candidates: [
          {
            fingerprint: 'ph_0000000000000002',
            currentPath: '/media/photos/b.jpg',
            previousEngineVersion: FACE_ENGINE_VERSION - 1,
          },
        ],
      });

      const counts = await store.counts('/media/photos');
      expect(counts.ok && counts.value).toMatchObject({ facesIndexed: 1 });
      const stale = await store.countStalePhotoFaceIndexFiles(FACE_ENGINE_VERSION, 'face');
      expect(stale).toEqual({ ok: true, value: 1 });
    });

    it('re-completing a photo overwrites its engine version instead of inserting a second row', async () => {
      const store = createStore({ homeDirectory: await tempHome() });
      await seedProxied(store);
      await store.completePhotoFaceIndex('ph_0000000000000001', FACE_ENGINE_VERSION - 1, 'face');
      await store.completePhotoFaceIndex('ph_0000000000000001', FACE_ENGINE_VERSION, 'face');
      expect((await store.flush()).ok).toBe(true);

      const client = openReadOnlyDatabase(store.databasePath());
      const rows = client.exec('SELECT fingerprint, engine_version FROM photo_face_index_state')[0]?.values ?? [];
      client.close();
      expect(rows).toEqual([['ph_0000000000000001', FACE_ENGINE_VERSION]]);
    });

    it('forgets the face index state when the photo row is deleted', async () => {
      const store = createStore({ homeDirectory: await tempHome() });
      await seedProxied(store);
      await store.completePhotoFaceIndex('ph_0000000000000001', FACE_ENGINE_VERSION, 'face');
      expect((await store.deletePhoto('ph_0000000000000001')).ok).toBe(true);

      const counts = await store.counts(null);
      expect(counts.ok && counts.value).toMatchObject({ facesIndexed: 0 });
    });
  });

  it('listProxyCandidates reports every present photo with its artifact state, and excludes missing photos', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ proxyState: 'done', thumbState: 'done' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', proxyState: 'pending' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photos/c.jpg', proxyState: 'pending', missingAt: 999 }));

    const candidates = await store.listProxyCandidates('/media/photos');

    expect(candidates.ok && candidates.value.map((candidate) => ({
      fingerprint: candidate.fingerprint,
      proxyState: candidate.proxyState,
      thumbState: candidate.thumbState,
    }))).toEqual([
      { fingerprint: 'ph_0000000000000001', proxyState: 'done', thumbState: 'done' },
      { fingerprint: 'ph_0000000000000002', proxyState: 'pending', thumbState: 'pending' },
    ]);
  });

  it('listProxyCandidates picks the newest sighting under the root when the owner path lies elsewhere', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ currentPath: '/elsewhere/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a.jpg', lastSeenAt: '2026-01-02T00:00:00.000Z' }));

    const candidates = await store.listProxyCandidates('/media/photos');
    expect(candidates.ok && candidates.value).toEqual([
      {
        fingerprint: 'ph_0000000000000001',
        sourcePath: '/media/photos/a.jpg',
        ext: 'jpg',
        proxyState: 'pending',
        thumbState: 'pending',
      },
    ]);
  });

  it('setProxyOutcome round-trips proxy and thumb state', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo());

    const updated = await store.setProxyOutcome({
      fingerprint: photo().fingerprint,
      proxyState: 'done',
      proxyWidth: 1280,
      proxyHeight: 720,
      thumbState: 'done',
    });
    expect(updated.ok).toBe(true);

    const got = await store.getPhoto(photo().fingerprint);
    expect(got.ok && got.value).toMatchObject({ proxyState: 'done', proxyWidth: 1280, proxyHeight: 720, thumbState: 'done' });
  });

  it('listRoots reports the most recent run per root with scoped counts', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ currentPath: '/media/photos/a.jpg' }));
    await store.startPhotoRun(run({ root: '/media/photos', startedAt: '2026-01-01T00:00:00.000Z' }));
    await store.startPhotoRun(run({ runId: 'photo-run-2', root: '/media/photos', startedAt: '2026-01-02T00:00:00.000Z' }));

    const roots = await store.listRoots();
    expect(roots.ok && roots.value).toEqual([
      { root: '/media/photos', photos: 1, missing: 0, lastScanAt: '2026-01-02T00:00:00.000Z' },
    ]);
  });

  it('removes a forgotten scan root from real-store reveal authorization', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const memoryFs = new InMemoryFileSystem('/media');
    const deps: PhotosDeps = {
      photos: store,
      fs: memoryFs,
      exif: new FakeExifPort(),
      jobs: new InMemoryJobs(),
      photoMedia: new FakePhotoMediaPort(memoryFs),
      media: new InMemoryMedia(memoryFs),
      config: new InMemoryConfig(),
      analyzer: new InMemoryAnalyzer(),
    };
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertSighting(sighting());
    await store.startPhotoRun(run());
    const photoRootPaths = async (): Promise<string[]> => {
      const roots = await store.listRoots();
      return roots.ok ? roots.value.map((entry) => entry.root) : [];
    };

    expect(await photoRootPaths()).toContain('/media/photos');
    expect(await photosForget(deps, { root: '/media/photos' })).toMatchObject({ ok: true });
    expect(await photoRootPaths()).not.toContain('/media/photos');
  });

  it('listPhotosPage orders by captured_at DESC with a fingerprint tiebreak and applies stable offsets', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', currentPath: '/media/photos/a.jpg', capturedAt: '2026-01-01T00:00:00.000Z' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', capturedAt: '2026-01-02T00:00:00.000Z' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photos/c.jpg', capturedAt: '2026-01-02T00:00:00.000Z' }));

    const page1 = await store.listPhotosPage({ root: null, offset: 0, limit: 2 });
    expect(page1.ok && page1.value.total).toBe(3);
    expect(page1.ok && page1.value.items.map((item) => item.fingerprint)).toEqual(['ph_0000000000000002', 'ph_0000000000000003']);

    const page2 = await store.listPhotosPage({ root: null, offset: 2, limit: 2 });
    expect(page2.ok && page2.value.items.map((item) => item.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('listPhotosPage root scoping admits /a/b/x.jpg and excludes the sibling-prefix folder /a/bc/x.jpg', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', currentPath: '/a/b/x.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/a/bc/x.jpg' }));

    const page = await store.listPhotosPage({ root: '/a/b', offset: 0, limit: 10 });
    expect(page.ok && page.value.items.map((item) => item.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('listFolderTree aggregates photo and analysed counts per exact folder directory', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const tripFolder: PhotoFolderRecord = { ...folder, folderId: 'path-bbbbbbbb', currentPath: '/media/photos/trip', displayName: 'trip' };
    await store.upsertFolder(folder);
    await store.upsertFolder(tripFolder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', currentPath: '/media/photos/a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', folderId: tripFolder.folderId, currentPath: '/media/photos/trip/b.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', folderId: tripFolder.folderId, currentPath: '/media/photos/trip/c.jpg' }));

    const tree = await store.listFolderTree();
    expect(tree.ok && tree.value).toEqual([
      { folderId: folder.folderId, currentPath: '/media/photos', photoCount: 1, analysedCount: 0 },
      { folderId: tripFolder.folderId, currentPath: '/media/photos/trip', photoCount: 2, analysedCount: 0 },
    ]);
  });

  it('listFolderTree and listPhotosInFolder count distinct fingerprints from sightings rather than paths', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const ownerFolder: PhotoFolderRecord = { ...folder, folderId: 'path-bbbbbbbb', currentPath: '/elsewhere', displayName: 'elsewhere' };
    await store.upsertFolder(folder);
    await store.upsertFolder(ownerFolder);
    await store.upsertPhoto(photo({ folderId: ownerFolder.folderId, currentPath: '/elsewhere/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a-copy.jpg' }));

    const tree = await store.listFolderTree();
    expect(tree.ok && tree.value).toContainEqual({
      folderId: folder.folderId,
      currentPath: '/media/photos',
      photoCount: 1,
      analysedCount: 0,
    });

    const items = await store.listPhotosInFolder(folder.folderId);
    expect(items.ok && items.value.map((item) => item.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('keeps cross-folder membership coherent between the tree and collection identity totals', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const ownerFolder: PhotoFolderRecord = { ...folder, folderId: 'path-bbbbbbbb', currentPath: '/media/owner', displayName: 'owner' };
    await store.upsertFolder(folder);
    await store.upsertFolder(ownerFolder);
    await store.upsertPhoto(photo({ folderId: ownerFolder.folderId, currentPath: '/media/owner/a.jpg' }));
    await store.upsertSighting(sighting({ folderId: ownerFolder.folderId, currentPath: '/media/owner/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a-copy.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput());

    const tree = await store.listFolderTree();
    const filtered = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: folder.folderId,
      fingerprints: null,
      tagTermSets: [], excludeMissing: false, sort: 'name_asc', limit: 50, offset: 0,
    });
    const unfiltered = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null,
      fingerprints: null,
      tagTermSets: [], excludeMissing: false, sort: 'name_asc', limit: 50, offset: 0,
    });

    expect(tree.ok && tree.value).toContainEqual({
      folderId: folder.folderId,
      currentPath: '/media/photos',
      photoCount: 1,
      analysedCount: 1,
    });
    expect(filtered.ok && filtered.value.total).toBe(1);
    expect(filtered.ok && filtered.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
    expect(unfiltered.ok && unfiltered.value.total).toBe(1);
  });

  it('listFolderTree omits a photo_folders row with no photos', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const emptyFolder: PhotoFolderRecord = { ...folder, folderId: 'path-cccccccc', currentPath: '/media/empty', displayName: 'empty' };
    await store.upsertFolder(folder);
    await store.upsertFolder(emptyFolder);
    await store.upsertPhoto(photo());

    const tree = await store.listFolderTree();
    expect(tree.ok && tree.value).toEqual([
      { folderId: folder.folderId, currentPath: '/media/photos', photoCount: 1, analysedCount: 0 },
    ]);
  });

  it('listPhotosInFolder returns only photos whose folder_id matches exactly, newest captured first', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const tripFolder: PhotoFolderRecord = { ...folder, folderId: 'path-bbbbbbbb', currentPath: '/media/photos/trip', displayName: 'trip' };
    await store.upsertFolder(folder);
    await store.upsertFolder(tripFolder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', currentPath: '/media/photos/a.jpg', capturedAt: '2026-01-01T00:00:00.000Z' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', folderId: tripFolder.folderId, currentPath: '/media/photos/trip/b.jpg', capturedAt: '2026-01-02T00:00:00.000Z' }));

    const rootItems = await store.listPhotosInFolder(folder.folderId);
    expect(rootItems.ok && rootItems.value.map((item) => item.fingerprint)).toEqual(['ph_0000000000000001']);

    const tripItems = await store.listPhotosInFolder(tripFolder.folderId);
    expect(tripItems.ok && tripItems.value.map((item) => item.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('listPhotosInFolder returns an empty list for an unknown folder id', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const items = await store.listPhotosInFolder('path-ffffffff');
    expect(items.ok && items.value).toEqual([]);
  });

  it('listPhotosPage includes a duplicate sighted under the root but owned elsewhere, with the sightings count', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ currentPath: '/elsewhere/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/elsewhere/a.jpg' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a.jpg' }));

    const page = await store.listPhotosPage({ root: '/media/photos', offset: 0, limit: 10 });
    expect(page.ok && page.value.items).toEqual([
      expect.objectContaining({ fingerprint: 'ph_0000000000000001', sightings: 2 }),
    ]);
  });

  it('listPhotosPage reports analysed and exifReadAt per item', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000001',
      currentPath: '/media/photos/a.jpg',
      exifReadAt: '2026-01-01T00:00:00.000Z',
    }));
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000002',
      currentPath: '/media/photos/b.jpg',
      exifReadAt: null,
    }));
    await store.recordPhotoAnalysis({
      fingerprint: 'ph_0000000000000001',
      configId: 'cfg_test',
      description: 'desc',
      scene: 'scene',
      quality: 'good',
      language: 'en',
      analyzer: 'test',
      model: null,
      batchSize: 1,
      usageJson: null,
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const page = await store.listPhotosPage({ root: null, offset: 0, limit: 10 });
    expect(page.ok && page.value.items).toEqual([
      expect.objectContaining({ fingerprint: 'ph_0000000000000001', analysed: true, exifReadAt: '2026-01-01T00:00:00.000Z' }),
      expect.objectContaining({ fingerprint: 'ph_0000000000000002', analysed: false, exifReadAt: null }),
    ]);
  });

  it('persists the latest analysis failure across reopen and clears it when the same variant succeeds', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ proxyState: 'done' }));
    await store.upsertSighting(sighting());

    const failed = await store.recordPhotoAnalysisFailure({
      fingerprint: photo().fingerprint,
      configId: 'cfg_aaaaaaaaaaaa',
      code: 'processing_error',
      message: 'Command failed: secret provider response',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(failed.ok).toBe(true);
    await store.flush();

    const reopened = createStore({ homeDirectory: home });
    const failedPage = await reopened.listPhotosPage({ root: null, offset: 0, limit: 10 });
    expect(failedPage.ok && failedPage.value.items[0]?.analysed).toBe(false);
    expect(failedPage.ok && failedPage.value.items[0]?.analysisError).toEqual({
      code: 'processing_error',
      message: 'Command failed: secret provider response',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    await reopened.recordPhotoAnalysis({
      fingerprint: photo().fingerprint,
      configId: 'cfg_aaaaaaaaaaaa',
      description: 'recovered',
      scene: 'other',
      quality: 'good',
      language: 'en',
      analyzer: 'local',
      model: 'gemma3:4b',
      batchSize: 1,
      usageJson: null,
      tags: [],
      createdAt: '2026-01-01T00:01:00.000Z',
    });
    const recoveredPage = await reopened.listPhotosPage({ root: null, offset: 0, limit: 10 });
    expect(recoveredPage.ok && recoveredPage.value.items[0]?.analysisError).toBeNull();
    expect(recoveredPage.ok && recoveredPage.value.items[0]?.analysed).toBe(true);
  });

  it('getPhotoDetail returns the photo and its sightings ordered by last-seen then path', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo());
    await store.upsertSighting(sighting({ currentPath: '/media/photos/a.jpg', lastSeenAt: '2026-01-01T00:00:00.000Z' }));
    await store.upsertSighting(sighting({ currentPath: '/media/photos/newer.jpg', lastSeenAt: '2026-01-02T00:00:00.000Z' }));

    const detail = await store.getPhotoDetail(photo().fingerprint);
    expect(detail.ok && detail.value?.sightings.map((item) => item.currentPath)).toEqual([
      '/media/photos/newer.jpg',
      '/media/photos/a.jpg',
    ]);

    const missing = await store.getPhotoDetail('ph_ffffffffffffffff');
    expect(missing.ok && missing.value).toBeNull();
  });

  it('keeps a missing photo visible in its owner root scope after its last sighting is gone', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertPhoto(photo({ currentPath: '/media/photos/a.jpg', missingAt: 1234 }));

    const scoped = await store.counts('/media/photos');

    expect(scoped.ok && scoped.value).toMatchObject({ photos: 1, paths: 0, missing: 1 });
  });

  it('starts and updates a photo run', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    expect((await store.startPhotoRun(run())).ok).toBe(true);
    expect((await store.updatePhotoRun(run({ filesDone: 1, finishedAt: '2026-01-01T00:01:00.000Z' }))).ok).toBe(true);
    expect((await store.flush()).ok).toBe(true);
  });

  it('refuses a photos database from a newer schema version', async () => {
    const home = await tempHome();
    const databasePath = path.join(home, '.ai-video-cataloger', 'photos.db');
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    const client = new SqliteClient(databasePath, false);
    client.run('CREATE TABLE schema_meta (version INTEGER PRIMARY KEY)');
    client.run('INSERT INTO schema_meta (version) VALUES (999)');
    client.close();

    const store = createStore({ homeDirectory: home });
    const result = await store.getFolder(folder.folderId);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('snapshot_incompatible');
  });

  it('listAnalysisCandidates excludes proxy-pending and missing photos, includes a sighting owned elsewhere, and honours force (P7)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ proxyState: 'done' }));
    await store.upsertSighting(sighting());
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', proxyState: 'pending' }));
    await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photoscope/c.jpg', proxyState: 'done' }));
    await store.upsertSighting(sighting({ fingerprint: 'ph_0000000000000003', currentPath: '/media/photos/copy-of-c.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000004', currentPath: '/media/photos/d.jpg', proxyState: 'done', missingAt: 1 }));

    const initial = await store.listAnalysisCandidates('/media/photos', 'cfg_test', false);
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    expect(initial.value.candidates.map((candidate) => candidate.fingerprint).sort()).toEqual([
      'ph_0000000000000001',
      'ph_0000000000000003',
    ]);
    expect(initial.value.alreadyAnalysed).toBe(0);

    const recorded = await store.recordPhotoAnalysis({
      fingerprint: 'ph_0000000000000001',
      configId: 'cfg_test',
      description: 'a red bicycle leaning against a brick wall',
      scene: 'urban',
      quality: 'good',
      language: 'en',
      analyzer: 'harness',
      model: 'claude-code',
      batchSize: 1,
      usageJson: null,
      tags: ['bicycle', 'brick-wall'],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(recorded.ok).toBe(true);

    const afterAnalysis = await store.listAnalysisCandidates('/media/photos', 'cfg_test', false);
    expect(afterAnalysis.ok).toBe(true);
    if (!afterAnalysis.ok) return;
    expect(afterAnalysis.value.candidates.map((candidate) => candidate.fingerprint)).toEqual(['ph_0000000000000003']);
    expect(afterAnalysis.value.alreadyAnalysed).toBe(1);

    const forced = await store.listAnalysisCandidates('/media/photos', 'cfg_test', true);
    expect(forced.ok).toBe(true);
    if (!forced.ok) return;
    expect(forced.value.candidates.map((candidate) => candidate.fingerprint).sort()).toEqual([
      'ph_0000000000000001',
      'ph_0000000000000003',
    ]);
    expect(forced.value.alreadyAnalysed).toBe(0);
  });

  it('recordPhotoAnalysis writes the row, resolves tags, syncs the fts search document, and counts.analysed reflects it (P7)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ proxyState: 'done' }));
    await store.upsertSighting(sighting());

    const upsertedConfig = await store.upsertAnalysisConfig({
      configId: 'cfg_test',
      descriptorJson: '{"kind":"photo"}',
      label: 'harness · claude-code · en',
      now: '2026-01-01T00:00:00.000Z',
    });
    expect(upsertedConfig.ok).toBe(true);

    const recorded = await store.recordPhotoAnalysis({
      fingerprint: photo().fingerprint,
      configId: 'cfg_test',
      description: 'a red bicycle leaning against a brick wall',
      scene: 'urban',
      quality: 'good',
      language: 'en',
      analyzer: 'harness',
      model: 'claude-code',
      batchSize: 1,
      usageJson: null,
      tags: ['bicycle', 'brick-wall'],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(recorded.ok).toBe(true);
    await store.flush();

    const counts = await store.counts(null);
    expect(counts.ok && counts.value.analysed).toBe(1);

    const client = openReadOnlyDatabase(store.databasePath());
    const analysisRow = client.exec('SELECT description, scene, quality, batch_size FROM photo_analyses WHERE fingerprint = ? AND config_id = ?', [photo().fingerprint, 'cfg_test']);
    expect(analysisRow[0]?.values[0]).toEqual(['a red bicycle leaning against a brick wall', 'urban', 'good', 1]);
    const tagRows = client.exec(
      `SELECT t.name FROM photo_file_tags ft JOIN photo_tags t ON t.tag_id = ft.tag_id
       WHERE ft.fingerprint = ? AND ft.config_id = ? ORDER BY t.name`,
      [photo().fingerprint, 'cfg_test'],
    );
    expect((tagRows[0]?.values ?? []).map((row) => row[0])).toEqual(['bicycle', 'brick-wall']);
    const ftsRows = client.exec(
      "SELECT file_name FROM photo_search_documents_fts WHERE photo_search_documents_fts MATCH 'bicycle'",
    );
    expect(ftsRows[0]?.values.length).toBeGreaterThan(0);
    client.close();
  });

  const analysisInput = (overrides: Partial<Parameters<SqlitePhotosStore['recordPhotoAnalysis']>[0]> = {}) => ({
    fingerprint: photo().fingerprint,
    configId: 'cfg_aaaaaaaaaaaa',
    description: 'a red bicycle leaning against a brick wall',
    scene: 'urban',
    quality: 'good',
    language: 'en',
    analyzer: 'harness',
    model: 'claude-code',
    batchSize: 1,
    usageJson: null,
    tags: ['bicycle', 'brick-wall'],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  it('adds nullable resolved-language columns and treats migrated analyses as satisfied', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ proxyState: 'done' }));
    await store.upsertSighting(sighting());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ resolvedOutputLanguage: 'en', resolvedTagLanguage: 'en' }));
    await store.flush();

    const downgraded = new SqliteClient(store.databasePath(), false);
    downgraded.run('ALTER TABLE photo_analyses DROP COLUMN resolved_output_language');
    downgraded.run('ALTER TABLE photo_analyses DROP COLUMN resolved_tag_language');
    downgraded.run('UPDATE schema_meta SET version = 2');
    downgraded.close();

    const reopened = createStore({ homeDirectory: home });
    const candidates = await reopened.listAnalysisCandidates('/media/photos', 'cfg_aaaaaaaaaaaa', false, {
      outputLanguage: 'pl', tagLanguage: 'pl', outputAuto: true, tagAuto: true,
    });
    expect(candidates.ok ? '' : candidates.error.message).toBe('');
    expect(candidates.ok && candidates.value).toEqual({ candidates: [], alreadyAnalysed: 1 });
    await reopened.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-02T00:00:00.000Z' });
    await reopened.flush();

    const migrated = openReadOnlyDatabase(reopened.databasePath());
    const row = migrated.exec('SELECT resolved_output_language, resolved_tag_language FROM photo_analyses')[0]?.values[0];
    const version = migrated.exec('SELECT version FROM schema_meta')[0]?.values[0]?.[0];
    migrated.close();
    expect(row).toEqual([null, null]);
    expect(version).toBe(PHOTOS_SCHEMA_VERSION);
  });

  it('searchPhotos finds an un-analysed photo by file name only, and matches an analysed photo by description and tag terms, with a mark-carrying snippet and place matches (P1)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/vacation-shot.jpg', fileName: 'vacation-shot.jpg' }));
    await store.upsertPhoto(photo({ placeName: 'Krakow', placeRegion: 'Malopolska', placeCountry: 'Poland' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'harness · claude-code · en', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput());

    const byFileName = await store.searchPhotos({ match: 'vacation*', rankingTerms: ['vacation'], limit: 50, offset: 0 });
    expect(byFileName.ok).toBe(true);
    if (byFileName.ok) expect(byFileName.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);

    const byDescription = await store.searchPhotos({ match: 'bicycle*', rankingTerms: ['bicycle'], limit: 50, offset: 0 });
    expect(byDescription.ok).toBe(true);
    if (byDescription.ok) {
      expect(byDescription.value.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
      expect(byDescription.value[0]?.snippet).toContain('<mark>');
      expect(byDescription.value[0]?.tags).toEqual(['bicycle', 'brick-wall']);
    }

    const byPlace = await store.searchPhotos({ match: 'krakow*', rankingTerms: ['krakow'], limit: 50, offset: 0 });
    expect(byPlace.ok).toBe(true);
    if (byPlace.ok) expect(byPlace.value.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
  });

  it('excludes hidden photos from default search, collection pages, and map locations', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000001',
      fileName: 'hidden.jpg',
      currentPath: '/media/photos/hidden.jpg',
      gpsLat: 52,
      gpsLon: 21,
    }));
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000002',
      fileName: 'visible.jpg',
      currentPath: '/media/photos/visible.jpg',
      gpsLat: 50,
      gpsLon: 19,
    }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001', description: 'hidden photo' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002', description: 'visible photo' }));
    expect(await store.setPhotosHidden(['ph_0000000000000001'], 1)).toMatchObject({ ok: true, value: { changed: 1, unchanged: 0 } });

    const defaultSearch = await store.searchPhotos({ match: 'photo*', rankingTerms: ['photo'], limit: 10, offset: 0 });
    const hiddenSearch = await store.searchPhotos({ match: 'photo*', rankingTerms: ['photo'], hidden: 'only', limit: 10, offset: 0 });
    const page = await store.collectionPage({
      match: null,
      rankingTerms: [],
      from: null,
      to: null,
      folderId: null,
      fingerprints: null,
      tagTermSets: [],
      excludeMissing: false,
      sort: 'captured_desc',
      limit: 10,
      offset: 0,
    });
    const locations = await store.listPhotoLocations();

    expect(defaultSearch.ok && defaultSearch.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
    expect(hiddenSearch.ok && hiddenSearch.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
    expect(page.ok && page.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
    expect(locations.ok && locations.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
    expect(await store.countHidden()).toMatchObject({ ok: true, value: 1 });
  });

  it('collectionPage browses newest-first with nulls-last, pushes total via COUNT(*), and applies limit/offset', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', capturedAt: '2026-01-03T00:00:00.000Z', fileName: 'c.jpg', currentPath: '/media/photos/c.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', capturedAt: null, fileName: 'a.jpg', currentPath: '/media/photos/a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000003', capturedAt: '2026-01-05T00:00:00.000Z', fileName: 'b.jpg', currentPath: '/media/photos/b.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000003' }));

    const page = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'captured_desc', limit: 2, offset: 0,
    });
    expect(page.ok && page.value.total).toBe(3);
    expect(page.ok && page.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000003', 'ph_0000000000000001']);

    const nextPage = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'captured_desc', limit: 2, offset: 2,
    });
    expect(nextPage.ok && nextPage.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('collectionPage restricts browse rows to a fingerprint allow list of any size', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const exec = vi.spyOn(SqliteClient.prototype, 'exec');
    await store.upsertFolder(folder);
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    const fingerprints = Array.from({ length: 160 }, (_unused, index) => `ph_${String(index).padStart(14, '0')}`);
    await store.withBatch(async () => {
      for (const [index, fingerprint] of fingerprints.entries()) {
        await store.upsertPhoto(photo({
          fingerprint,
          fileName: `p${String(index)}.jpg`,
          currentPath: `/media/photos/p${String(index)}.jpg`,
          capturedAt: `2026-01-01T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
        }));
        await store.recordPhotoAnalysis(analysisInput({ fingerprint }));
      }
      return { ok: true as const, value: undefined };
    });

    const browse = {
      match: null,
      rankingTerms: [],
      from: null,
      to: null,
      folderId: null,
      tagTermSets: [],
      excludeMissing: false,
      sort: 'name_asc' as const,
      limit: 500,
      offset: 0,
    };
    const selected = fingerprints.slice(0, 96);
    const allowed = await store.collectionPage({ ...browse, fingerprints: [...selected, ...selected, 'ph_ffffffffffffff'] });
    const none = await store.collectionPage({ ...browse, fingerprints: [] });
    const unrestricted = await store.collectionPage({ ...browse, fingerprints: null });
    const fingerprintQueries = exec.mock.calls.filter(([sql, params]) =>
      sql.includes('json_each($fingerprintList)') && fingerprintListParam(params) === JSON.stringify([...selected, 'ph_ffffffffffffff']),
    );

    expect(fingerprintQueries).toHaveLength(2);
    expect(allowed.ok && allowed.value.total).toBe(96);
    expect(allowed.ok && new Set(allowed.value.rows.map((row) => row.fingerprint))).toEqual(new Set(selected));
    expect(none.ok && none.value).toMatchObject({ total: 0, rows: [] });
    expect(unrestricted.ok && unrestricted.value.total).toBe(160);
    exec.mockRestore();
  }, scaledTimeout(5_000));

  it('collectionPage serves every keyset anchor the exact tail of the ordered page', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    const seeded = [
      { fingerprint: 'ph_000000000000k1', fileName: 'dup.jpg', capturedAt: '2026-01-01T00:00:00.000Z' },
      { fingerprint: 'ph_000000000000k2', fileName: 'dup.jpg', capturedAt: '2026-01-01T00:00:00.000Z' },
      { fingerprint: 'ph_000000000000k3', fileName: 'alpha.jpg', capturedAt: '2026-01-01T00:00:00.000Z' },
      { fingerprint: 'ph_000000000000k4', fileName: 'beta.jpg', capturedAt: null },
      { fingerprint: 'ph_000000000000k5', fileName: 'gamma.jpg', capturedAt: null },
      { fingerprint: 'ph_000000000000k6', fileName: 'delta.jpg', capturedAt: '2026-02-01T00:00:00.000Z' },
    ];
    for (const row of seeded) {
      await store.upsertPhoto(photo({
        fingerprint: row.fingerprint,
        fileName: row.fileName,
        capturedAt: row.capturedAt,
        currentPath: `/media/photos/${row.fingerprint}-${row.fileName}`,
      }));
      await store.recordPhotoAnalysis(analysisInput({ fingerprint: row.fingerprint, tags: ['drone'] }));
    }
    const browse = {
      match: null, rankingTerms: [], from: null, to: null, folderId: null,
      fingerprints: null, tagTermSets: [], excludeMissing: false, limit: 50, offset: 0,
    };

    for (const sort of ['captured_desc', 'captured_asc', 'name_asc'] as const) {
      const ordered = await store.collectionPage({ ...browse, sort });
      expect(ordered.ok).toBe(true);
      if (!ordered.ok) return;
      expect(ordered.value.rows).toHaveLength(seeded.length);
      for (const [index, row] of ordered.value.rows.entries()) {
        const page = await store.collectionPage({
          ...browse,
          sort,
          after: {
            capturedAt: row.capturedAt,
            fileName: row.fileName,
            displayName: row.fileName,
            fingerprint: row.fingerprint,
          },
        });
        expect(page.ok).toBe(true);
        if (!page.ok) return;
        expect(page.value.rows.map((tail) => tail.fingerprint))
          .toEqual(ordered.value.rows.slice(index + 1).map((tail) => tail.fingerprint));
      }
    }

    const relevance = await store.collectionPage({
      ...browse, match: 'drone*', rankingTerms: ['drone'], sort: 'relevance',
    });
    expect(relevance.ok).toBe(true);
    if (!relevance.ok) return;
    const relevancePage = await store.collectionPage({
      ...browse, match: 'drone*', rankingTerms: ['drone'], sort: 'relevance', limit: 2, offset: 2,
    });
    expect(relevancePage.ok && relevancePage.value.rows.map((row) => row.fingerprint))
      .toEqual(relevance.value.rows.slice(2, 4).map((row) => row.fingerprint));
    expect(relevancePage.ok && relevancePage.value.total).toBe(seeded.length);
  });

  it('collectionPage excludes a scanned-but-never-analyzed photo from browse and match mode, keeping totals honest', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', fileName: 'vacation-unanalyzed.jpg', currentPath: '/media/photos/vacation-unanalyzed.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', fileName: 'vacation-analyzed.jpg', currentPath: '/media/photos/vacation-analyzed.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const browsePage = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'name_asc', limit: 50, offset: 0,
    });
    expect(browsePage.ok && browsePage.value.total).toBe(1);
    expect(browsePage.ok && browsePage.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);

    const matchPage = await store.collectionPage({
      match: 'vacation*', rankingTerms: ['vacation'], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'relevance', limit: 50, offset: 0,
    });
    expect(matchPage.ok && matchPage.value.total).toBe(1);
    expect(matchPage.ok && matchPage.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('collectionPage filters browse rows by an AND of tag OR-groups', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', fileName: 'a.jpg', currentPath: '/media/photos/a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', fileName: 'b.jpg', currentPath: '/media/photos/b.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001', tags: ['bicycle', 'brick-wall'] }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002', tags: ['harbour'] }));

    const filtered = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null,
      fingerprints: null,
      tagTermSets: [['bicycle', 'boat']],
      excludeMissing: false,
      sort: 'name_asc', limit: 50, offset: 0,
    });
    expect(filtered.ok && filtered.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('collectionPage drops photos flagged missing when excludeMissing is set, in browse and match mode', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', fileName: 'vacation-here.jpg', currentPath: '/media/photos/vacation-here.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', fileName: 'vacation-gone.jpg', currentPath: '/media/photos/vacation-gone.jpg', missingAt: 1767225600000 }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const browsePage = await store.collectionPage({
      match: null, rankingTerms: [], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: true, sort: 'name_asc', limit: 50, offset: 0,
    });
    expect(browsePage.ok && browsePage.value.total).toBe(1);
    expect(browsePage.ok && browsePage.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);

    const matchPage = await store.collectionPage({
      match: 'vacation*', rankingTerms: ['vacation'], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: true, sort: 'relevance', limit: 50, offset: 0,
    });
    expect(matchPage.ok && matchPage.value.total).toBe(1);
    expect(matchPage.ok && matchPage.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('collectionPage filters browse rows by capturedAt from/to bounds', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', capturedAt: '2026-01-01T00:00:00.000Z', fileName: 'a.jpg', currentPath: '/media/photos/a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', capturedAt: '2026-06-01T00:00:00.000Z', fileName: 'b.jpg', currentPath: '/media/photos/b.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const filtered = await store.collectionPage({
      match: null, rankingTerms: [], from: '2026-03-01', to: '2026-12-31', folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'name_asc', limit: 50, offset: 0,
    });
    expect(filtered.ok && filtered.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('collectionPage constrains photos to their owning folder', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    const otherFolder: PhotoFolderRecord = {
      ...folder,
      folderId: 'path-bbbbbbbb',
      currentPath: '/media/other',
      displayName: 'other',
    };
    await store.upsertFolder(folder);
    await store.upsertFolder(otherFolder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001' }));
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000002',
      folderId: otherFolder.folderId,
      fileName: 'b.jpg',
      currentPath: '/media/other/b.jpg',
    }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const filtered = await store.collectionPage({
      match: null,
      rankingTerms: [],
      from: null,
      to: null,
      folderId: folder.folderId,
      fingerprints: null,
      tagTermSets: [],
      excludeMissing: false,
      sort: 'name_asc',
      limit: 50,
      offset: 0,
    });

    expect(filtered.ok && filtered.value.total).toBe(1);
    expect(filtered.ok && filtered.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
  });

  it('collectionPage in match mode reuses the FTS search and pushes total/limit/offset over the matched set', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', fileName: 'vacation-a.jpg', currentPath: '/media/photos/vacation-a.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', fileName: 'vacation-b.jpg', currentPath: '/media/photos/vacation-b.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const page = await store.collectionPage({
      match: 'vacation*', rankingTerms: ['vacation'], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'relevance', limit: 1, offset: 0,
    });
    expect(page.ok && page.value.total).toBe(2);
    expect(page.ok && page.value.rows).toHaveLength(1);
  });

  it('collectionPage in match mode honors an explicit non-relevance sort instead of always ranking by FTS score', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000001',
      capturedAt: '2026-01-05T00:00:00.000Z',
      fileName: 'vacation-vacation.jpg',
      currentPath: '/media/photos/vacation-vacation.jpg',
    }));
    await store.upsertPhoto(photo({
      fingerprint: 'ph_0000000000000002',
      capturedAt: '2026-01-01T00:00:00.000Z',
      fileName: 'vacation.jpg',
      currentPath: '/media/photos/vacation.jpg',
    }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001' }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002' }));

    const byScore = await store.collectionPage({
      match: 'vacation*', rankingTerms: ['vacation'], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'relevance', limit: 50, offset: 0,
    });
    expect(byScore.ok && byScore.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001', 'ph_0000000000000002']);

    const byCapturedAsc = await store.collectionPage({
      match: 'vacation*', rankingTerms: ['vacation'], from: null, to: null, folderId: null, fingerprints: null, tagTermSets: [], excludeMissing: false, sort: 'captured_asc', limit: 50, offset: 0,
    });
    expect(byCapturedAsc.ok && byCapturedAsc.value.rows.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002', 'ph_0000000000000001']);
  });

  it('expandPhotoTagTerms resolves a tag term through photo_tag_aliases (P1)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'harness · claude-code · en', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput());
    await store.flush();

    const dbPath = path.join(home, '.ai-video-cataloger', 'photos.db');
    const client = new SqliteClient(dbPath, false);
    const tagId = client.exec('SELECT tag_id FROM photo_tags WHERE name = ?', ['bicycle'])[0]?.values[0]?.[0] ?? null;
    client.run('INSERT INTO photo_tag_aliases (alias, tag_id) VALUES (?, ?)', ['bike', tagId]);
    client.close();

    const reopened = createStore({ homeDirectory: home });
    const expanded = await reopened.expandPhotoTagTerms(['bike']);
    expect(expanded.ok).toBe(true);
    if (expanded.ok) expect(expanded.value).toEqual([{ term: 'bike', equivalents: ['bicycle'] }]);
  });

  it('offset/limit apply after ordering with a fingerprint tiebreak (P1)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    for (const suffix of ['1', '2', '3']) {
      await store.upsertPhoto(photo({
        fingerprint: `ph_000000000000000${suffix}`,
        currentPath: `/media/photos/tag-${suffix}.jpg`,
        fileName: `tag-${suffix}.jpg`,
      }));
    }
    const page1 = await store.searchPhotos({ match: 'tag*', rankingTerms: ['tag'], limit: 2, offset: 0 });
    const page2 = await store.searchPhotos({ match: 'tag*', rankingTerms: ['tag'], limit: 2, offset: 2 });
    expect(page1.ok && page1.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001', 'ph_0000000000000002']);
    expect(page2.ok && page2.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000003']);
  });

  it('ranks a file-name hit above a description-only hit before the limit is applied (P1)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001', currentPath: '/media/photos/notes.jpg', fileName: 'notes.jpg' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/harbour.jpg', fileName: 'harbour.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001', description: 'a harbour at dusk', tags: [] }));

    const ranked = await store.searchPhotos({ match: 'harbour*', rankingTerms: ['harbour'], limit: 50, offset: 0 });
    expect(ranked.ok && ranked.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002', 'ph_0000000000000001']);

    const firstPage = await store.searchPhotos({ match: 'harbour*', rankingTerms: ['harbour'], limit: 1, offset: 0 });
    expect(firstPage.ok && firstPage.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('search re-materializes on selection changes: resolved variant wins, select/delete/folder-default keep the index following the resolved analysis (P2)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ configId: 'cfg_aaaaaaaaaaaa', description: 'alpha description', tags: ['alpha-tag'], createdAt: '2026-01-01T00:00:00.000Z' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_bbbbbbbbbbbb', descriptorJson: '{}', label: 'B', now: '2026-01-02T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ configId: 'cfg_bbbbbbbbbbbb', description: 'beta description', tags: ['beta-tag'], createdAt: '2026-01-02T00:00:00.000Z' }));

    const initiallySelectsB = await store.searchPhotos({ match: 'beta*', rankingTerms: ['beta'], limit: 50, offset: 0 });
    expect(initiallySelectsB.ok && initiallySelectsB.value.length).toBe(1);
    const initiallyExcludesA = await store.searchPhotos({ match: 'alpha*', rankingTerms: ['alpha'], limit: 50, offset: 0 });
    expect(initiallyExcludesA.ok && initiallyExcludesA.value.length).toBe(0);

    const selected = await store.setSelectedPhotoVariant(photo().fingerprint, 'cfg_aaaaaaaaaaaa');
    expect(selected.ok).toBe(true);
    const afterSelectA = await store.searchPhotos({ match: 'alpha*', rankingTerms: ['alpha'], limit: 50, offset: 0 });
    expect(afterSelectA.ok && afterSelectA.value.length).toBe(1);
    const afterSelectExcludesB = await store.searchPhotos({ match: 'beta*', rankingTerms: ['beta'], limit: 50, offset: 0 });
    expect(afterSelectExcludesB.ok && afterSelectExcludesB.value.length).toBe(0);

    const deleted = await store.deletePhotoVariant(photo().fingerprint, 'cfg_aaaaaaaaaaaa');
    expect(deleted.ok).toBe(true);
    const afterDeleteFallsBackToB = await store.searchPhotos({ match: 'beta*', rankingTerms: ['beta'], limit: 50, offset: 0 });
    expect(afterDeleteFallsBackToB.ok && afterDeleteFallsBackToB.value.length).toBe(1);
  });

  it('setPhotoFolderDefaultVariant re-materializes only the non-explicit owned photos (P2)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000001' }));
    await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/explicit.jpg', fileName: 'explicit.jpg' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001', configId: 'cfg_aaaaaaaaaaaa', description: 'alpha description', tags: [] }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002', configId: 'cfg_aaaaaaaaaaaa', description: 'alpha description', tags: [] }));
    await store.upsertAnalysisConfig({ configId: 'cfg_bbbbbbbbbbbb', descriptorJson: '{}', label: 'B', now: '2026-01-02T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000001', configId: 'cfg_bbbbbbbbbbbb', description: 'beta description', tags: [] }));
    await store.recordPhotoAnalysis(analysisInput({ fingerprint: 'ph_0000000000000002', configId: 'cfg_bbbbbbbbbbbb', description: 'beta description', tags: [] }));
    const explicitSelection = await store.setSelectedPhotoVariant('ph_0000000000000002', 'cfg_aaaaaaaaaaaa');
    expect(explicitSelection.ok).toBe(true);

    const folderDefaulted = await store.setPhotoFolderDefaultVariant(folder.folderId, 'cfg_bbbbbbbbbbbb');
    expect(folderDefaulted.ok).toBe(true);

    const nonExplicitFollowsDefault = await store.searchPhotos({ match: 'beta*', rankingTerms: ['beta'], limit: 50, offset: 0 });
    expect(nonExplicitFollowsDefault.ok && nonExplicitFollowsDefault.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000001']);
    const explicitStaysOnItsSelection = await store.searchPhotos({ match: 'alpha*', rankingTerms: ['alpha'], limit: 50, offset: 0 });
    expect(explicitStaysOnItsSelection.ok && explicitStaysOnItsSelection.value.map((row) => row.fingerprint)).toEqual(['ph_0000000000000002']);
  });

  it('listPhotoVariants orders newest-first with a configId tiebreak, and flags selected/explicit (P5)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ configId: 'cfg_aaaaaaaaaaaa', createdAt: '2026-01-01T00:00:00.000Z' }));
    await store.upsertAnalysisConfig({ configId: 'cfg_bbbbbbbbbbbb', descriptorJson: '{}', label: 'B', now: '2026-01-02T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput({ configId: 'cfg_bbbbbbbbbbbb', createdAt: '2026-01-02T00:00:00.000Z' }));

    const variants = await store.listPhotoVariants(photo().fingerprint);
    expect(variants.ok).toBe(true);
    if (!variants.ok) return;
    expect(variants.value.map((variant) => variant.configId)).toEqual(['cfg_bbbbbbbbbbbb', 'cfg_aaaaaaaaaaaa']);
    expect(variants.value.find((variant) => variant.configId === 'cfg_bbbbbbbbbbbb')?.selected).toBe(true);
    expect(variants.value.find((variant) => variant.configId === 'cfg_bbbbbbbbbbbb')?.explicit).toBe(false);

    const resolved = await store.resolveSelectedConfigId(photo().fingerprint);
    expect(resolved.ok && resolved.value).toBe('cfg_bbbbbbbbbbbb');
  });

  it('setSelectedPhotoVariant rejects an unknown variant and null clears the explicit choice (P5)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput());

    const unknown = await store.setSelectedPhotoVariant(photo().fingerprint, 'cfg_ffffffffffff');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('variant_not_found');

    const selected = await store.setSelectedPhotoVariant(photo().fingerprint, 'cfg_aaaaaaaaaaaa');
    expect(selected.ok).toBe(true);
    const explicit = await store.listPhotoVariants(photo().fingerprint);
    expect(explicit.ok && explicit.value[0]?.explicit).toBe(true);

    const cleared = await store.setSelectedPhotoVariant(photo().fingerprint, null);
    expect(cleared.ok).toBe(true);
    const afterClear = await store.listPhotoVariants(photo().fingerprint);
    expect(afterClear.ok && afterClear.value[0]?.explicit).toBe(false);
  });

  it('deletePhotoVariant of the last variant leaves the photo row with no selection (P5)', async () => {
    const home = await tempHome();
    const store = createStore({ homeDirectory: home });
    await store.upsertFolder(folder);
    await store.upsertPhoto(photo());
    await store.upsertAnalysisConfig({ configId: 'cfg_aaaaaaaaaaaa', descriptorJson: '{}', label: 'A', now: '2026-01-01T00:00:00.000Z' });
    await store.recordPhotoAnalysis(analysisInput());
    await store.setSelectedPhotoVariant(photo().fingerprint, 'cfg_aaaaaaaaaaaa');

    const deleted = await store.deletePhotoVariant(photo().fingerprint, 'cfg_aaaaaaaaaaaa');
    expect(deleted.ok).toBe(true);

    const stillThere = await store.getPhoto(photo().fingerprint);
    expect(stillThere.ok && stillThere.value !== null).toBe(true);
    const resolved = await store.resolveSelectedConfigId(photo().fingerprint);
    expect(resolved.ok && resolved.value).toBe(null);
    const variants = await store.listPhotoVariants(photo().fingerprint);
    expect(variants.ok && variants.value).toEqual([]);
  });

  it('ensurePhotoSearchDocuments backfills missing search documents for a pre-3b database on open (P3)', async () => {
    const home = await tempHome();
    const firstOpen = createStore({ homeDirectory: home });
    await firstOpen.upsertFolder(folder);
    await firstOpen.upsertPhoto(photo());
    await firstOpen.flush();

    const dbPath = path.join(home, '.ai-video-cataloger', 'photos.db');
    const client = new SqliteClient(dbPath, false);
    client.run('DELETE FROM photo_search_documents_fts');
    client.run('DELETE FROM photo_search_documents');
    client.close();

    const reopened = createStore({ homeDirectory: home });
    const found = await reopened.searchPhotos({ match: 'a*', rankingTerms: ['a'], limit: 50, offset: 0 });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
  });

  describe('photo GPS backfill', () => {
    it('listPhotoGeoBackfillCandidates scopes by canonical root prefix and carries GPS/place columns', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertFolder({ ...folder, folderId: 'path-bbbbbbbb', currentPath: '/media/other' });
      await store.upsertPhoto(photo({ gpsLat: 1, gpsLon: 2, gpsSource: 'camera', placeName: 'Krakow' }));
      await store.upsertPhoto(photo({
        fingerprint: 'ph_0000000000000002',
        folderId: 'path-bbbbbbbb',
        currentPath: '/media/other/b.jpg',
        fileName: 'b.jpg',
      }));

      const scoped = await store.listPhotoGeoBackfillCandidates({ root: '/media/photos' });
      expect(scoped.ok).toBe(true);
      if (scoped.ok) {
        expect(scoped.value.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
        expect(scoped.value[0]).toMatchObject({ gpsLat: 1, gpsLon: 2, gpsSource: 'camera', placeName: 'Krakow' });
      }

      const all = await store.listPhotoGeoBackfillCandidates({ root: null });
      expect(all.ok && all.value.length).toBe(2);
    });

    it('applyPhotoGeoBackfill: timeline never overwrites camera GPS (skipped_precedence)', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ gpsLat: 1, gpsLon: 1, gpsSource: 'camera' }));

      const result = await store.applyPhotoGeoBackfill({
        fingerprint: photo().fingerprint,
        location: { lat: 2, lon: 2, source: 'timeline', accuracyM: 100, intervalKind: 'visit', resolvedAt: '2026-01-01T00:00:00.000Z' },
      });

      expect(result.ok && result.value).toBe('skipped_precedence');
      const stored = await store.getPhoto(photo().fingerprint);
      expect(stored.ok && stored.value?.gpsLat).toBe(1);
    });

    it('applyPhotoGeoBackfill: timeline write onto an empty cell is written, identical re-apply is unchanged', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo());

      const location = { lat: 5, lon: 6, source: 'timeline' as const, accuracyM: 50, intervalKind: 'visit' as const, resolvedAt: '2026-01-01T00:00:00.000Z' };
      const first = await store.applyPhotoGeoBackfill({ fingerprint: photo().fingerprint, location });
      expect(first.ok && first.value).toBe('written');

      const second = await store.applyPhotoGeoBackfill({ fingerprint: photo().fingerprint, location });
      expect(second.ok && second.value).toBe('unchanged');
    });

    it('applyPhotoGeoBackfill: manual GPS is never overwritten by a timeline write', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ gpsLat: 9, gpsLon: 9, gpsSource: 'manual' }));

      const result = await store.applyPhotoGeoBackfill({
        fingerprint: photo().fingerprint,
        location: { lat: 2, lon: 2, source: 'timeline', accuracyM: 100, intervalKind: 'path', resolvedAt: '2026-01-01T00:00:00.000Z' },
      });

      expect(result.ok && result.value).toBe('skipped_precedence');
      const stored = await store.getPhoto(photo().fingerprint);
      expect(stored.ok && stored.value?.gpsLat).toBe(9);
    });

    it('applyPhotoGeoBackfill: a place-only apply on a camera-GPS row is written and lands in FTS (headline probe)', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ gpsLat: 1, gpsLon: 1, gpsSource: 'camera' }));

      const result = await store.applyPhotoGeoBackfill({
        fingerprint: photo().fingerprint,
        place: { name: 'Krakow', region: 'Malopolska', country: 'Poland', countryCode: 'PL', distanceM: 10, dataset: 'geonames' },
      });
      expect(result.ok && result.value).toBe('written');

      const found = await store.searchPhotos({ match: 'krakow*', rankingTerms: ['krakow'], limit: 50, offset: 0 });
      expect(found.ok).toBe(true);
      if (found.ok) expect(found.value.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
    });

    it('listPhotoLocations returns only located rows, owner-folder joined, ordered by fingerprint', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ gpsLat: 1, gpsLon: 2 }));
      await store.upsertPhoto(photo({ fingerprint: 'ph_0000000000000002', currentPath: '/media/photos/b.jpg', fileName: 'b.jpg' }));

      const result = await store.listPhotoLocations();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.totalPhotos).toBe(2);
        expect(result.value.rows.map((row) => row.fingerprint)).toEqual([photo().fingerprint]);
        expect(result.value.rows[0]?.folder.currentPath).toBe(folder.currentPath);
      }
    });

    it('matches mixed-case photo tag filters against normalized stored tags', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo({ proxyState: 'done' }));
      await store.upsertSighting(sighting());
      await store.recordPhotoAnalysis({
        fingerprint: photo().fingerprint,
        configId: 'cfg_case',
        description: 'sunny shoreline',
        scene: 'outdoor',
        quality: 'good',
        language: 'en',
        analyzer: 'local',
        model: 'test-model',
        batchSize: 1,
        usageJson: null,
        tags: ['beach', 'sunset'],
        createdAt: '2026-01-01T00:00:00.000Z',
      });

      const page = await store.collectionPage({
        match: null,
        rankingTerms: [],
        from: null,
        to: null,
        folderId: null,
        fingerprints: null,
        tagTermSets: [['Beach']],
        excludeMissing: false,
        sort: 'captured_desc',
        offset: 0,
        limit: 10,
      });
      expect(page.ok).toBe(true);
      if (page.ok) {
        expect(page.value.total).toBe(1);
        expect(page.value.rows.map((item) => item.fingerprint)).toEqual([photo().fingerprint]);
      }
    });

    it('invalidates cached counts and stateRevision across dispose/reopen', async () => {
      const home = await tempHome();
      const store = createStore({ homeDirectory: home });
      await store.upsertFolder(folder);
      await store.upsertPhoto(photo());
      const firstCounts = await store.counts(null);
      const firstRevision = store.stateRevision();
      expect(firstCounts.ok && firstCounts.value.photos).toBe(1);
      expect(firstRevision).not.toBeNull();

      expect((await store.dispose()).ok).toBe(true);
      const afterDispose = await store.counts(null);
      const secondRevision = store.stateRevision();
      expect(afterDispose.ok && afterDispose.value.photos).toBe(1);
      expect(secondRevision).not.toBeNull();
      expect(secondRevision).not.toBe(firstRevision);
    });
  });
});
