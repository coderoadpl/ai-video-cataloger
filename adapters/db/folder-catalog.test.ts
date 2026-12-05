import { constants, existsSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configSchema, type Video } from '@core/domain/index.js';

import { JsonConfigStore, SqliteCatalogRepositoryFactory } from './folder-catalog.js';
import * as sqlite from './sqlite-client.js';

const tempRoots: string[] = [];

describe('SqliteCatalogRepositoryFactory', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('CP-09 bounds the cache, protects leases, and closes handles on disposal', async () => {
    const factory = new SqliteCatalogRepositoryFactory({ maxOpen: 1, waitTimeoutMs: 20 });
    const first = await factory.open(await tempRoot());
    if (!first.ok) throw new Error(first.error.message);
    const nextFolder = await tempRoot();
    expect(await factory.open(nextFolder)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await first.value.listVideos()).ok).toBe(true);
    expect((await first.value.close()).ok).toBe(true);
    const next = await factory.open(nextFolder);
    expect(next.ok).toBe(true);
    expect((await factory.dispose()).ok).toBe(true);
    if (next.ok) expect((await next.value.listVideos()).ok).toBe(false);
  });

  it('NEW-03 waits for an idle lease instead of failing an open at capacity', async () => {
    const factory = new SqliteCatalogRepositoryFactory({ maxOpen: 2 });
    const held = [];
    for (const folder of [await tempRoot(), await tempRoot()]) {
      const opened = await factory.open(folder);
      if (!opened.ok) throw new Error(opened.error.message);
      held.push(opened.value);
    }
    const pending = factory.open(await tempRoot());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const releasing = held[0];
    if (releasing === undefined) throw new Error('no lease to release');
    await releasing.close();
    const third = await pending;
    expect(third.ok).toBe(true);
    if (third.ok) await third.value.close();
    await held[1]?.close();
    await factory.dispose();
  });

  it('NEW-03 serves nine concurrent folder opens through an eight-entry cache', async () => {
    const factory = new SqliteCatalogRepositoryFactory();
    const folders = [];
    for (let index = 0; index < 9; index += 1) folders.push(await tempRoot());
    const completed: string[] = [];
    await Promise.all(folders.map(async (folder) => {
      const opened = await factory.open(folder);
      if (!opened.ok) throw new Error(opened.error.message);
      completed.push(folder);
      await opened.value.close();
    }));
    expect(completed).toEqual(folders);
    await factory.dispose();
  });

  it('CP-09 evicts a released repository after a locked write without persisting the failed row', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory({ maxOpen: 1 });
    const first = await factory.open(folder);
    if (!first.ok) throw new Error(first.error.message);
    expect(await first.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    const databasePath = first.value.databasePath();
    if (databasePath === null) throw new Error('Expected a database path');
    const blocker = sqlite.openFolderDatabase(databasePath);
    try {
      blocker.run('BEGIN IMMEDIATE');
      expect(await first.value.createVideo(videoInput(folder))).toMatchObject({
        ok: false, error: { code: 'internal', details: { errcode: 5 } },
      });
      await first.value.close();
      const next = await factory.open(await tempRoot());
      if (!next.ok) throw new Error(next.error.message);
      await next.value.close();
    } finally {
      blocker.close();
    }
    const reopened = await factory.open(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    expect(await reopened.value.listVideos()).toEqual({ ok: true, value: [] });
    expect(await reopened.value.createVideo(videoInput(folder))).toMatchObject({ ok: true });
    await reopened.value.close();
    await factory.dispose();
  });

  it('openIfExists never creates a catalog database for an uncataloged folder', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.openIfExists(folder);
    if (!opened.ok) throw new Error(opened.error.message);

    expect(opened.value).toBeNull();
    expect(existsSync(path.join(folder, '.ai-video-cataloger', 'catalog.db'))).toBe(false);
  });

  it('openIfExists returns the repository once a catalog database already exists', async () => {
    const folder = await tempRoot();
    const opened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const created = await opened.value.createVideo(videoInput(folder));
    if (!created.ok) throw new Error(created.error.message);

    const reopened = await new SqliteCatalogRepositoryFactory().openIfExists(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    if (reopened.value === null) throw new Error('expected an existing repository');
    const videos = await reopened.value.listVideos();
    if (!videos.ok) throw new Error(videos.error.message);
    expect(videos.value).toHaveLength(1);
  });

  it('does not create a database directory or file on open or read', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);

    expect(await opened.value.listVideos()).toEqual({ ok: true, value: [] });
    expect(await opened.value.findVideoByPath(path.join(folder, 'clip.mp4'))).toEqual({ ok: true, value: null });
    expect(await opened.value.findVideoByHash('hash-1')).toEqual({ ok: true, value: null });
    expect(await factory.openIfExists(folder)).toEqual({ ok: true, value: null });
    expect(await readdir(folder)).toEqual([]);
    await factory.dispose();
  });

  it('closes the native connections and recreates the schema after the database disappears', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const databasePath = opened.value.databasePath();
    if (databasePath === null) throw new Error('Expected a database path');
    const connect = vi.spyOn(sqlite, 'openFolderDatabase');

    expect(await opened.value.createVideo(videoInput(folder))).toMatchObject({ ok: true });
    expect(await opened.value.listVideos()).toMatchObject({ ok: true, value: [{ id: 1 }] });
    expect(connect).toHaveBeenCalledTimes(2);
    for (const result of connect.mock.results) {
      if (result.type !== 'return') throw new Error('Expected a native connection');
      expect(() => result.value.run('SELECT 1')).toThrow('database is not open');
    }

    const movedDirectory = path.join(folder, 'moved');
    await rename(path.dirname(databasePath), movedDirectory);
    await rm(movedDirectory, { recursive: true });
    expect(await opened.value.listVideos()).toEqual({ ok: true, value: [] });
    expect(await readdir(folder)).toEqual([]);
    expect(await opened.value.createVideo(videoInput(folder))).toMatchObject({ ok: true, value: { id: 1 } });
    await factory.dispose();
  });

  it('does not recreate a removed media folder on a write through an existing lease', async () => {
    const root = await tempRoot();
    const folder = path.join(root, 'media');
    await mkdir(folder);
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    await rm(folder, { recursive: true });

    expect(await opened.value.createVideo(videoInput(folder))).toMatchObject({
      ok: false, error: { code: 'internal', details: { code: 'ENOENT' } },
    });
    expect(await readdir(root)).toEqual([]);
    await factory.dispose();
  });

  it('creates a fresh catalog database in rollback-journal mode and persists writes to disk', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);

    const created = await opened.value.createVideo(videoInput(folder));
    if (!created.ok) throw new Error(created.error.message);

    expect(created.value.id).toBe(1);
    expect(created.value.status).toBe('pending');
    const databasePath = path.join(folder, '.ai-video-cataloger', 'catalog.db');
    expect(opened.value.databasePath()).toBe(databasePath);
    expect((await readFile(databasePath)).subarray(18, 20)).toEqual(Buffer.from([1, 1]));
    expect(await readdir(path.dirname(databasePath))).toEqual(['catalog.db']);

    const reopened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    const videos = await reopened.value.listVideos();
    if (!videos.ok) throw new Error(videos.error.message);

    expect(videos.value).toHaveLength(1);
    expect(videos.value[0]).toMatchObject({
      id: 1,
      originalPath: path.join(folder, 'clip.mp4'),
      originalName: 'clip.mp4',
      fileHash: 'hash-1',
      status: 'pending',
    });
  });

  it('persists update, clear, and reset mutations after each write', async () => {
    const folder = await tempRoot();
    const opened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const created = await opened.value.createVideo(videoInput(folder));
    if (!created.ok) throw new Error(created.error.message);

    const status = await opened.value.updateVideoStatus(created.value.id, 'error', 'failed');
    if (!status.ok) throw new Error(status.error.message);
    const reset = await opened.value.resetVideoByOriginalName('clip.mp4');
    if (!reset.ok) throw new Error(reset.error.message);
    expect(reset.value?.before.status).toBe('error');
    expect(reset.value?.after.status).toBe('pending');
    expect(reset.value?.after.errorMessage).toBeNull();

    const reopened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    const listed = await reopened.value.listVideos();
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value[0]?.status).toBe('pending');

    const cleared = await reopened.value.clearVideos();
    if (!cleared.ok) throw new Error(cleared.error.message);
    expect(cleared.value.cleared).toBe(1);

    const afterClear = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!afterClear.ok) throw new Error(afterClear.error.message);
    const empty = await afterClear.value.listVideos();
    if (!empty.ok) throw new Error(empty.error.message);
    expect(empty.value).toEqual([]);
  });

  it('sees commits in both directions between two already leased repositories', async () => {
    const folder = await tempRoot();
    const factoryA = new SqliteCatalogRepositoryFactory();
    const factoryB = new SqliteCatalogRepositoryFactory();
    const openedA = await factoryA.open(folder);
    const openedB = await factoryB.open(folder);
    if (!openedA.ok) throw new Error(openedA.error.message);
    if (!openedB.ok) throw new Error(openedB.error.message);

    const createdB = await openedB.value.createVideo(videoInput(folder));
    if (!createdB.ok) throw new Error(createdB.error.message);
    const visibleToA = await openedA.value.listVideos();
    if (!visibleToA.ok) throw new Error(visibleToA.error.message);
    expect(visibleToA.value.map((video) => video.originalName)).toEqual(['clip.mp4']);

    const createdA = await openedA.value.createVideo({
      ...videoInput(folder),
      originalPath: path.join(folder, 'second.mp4'),
      originalName: 'second.mp4',
      fileHash: 'hash-2',
    });
    if (!createdA.ok) throw new Error(createdA.error.message);

    const visibleToB = await openedB.value.listVideos();
    if (!visibleToB.ok) throw new Error(visibleToB.error.message);
    expect(visibleToB.value.map((video) => video.originalName).sort()).toEqual(['clip.mp4', 'second.mp4']);
  });

  it('uses the folder realpath as its repository cache key', async () => {
    const folder = await tempRoot();
    const aliasRoot = await tempRoot();
    const alias = path.join(aliasRoot, 'folder-alias');
    await symlink(folder, alias, 'dir');
    const factory = new SqliteCatalogRepositoryFactory();

    const direct = await factory.open(folder);
    const linked = await factory.open(alias);
    if (!direct.ok) throw new Error(direct.error.message);
    if (!linked.ok) throw new Error(linked.error.message);

    await direct.value.createVideo(videoInput(folder));
    expect(await linked.value.listVideos()).toEqual(await direct.value.listVideos());
    await direct.value.close();
    expect((await linked.value.listVideos()).ok).toBe(true);
    await linked.value.close();
    await factory.dispose();
  });

  it('rolls back a failed native insert even when SQLite leaves partial statement changes', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const first = await opened.value.createVideo(videoInput(folder));
    if (!first.ok) throw new Error(first.error.message);
    const databasePath = opened.value.databasePath();
    if (databasePath === null) throw new Error('Expected a persisted database path');
    const client = sqlite.openFolderDatabase(databasePath);
    try {
      client.run(`CREATE TRIGGER reject_insert AFTER INSERT ON videos BEGIN
        UPDATE videos SET status = 'error';
        SELECT RAISE(FAIL, 'Insert rejected');
      END`);
    } finally {
      client.close();
    }

    const failed = await opened.value.createVideo({
      ...videoInput(folder),
      originalPath: path.join(folder, 'second.mp4'),
      originalName: 'second.mp4',
      fileHash: 'hash-2',
    });
    expect(failed).toMatchObject({ ok: false, error: { code: 'internal' } });

    const reopened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    expect(await reopened.value.listVideos()).toEqual({ ok: true, value: [first.value] });
  });

  it('opens a catalog database constructed from the old implementation schema SQL', async () => {
    const folder = await tempRoot();
    await createOldCodePathDatabase(folder);

    const opened = await new SqliteCatalogRepositoryFactory().open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const found = await opened.value.findVideoByPath(path.join(folder, 'old.mp4'));
    if (!found.ok) throw new Error(found.error.message);

    expect(found.value).toMatchObject({
      id: 1,
      originalPath: path.join(folder, 'old.mp4'),
      originalName: 'old.mp4',
      newName: 'new-old.mp4',
      fileHash: 'old-hash',
      status: 'completed',
      errorMessage: null,
    });
    expect(found.value?.createdAt).toBe('2026-07-12T10:11:12.000Z');
  });
});

