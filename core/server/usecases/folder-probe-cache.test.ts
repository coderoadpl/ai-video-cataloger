import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ok, type AppError, type Result } from '@core/domain/index.js';

import type { CatalogSearchRow, DirectoryEntry, FileSystemPort } from '../ports.js';
import { FolderProbeCache } from './folder-probe-cache.js';
import { resolveExistingVideoThumbnails } from './search.js';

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
  isVolumeMounted: () => Promise.resolve(ok(true)),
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

  it('prevents an in-flight probe started before invalidateAll from repopulating stale cache state', async () => {
    let resolveStale: ((result: Result<boolean, AppError>) => void) | undefined;
    let callCount = 0;
    const existsSpy = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Result<boolean, AppError>>((resolve) => {
          resolveStale = resolve;
        });
      }
      return Promise.resolve(ok(false));
    });
    const fs = makeFakeFs({ exists: existsSpy });
    const cache = new FolderProbeCache({ folderExistsTtlMs: 15_000 });

    const staleProbe = cache.folderExists(fs, '/media/relocated');
    cache.invalidateAll();
    const freshProbe = cache.folderExists(fs, '/media/relocated');
    expect(await freshProbe).toEqual(ok(false));
    expect(existsSpy).toHaveBeenCalledTimes(2);

    resolveStale?.(ok(true));
    expect(await staleProbe).toEqual(ok(true));
    expect(await cache.folderExists(fs, '/media/relocated')).toEqual(ok(false));
    expect(existsSpy).toHaveBeenCalledTimes(2);
  });

  it('invalidates a single cached directory listing via invalidateDirectory without repopulating from an older in-flight read', async () => {
    let resolveFirst: ((result: Result<DirectoryEntry[], AppError>) => void) | undefined;
    let calls = 0;
    const listSpy = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Result<DirectoryEntry[], AppError>>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(ok<DirectoryEntry[]>([
        { name: 'clip.jpg', path: '/media/trip/.ai-video-cataloger/thumbnails/clip.jpg', kind: 'file' },
      ]));
    });
    const fs = makeFakeFs({ listDirectory: listSpy });
    const cache = new FolderProbeCache({ dirListTtlMs: 15_000 });
    const thumbsDir = '/media/trip/.ai-video-cataloger/thumbnails';

    const first = cache.listDirectoryIndex(fs, thumbsDir);
    cache.invalidateDirectory(thumbsDir);
    const second = await cache.listDirectoryIndex(fs, thumbsDir);
    expect(second.ok && second.value.exact.has('clip.jpg')).toBe(true);

    resolveFirst?.(ok([]));
    await first;

    const after = await cache.listDirectoryIndex(fs, thumbsDir);
    expect(after.ok && after.value.exact.has('clip.jpg')).toBe(true);
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it('falls back to fs.exists for symlink entries in thumbnail listings so broken symlinks return null', async () => {
    const thumbsDir = '/media/trip/.ai-video-cataloger/thumbnails';
    const brokenThumb = `${thumbsDir}/clip.jpg`;
    const validGrid = `${thumbsDir}/clip.grid.jpg`;
    const existsSpy = vi.fn((target: string) => Promise.resolve(ok(target === validGrid)));
    const listSpy = vi.fn(() => Promise.resolve(ok<DirectoryEntry[]>([
      { name: 'clip.jpg', path: brokenThumb, kind: 'symlink' },
      { name: 'clip.grid.jpg', path: validGrid, kind: 'symlink' },
    ])));
    const fs = makeFakeFs({ exists: existsSpy, listDirectory: listSpy });
    const cache = new FolderProbeCache();
    const listing = await cache.listDirectoryIndex(fs, thumbsDir);
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;

    const row: CatalogSearchRow = {
      fingerprint: 'fp-1',
      variantCount: 1,
      fileName: 'clip.mp4',
      finalName: null,
      description: null,
      snippet: '',
      tags: [],
      folder: {
        folderId: 'folder-1',
        currentPath: '/media/trip',
        displayName: 'trip',
        firstSeenAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: '2026-01-01T00:00:00.000Z',
      },
      gps: null,
      missing: false,
      score: 0,
      capturedAt: null,
      place: null,
      width: null,
      height: null,
    };

    const resolved = await resolveExistingVideoThumbnails(
      { fs },
      row,
      true,
      {
        artifactRoot: {
          path: '/media/trip',
          catalogDirectory: '/media/trip/.ai-video-cataloger',
        },
        thumbsListing: listing.value,
        folderProbeCache: cache,
      },
    );

    expect(resolved).toEqual(ok({ thumbnailPath: null, gridThumbnailPath: validGrid }));
    expect(existsSpy).toHaveBeenCalledWith(brokenThumb);
    expect(existsSpy).toHaveBeenCalledWith(validGrid);
  });
});
