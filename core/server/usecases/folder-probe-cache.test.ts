import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ok, type AppError, type Result } from '@core/domain/index.js';

import type { DirectoryEntry, FileSystemPort } from '../ports.js';
import { FolderProbeCache } from './folder-probe-cache.js';

const makeFakeFs = (overrides: {
  exists?: (target: string) => Promise<Result<boolean, AppError>>;
  listDirectory?: (target: string) => Promise<Result<DirectoryEntry[], AppError>>;
  readTextFile?: (target: string) => Promise<Result<string | null, AppError>>;
  partialContentHash?: (target: string) => Promise<Result<string | null, AppError>>;
}): FileSystemPort => ({
  cwd: () => '/',
  resolve: (value) => path.resolve(value),
  dirname: (value) => path.dirname(value),
  basename: (value) => path.basename(value),
  basenameWithoutExtension: (value) => path.basename(value, path.extname(value)),
  extname: (value) => path.extname(value),
  join: (...segments) => path.join(...segments),
  isDirectory: () => Promise.resolve(ok(false)),
  isFile: () => Promise.resolve(ok(false)),
  exists: overrides.exists ?? (() => Promise.resolve(ok(false))),
  listDirectory: overrides.listDirectory ?? (() => Promise.resolve(ok([]))),
  stat: () => Promise.resolve(ok({ size: 0, mtimeMs: 0 })),
  readTextFile: overrides.readTextFile ?? (() => Promise.resolve(ok(null))),
  writeTextFile: () => Promise.resolve(ok(undefined)),
  ensureDirectory: () => Promise.resolve(ok(undefined)),
  linkFile: () => Promise.resolve(ok(undefined)),
  copyFile: () => Promise.resolve(ok(undefined)),
  renamePath: () => Promise.resolve(ok(undefined)),
  replaceSqliteDatabase: () => ok(undefined),
  syncFile: () => Promise.resolve(ok(undefined)),
  syncDirectory: () => Promise.resolve(ok(undefined)),
  deleteFile: () => Promise.resolve(ok(undefined)),
  deletePath: () => Promise.resolve(ok(undefined)),
  partialContentHash: overrides.partialContentHash ?? (() => Promise.resolve(ok(null))),
  fullContentHash: () => Promise.resolve(ok(null)),
  isWritable: () => Promise.resolve(ok(false)),
  tempDirectory: () => '/tmp',
  homeDirectory: () => '/home/u',
});

describe('FolderProbeCache', () => {
  it('short-circuits all folders under an offline macOS /Volumes share in a single exists probe', async () => {
    const existsSpy = vi.fn((target: string) => Promise.resolve(ok(target !== '/Volumes/test-volume-1')));
    const listSpy = vi.fn(() => Promise.resolve(ok<DirectoryEntry[]>([])));
    const fs = makeFakeFs({ exists: existsSpy, listDirectory: listSpy });
    const cache = new FolderProbeCache();

    const folders = Array.from({ length: 12 }, (_, index) => `/Volumes/test-volume-1/2026/trip-${String(index)}`);
    const result = await cache.batchFoldersOnline(fs, folders);

    expect(result.ok).toBe(true);
    if (result.ok) {
      for (const folder of folders) expect(result.value.get(folder)).toBe(false);
    }
    expect(existsSpy).toHaveBeenCalledTimes(1);
    expect(existsSpy).toHaveBeenCalledWith('/Volumes/test-volume-1');
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('batches sibling folders via a single parent listDirectory call and falls back to exists for symlinks', async () => {
    const existsSpy = vi.fn((target: string) => Promise.resolve(ok(target === '/media/2026/link-trip')));
    const listSpy = vi.fn((dir: string) => {
      if (dir !== '/media/2026') return Promise.resolve(ok<DirectoryEntry[]>([]));
      return Promise.resolve(ok<DirectoryEntry[]>([
        { name: 'trip-a', path: '/media/2026/trip-a', kind: 'directory' },
        { name: 'trip-b', path: '/media/2026/trip-b', kind: 'directory' },
        { name: 'link-trip', path: '/media/2026/link-trip', kind: 'symlink' },
      ]));
    });
    const fs = makeFakeFs({ exists: existsSpy, listDirectory: listSpy });
    const cache = new FolderProbeCache();

    const result = await cache.batchFoldersOnline(fs, [
      '/media/2026/trip-a',
      '/media/2026/trip-b',
      '/media/2026/missing-trip',
      '/media/2026/link-trip',
    ]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.get('/media/2026/trip-a')).toBe(true);
      expect(result.value.get('/media/2026/trip-b')).toBe(true);
      expect(result.value.get('/media/2026/missing-trip')).toBe(false);
      expect(result.value.get('/media/2026/link-trip')).toBe(true);
    }
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(existsSpy).toHaveBeenCalledTimes(1);
    expect(existsSpy).toHaveBeenCalledWith('/media/2026/link-trip');
  });

  it('coalesces concurrent probes, caches within TTL, and refreshes after invalidateAll or expiry', async () => {
    let clock = 1_000;
    let online = true;
    const existsSpy = vi.fn(() => Promise.resolve(ok(online)));
    const fs = makeFakeFs({ exists: existsSpy });
    const cache = new FolderProbeCache({ folderExistsTtlMs: 5_000, now: () => clock });

    const [first, second] = await Promise.all([
      cache.folderExists(fs, '/media/trip'),
      cache.folderExists(fs, '/media/trip'),
    ]);
    expect(first).toEqual(ok(true));
    expect(second).toEqual(ok(true));
    expect(existsSpy).toHaveBeenCalledTimes(1);

    online = false;
    expect(await cache.folderExists(fs, '/media/trip')).toEqual(ok(true));
    expect(existsSpy).toHaveBeenCalledTimes(1);

    cache.invalidateAll();
    expect(await cache.folderExists(fs, '/media/trip')).toEqual(ok(false));
    expect(existsSpy).toHaveBeenCalledTimes(2);

    online = true;
    clock += 5_001;
    expect(await cache.folderExists(fs, '/media/trip')).toEqual(ok(true));
    expect(existsSpy).toHaveBeenCalledTimes(3);
  });
});
