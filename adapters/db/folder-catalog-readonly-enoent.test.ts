import { accessSync, constants, mkdirSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FileSystemModule = Record<string, unknown> & {
  accessSync: typeof accessSync;
  mkdirSync: typeof mkdirSync;
};

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<FileSystemModule>();
  return {
    ...actual,
    accessSync: vi.fn(actual.accessSync),
    mkdirSync: vi.fn(actual.mkdirSync),
  };
});

vi.mock('./sqlite-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof sqlite>();
  return { ...actual, openFolderDatabase: vi.fn(actual.openFolderDatabase) };
});

import { SqliteCatalogRepositoryFactory } from './folder-catalog.js';
import * as sqlite from './sqlite-client.js';

const roots: string[] = [];
const mockedAccessSync = vi.mocked(accessSync);
const mockedMkdirSync = vi.mocked(mkdirSync);
const mockedOpenFolderDatabase = vi.mocked(sqlite.openFolderDatabase);

describe('SqliteCatalogRepositoryFactory masked read-only errors', () => {
  beforeEach(() => {
    mockedAccessSync.mockReset();
    mockedMkdirSync.mockReset();
    mockedOpenFolderDatabase.mockReset();
  });

  afterEach(async () => {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    roots.length = 0;
  });

  it('switches to index-only when ENOENT masks a write rejection on the nearest existing ancestor', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    mockedMkdirSync.mockImplementationOnce(() => {
      throw errno('ENOENT');
    });
    mockedAccessSync.mockImplementationOnce((target, mode) => {
      expect(target).toBe(folder);
      expect(mode).toBe(constants.W_OK);
      throw errno('EROFS');
    });

    expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    expect(opened.value.writable()).toBe(false);
    expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    expect(mockedMkdirSync).toHaveBeenCalledTimes(1);
    await factory.dispose();
  });

  it('keeps genuine ENOENT on a writable tree as an internal error', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    mockedMkdirSync.mockImplementationOnce(() => {
      throw errno('ENOENT');
    });

    expect(await opened.value.clearVideos()).toMatchObject({
      ok: false, error: { code: 'internal', details: { code: 'ENOENT' } },
    });
    expect(opened.value.writable()).toBe(true);
    await factory.dispose();
  });

  it.each(['EACCES', 'EROFS', 'EPERM'])('classifies a write-time %s as read-only without re-probing', async (code) => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    mockedAccessSync.mockClear();
    mockedMkdirSync.mockImplementationOnce(() => {
      throw errno(code);
    });

    expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    expect(opened.value.writable()).toBe(false);
    expect(mockedAccessSync).not.toHaveBeenCalled();
    await factory.dispose();
  });

  it.each([8, 14, 8 | (3 << 8)])('uses writability to classify SQLite error code %d', async (errcode) => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    const error = Object.assign(new Error('SQLite write failed'), { code: 'ERR_SQLITE_ERROR', errcode });
    mockedOpenFolderDatabase.mockImplementationOnce(() => { throw error; });

    expect(await opened.value.clearVideos()).toMatchObject({ ok: false, error: { code: 'internal', details: { errcode } } });
    expect(opened.value.writable()).toBe(true);

    mockedOpenFolderDatabase.mockImplementationOnce(() => { throw error; });
    mockedAccessSync.mockImplementationOnce(() => { throw errno('EROFS'); });
    expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    expect(opened.value.writable()).toBe(false);
    await factory.dispose();
  });

  it('does not recreate a database removed between the read existence check and connection open', async () => {
    const folder = await tempRoot();
    const factory = new SqliteCatalogRepositoryFactory();
    const opened = await factory.open(folder);
    if (!opened.ok) throw new Error(opened.error.message);
    expect(await opened.value.clearVideos()).toEqual({ ok: true, value: { cleared: 0 } });
    const databasePath = opened.value.databasePath();
    if (databasePath === null) throw new Error('Expected a database path');
    const actual = await vi.importActual<typeof sqlite>('./sqlite-client.js');
    mockedOpenFolderDatabase.mockImplementationOnce((filename) => {
      rmSync(databasePath);
      return actual.openFolderDatabase(filename);
    });

    expect(await opened.value.listVideos()).toEqual({ ok: true, value: [] });
    expect(await factory.openIfExists(folder)).toEqual({ ok: true, value: null });
    await factory.dispose();
  });
});

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-db-masked-ro-'));
  roots.push(root);
  return root;
};

const errno = (code: string): Error & { code: string } => Object.assign(new Error(code), { code });
