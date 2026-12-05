import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';

import { openReadOnlyDatabase } from './sqlite-client.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GLOBAL_CATALOG_SCHEMA_VERSION, type CatalogFolder } from '@core/domain/index.js';

import { SqliteGlobalCatalogStore } from './global-catalog.js';
import { PHOTOS_SCHEMA_VERSION } from './photos-schema.js';
import { SqlitePhotosStore } from './photos-store.js';
import { SNAPSHOT_LEASE_TIMEOUT_MS } from './folder-catalog.js';

const roots: string[] = [];

const tempHome = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-backup-snapshot-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('backup database snapshots', () => {
  it('exports 25 recent global-catalog mutations into an integrity-checked snapshot', async () => {
    const home = await tempHome();
    const store = new SqliteGlobalCatalogStore({ homeDirectory: home });
    const target = path.join(home, 'staging', 'catalog.db');
    for (let index = 0; index < 25; index += 1) {
      expect((await store.upsertFolder(folder(index))).ok).toBe(true);
    }
    const result = await store.snapshotTo(target);

    expect(result).toEqual({ ok: true, value: { sizeBytes: expect.any(Number), schemaVersion: GLOBAL_CATALOG_SCHEMA_VERSION } });
    const client = openReadOnlyDatabase(target);
    try {
      expect(client.journalMode).toBe('delete');
      expect(client.exec('SELECT COUNT(*) FROM folders')[0]?.values[0]?.[0]).toBe(25);
      expect(client.exec('PRAGMA integrity_check')[0]?.values[0]?.[0]).toBe('ok');
    } finally {
      client.close();
    }
    const repeated = path.join(home, 'staging', 'repeated.db');
    expect(await store.snapshotTo(repeated)).toEqual(result);
    expect(await readFile(repeated)).toEqual(await readFile(target));
    expect(await store.dispose()).toMatchObject({ ok: true });
  });

  it('waits for a live writer lease and snapshots after it is released', async () => {
    const home = await tempHome();
    const lockPath = path.join(home, '.ai-video-cataloger', 'catalog.lock');
    await mkdir(path.dirname(lockPath), { recursive: true });
    let writerAlive = true;
    await writeFile(lockPath, `${JSON.stringify({
      pid: 987654,
      processName: 'gui',
      startedAt: '2026-09-02T12:00:00.000Z',
      hostname: hostname(),
    })}\n`);
    const store = new SqliteGlobalCatalogStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => writerAlive,
    });
    setTimeout(() => {
      writerAlive = false;
    }, 25);

    const result = await store.snapshotTo(path.join(home, 'staging', 'catalog.db'));

    expect(result).toMatchObject({ ok: true });
  });

  it('fails the global catalog snapshot with catalog_locked when a foreign lease exceeds the deadline', async () => {
    vi.useFakeTimers();
    const home = await tempHome();
    await writeForeignLock(home);
    const store = new SqliteGlobalCatalogStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
    });
    const snapshot = store.snapshotTo(path.join(home, 'staging', 'catalog.db'));

    await vi.advanceTimersByTimeAsync(SNAPSHOT_LEASE_TIMEOUT_MS + 10);

    await expect(snapshot).resolves.toMatchObject({ ok: false, error: { code: 'catalog_locked' } });
  });

  it('cancels the photos snapshot promptly while waiting for a foreign lease', async () => {
    vi.useFakeTimers();
    const home = await tempHome();
    await writeForeignLock(home);
    const store = new SqlitePhotosStore({
      homeDirectory: home,
      processName: 'cli',
      isProcessAlive: () => true,
    });
    const controller = new AbortController();
    const snapshot = store.snapshotTo(path.join(home, 'staging', 'photos.db'), controller.signal);

    controller.abort();
    await vi.advanceTimersByTimeAsync(10);

    await expect(snapshot).resolves.toMatchObject({ ok: false, error: { code: 'processing_error' } });
  });

  it('exports the photos database through the same snapshot contract', async () => {
    const home = await tempHome();
    const store = new SqlitePhotosStore({ homeDirectory: home });
    await store.upsertFolder({
      folderId: 'path-aaaaaaaa',
      currentPath: '/media/photos',
      displayName: 'photos',
      firstSeenAt: '2026-09-02T12:00:00.000Z',
      lastSeenAt: '2026-09-02T12:00:00.000Z',
      defaultConfigId: null,
    });

    const target = path.join(home, 'staging', 'photos.db');
    const result = await store.snapshotTo(target);

    expect(result).toEqual({ ok: true, value: { sizeBytes: expect.any(Number), schemaVersion: PHOTOS_SCHEMA_VERSION } });
    const client = openReadOnlyDatabase(target);
    try {
      expect(client.journalMode).toBe('delete');
      expect(client.exec('SELECT folder_id FROM photo_folders')[0]?.values).toEqual([['path-aaaaaaaa']]);
      expect(client.exec('PRAGMA integrity_check')[0]?.values[0]?.[0]).toBe('ok');
    } finally {
      client.close();
    }
    expect(await store.snapshotTo(store.databasePath())).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const repeated = path.join(home, 'staging', 'repeated-photos.db');
    expect(await store.snapshotTo(repeated)).toEqual(result);
    expect(await readFile(repeated)).toEqual(await readFile(target));
    expect((await store.dispose()).ok).toBe(true);
  });
});

const writeForeignLock = async (home: string): Promise<void> => {
  const lockPath = path.join(home, '.ai-video-cataloger', 'catalog.lock');
  await mkdir(path.dirname(lockPath), { recursive: true });
  await writeFile(lockPath, `${JSON.stringify({
    pid: 987654,
    processName: 'gui',
    startedAt: '2026-09-02T12:00:00.000Z',
    hostname: hostname(),
  })}\n`);
};

const folder = (index: number): CatalogFolder => ({
  folderId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  currentPath: `/media/folder-${String(index)}`,
  displayName: `folder-${String(index)}`,
  firstSeenAt: '2026-09-02T12:00:00.000Z',
  lastSeenAt: '2026-09-02T12:00:00.000Z',
});