describe('JsonConfigStore', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('stores folder config as string values in config.json', async () => {
    const folder = await tempRoot();
    const store = new JsonConfigStore();

    const first = await store.set({ kind: 'folder', folder }, 'frames', '7');
    if (!first.ok) throw new Error(first.error.message);
    expect(first.value.previousValue).toBeNull();

    const second = await store.set({ kind: 'folder', folder }, 'skip_rename', 'true');
    if (!second.ok) throw new Error(second.error.message);

    const all = await store.getAll({ kind: 'folder', folder });
    if (!all.ok) throw new Error(all.error.message);
    expect(all.value).toEqual({ frames: '7', skip_rename: 'true' });

    const raw = await readFile(path.join(folder, '.ai-video-cataloger', 'config.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual({ frames: '7', skip_rename: 'true' });
  });

  it('strips legacy app-global keys from a folder config on the next folder write', async () => {
    const folder = await tempRoot();
    const configDirectory = path.join(folder, '.ai-video-cataloger');
    await mkdir(configDirectory, { recursive: true });
    await writeFile(
      path.join(configDirectory, 'config.json'),
      JSON.stringify({ ui_language: 'pl', faces_enabled: 'true', frames: '4' }),
      'utf8',
    );
    const store = new JsonConfigStore();

    const written = await store.set({ kind: 'folder', folder }, 'skip_rename', 'true');
    if (!written.ok) throw new Error(written.error.message);

    const raw = await readFile(path.join(configDirectory, 'config.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual({ frames: '4', skip_rename: 'true' });
  });

  it('uses the configured home directory for home-scope config', async () => {
    const home = await tempRoot();
    const store = new JsonConfigStore({ homeDirectory: home });

    const saved = await store.set({ kind: 'home' }, 'whisper_model', 'small');
    if (!saved.ok) throw new Error(saved.error.message);
    const loaded = await store.get({ kind: 'home' }, 'whisper_model');
    if (!loaded.ok) throw new Error(loaded.error.message);

    expect(loaded.value).toBe('small');
    const raw = await readFile(path.join(home, '.ai-video-cataloger', 'config.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual({ whisper_model: 'small' });
  });

  it('deletes a folder-scope key from config.json and reports its previous value', async () => {
    const folder = await tempRoot();
    const store = new JsonConfigStore();
    await store.set({ kind: 'folder', folder }, 'frames', '7');
    await store.set({ kind: 'folder', folder }, 'skip_rename', 'true');

    const deleted = await store.delete({ kind: 'folder', folder }, 'frames');
    if (!deleted.ok) throw new Error(deleted.error.message);
    expect(deleted.value.previousValue).toBe('7');

    const all = await store.getAll({ kind: 'folder', folder });
    if (!all.ok) throw new Error(all.error.message);
    expect(all.value).toEqual({ skip_rename: 'true' });

    const raw = await readFile(path.join(folder, '.ai-video-cataloger', 'config.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual({ skip_rename: 'true' });
  });

  it('deleting an absent key reports a null previous value and writes nothing', async () => {
    const folder = await tempRoot();
    const store = new JsonConfigStore();

    const deleted = await store.delete({ kind: 'folder', folder }, 'frames');

    expect(deleted).toEqual({ ok: true, value: { previousValue: null } });
    expect(existsSync(path.join(folder, '.ai-video-cataloger'))).toBe(false);
  });

  it('keeps the existing config intact when its atomic temp write fails', async () => {
    const folder = await tempRoot();
    const store = new JsonConfigStore();
    const first = await store.set({ kind: 'folder', folder }, 'frames', '7');
    if (!first.ok) throw new Error(first.error.message);
    const filePath = path.join(folder, '.ai-video-cataloger', 'config.json');
    const before = await readFile(filePath, 'utf8');
    await mkdir(`${filePath}.tmp`);

    const failed = await store.set({ kind: 'folder', folder }, 'frames', '8');

    expect(failed).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await readFile(filePath, 'utf8')).toBe(before);
  });

  it('loads and normalizes a v1 config.json fixture without rewriting it', async () => {
    const folder = await tempRoot();
    const configDirectory = path.join(folder, '.ai-video-cataloger');
    await mkdir(configDirectory, { recursive: true });
    const fixture = await readFile(new URL('./fixtures/v1-config.json', import.meta.url), 'utf8');
    await writeFile(path.join(configDirectory, 'config.json'), fixture, 'utf8');

    const loaded = await new JsonConfigStore().getAll({ kind: 'folder', folder });
    if (!loaded.ok) throw new Error(loaded.error.message);
    const normalized = configSchema.parse(loaded.value);

    expect(normalized.analyzer_backend).toBe('claude');
    expect(normalized.analyzer_provider).toMatchObject({ family: 'harness', providerId: 'claude-code' });
    expect(await readFile(path.join(configDirectory, 'config.json'), 'utf8')).toBe(fixture);
  });

  it('logs malformed legacy config loudly while preserving the legacy empty fallback', async () => {
    const folder = await tempRoot();
    const configDirectory = path.join(folder, '.ai-video-cataloger');
    await mkdir(configDirectory, { recursive: true });
    await writeFile(path.join(configDirectory, 'config.json'), '{not json', 'utf8');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const loaded = await new JsonConfigStore().getAll({ kind: 'folder', folder });

    expect(loaded).toEqual({ ok: true, value: {} });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Invalid config file'));
    error.mockRestore();
  });
});

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-db-'));
  tempRoots.push(root);
  return root;
};

const videoInput = (folder: string): Omit<Video, 'id'> => ({
  originalPath: path.join(folder, 'clip.mp4'),
  originalName: 'clip.mp4',
  newName: null,
  fileHash: 'hash-1',
  status: 'pending',
  createdAt: '2026-07-12T10:00:00.000Z',
  updatedAt: '2026-07-12T10:00:00.000Z',
  errorMessage: null,
});

const createOldCodePathDatabase = async (folder: string): Promise<void> => {
  const dbDir = path.join(folder, '.ai-video-cataloger');
  const statements = await oldSchemaStatements();
  await mkdir(dbDir, { recursive: true });
  const db = sqlite.openFolderDatabase(path.join(dbDir, 'catalog.db'));
  try {
    for (const statement of statements) db.run(statement);
    db.run(
      `INSERT INTO videos (
        original_path,
        original_name,
        new_name,
        file_hash,
        status,
        created_at,
        updated_at,
        error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        path.join(folder, 'old.mp4'),
        'old.mp4',
        'new-old.mp4',
        'old-hash',
        'completed',
        '2026-07-12 10:11:12',
        '2026-07-12 10:12:13',
        null,
      ],
    );
  } finally {
    db.close();
  }
};

const oldSchemaStatements = async (): Promise<string[]> => {
  const source = await readFile(path.resolve('test/e2e/fixtures/old-schema.sql'), 'utf8');
  const statements = source
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  expect(statements).toHaveLength(2);
  return statements;
};

describe('SqliteCatalogRepositoryFactory over a read-only folder', () => {
  const readOnlyRoots: string[] = [];
  const restricted: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const directory of [...restricted].reverse()) await chmod(directory, 0o755);
    await Promise.all(readOnlyRoots.map((root) => rm(root, { recursive: true, force: true })));
    readOnlyRoots.length = 0;
    restricted.length = 0;
  });

  const readOnlyRoot = async (): Promise<string> => {
    const root = await mkdtemp(path.join(tmpdir(), 'avc-db-ro-'));
    readOnlyRoots.push(root);
    return root;
  };

  const denyWrites = async (directory: string): Promise<void> => {
    await chmod(directory, 0o555);
    restricted.push(directory);
  };

  it('CP-09 re-probes writability after eviction', async () => {
    const folder = await readOnlyRoot();
    const otherFolder = await readOnlyRoot();
    const factory = new SqliteCatalogRepositoryFactory({ maxOpen: 1 });
    const first = await factory.open(folder);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.value.writable()).toBe(true);
    await first.value.close();
    const other = await factory.open(otherFolder);
    if (!other.ok) throw new Error(other.error.message);
    await other.value.close();
    await denyWrites(folder);
    const reopened = await factory.open(folder);
    if (!reopened.ok) throw new Error(reopened.error.message);
    expect(reopened.value.writable()).toBe(false);
    await reopened.value.close();
    await factory.dispose();
  });

  it('opens degraded without creating the sidecar directory and keeps writes in memory', async () => {
    const folder = await readOnlyRoot();
    await denyWrites(folder);

    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);

    expect(opened.value.writable()).toBe(false);
    expect(existsSync(path.join(folder, '.ai-video-cataloger'))).toBe(false);

    const created = await opened.value.createVideo(videoInput(folder));
    if (!created.ok) throw new Error(created.error.message);
    const listed = await opened.value.listVideos();
    if (!listed.ok) throw new Error(listed.error.message);

    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]?.originalName).toBe('clip.mp4');
    expect(existsSync(path.join(folder, '.ai-video-cataloger'))).toBe(false);
    expect(await factory.dispose()).toEqual({ ok: true, value: undefined });
  });

  it.each(['folder', 'catalog before open', 'catalog after open'])('uses a private copy when writes are denied to the %s', async (readOnly) => {
    const folder = await readOnlyRoot();
    const seedFactory = new SqliteCatalogRepositoryFactory();
    const seeded = await seedFactory.open(folder);
    if (!seeded.ok) throw new Error(seeded.error.message);
    const created = await seeded.value.createVideo(videoInput(folder));
    if (!created.ok) throw new Error(created.error.message);
    expect(await seedFactory.dispose()).toEqual({ ok: true, value: undefined });

    const directory = path.join(folder, '.ai-video-cataloger');
    const databasePath = path.join(directory, 'catalog.db');
    const originalBytes = await readFile(databasePath);
    const originalMode = (await stat(databasePath)).mode & 0o7777;
    const denyBeforeOpen = readOnly !== 'catalog after open';
    const copy = vi.spyOn(sqlite, 'copySqliteDatabase');
    const factory = new SqliteCatalogRepositoryFactory();
    try {
      if (denyBeforeOpen) await chmod(databasePath, 0o444);
      if (readOnly === 'folder') {
        await denyWrites(directory);
        await denyWrites(folder);
      } else {
        await access(folder, constants.W_OK);
        await access(directory, constants.W_OK);
      }

      const reopened = await factory.open(folder);
      if (!reopened.ok) throw new Error(reopened.error.message);
      expect(reopened.value.writable()).toBe(!denyBeforeOpen);
      expect(await reopened.value.listVideos()).toMatchObject({ ok: true, value: [{ status: 'pending' }] });

      if (!denyBeforeOpen) await chmod(databasePath, 0o444);
      expect(await reopened.value.updateVideoStatus(created.value.id, 'completed', null)).toMatchObject({
        ok: true, value: { status: 'completed' },
      });
      expect(reopened.value.writable()).toBe(false);
      expect(await reopened.value.listVideos()).toMatchObject({ ok: true, value: [{ status: 'completed' }] });
      const privatePath = copy.mock.calls[0]?.[1];
      if (privatePath === undefined) throw new Error('Expected a private database copy');
      expect(copy).toHaveBeenCalledExactlyOnceWith(databasePath, privatePath);
      expect(privatePath).not.toBe(databasePath);
      expect((await stat(databasePath)).mode & 0o7777).toBe(0o444);
      expect(await readFile(databasePath)).toEqual(originalBytes);
      expect(await readdir(directory)).toEqual(['catalog.db']);
      expect(await factory.dispose()).toEqual({ ok: true, value: undefined });
      expect(existsSync(path.dirname(privatePath))).toBe(false);
    } finally {
      await chmod(databasePath, originalMode);
      await factory.dispose();
    }
  });

  it('keeps an unrelated SQLITE_READONLY error internal when the existing catalog is writable', async () => {
    const folder = await readOnlyRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    try {
      const opened = await factory.open(folder);
      if (!opened.ok) throw new Error(opened.error.message);
      expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
      const databasePath = opened.value.databasePath();
      if (databasePath === null) throw new Error('Expected a database path');
      await access(path.dirname(databasePath), constants.W_OK);
      await access(databasePath, constants.W_OK);
      const sqliteError = Object.assign(new Error('SQLite write failed'), { code: 'ERR_SQLITE_ERROR', errcode: 8 });
      vi.spyOn(sqlite, 'openFolderDatabase').mockImplementationOnce(() => { throw sqliteError; });

      expect(await opened.value.clearVideos()).toMatchObject({ ok: false, error: { code: 'internal', details: { errcode: 8 } } });
      expect(opened.value.writable()).toBe(true);
    } finally {
      await factory.dispose();
    }
  });

  it('recovers committed rows from copied WAL sidecars without updating the source', async () => {
    const folder = await readOnlyRoot();
    await createOldCodePathDatabase(folder);
    const directory = path.join(folder, '.ai-video-cataloger');
    const databasePath = path.join(directory, 'catalog.db');
    const source = sqlite.openHomeDatabase(databasePath);
    const factory = new SqliteCatalogRepositoryFactory();
    try {
      source.run("UPDATE videos SET status = 'pending'");
      expect(existsSync(`${databasePath}-wal`)).toBe(true);
      await denyWrites(directory);
      const opened = await factory.open(folder);
      if (!opened.ok) throw new Error(opened.error.message);
      expect(opened.value.writable()).toBe(false);
      expect(await opened.value.listVideos()).toMatchObject({ ok: true, value: [{ status: 'pending' }] });
      expect(await opened.value.updateVideoStatus(1, 'error', 'test')).toMatchObject({ ok: true });
      expect(source.exec('SELECT status FROM videos')[0]?.values).toEqual([['pending']]);
    } finally {
      await factory.dispose();
      await chmod(directory, 0o755);
      source.close();
    }
  });
});
