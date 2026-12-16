import { describe, expect, it, vi } from 'vitest';

import { ok } from '@core/domain/index.js';
import type { GlobalCatalogStore, PhotosStore } from '@core/server/index.js';

import { buildApp } from './app.js';
import { createInMemoryDeps } from './test-support/in-memory-deps.js';

describe('GET /api/catalog/locations', () => {
  it('returns an empty locations envelope for an empty catalog', async () => {
    const app = buildApp(createInMemoryDeps({ version: '4.5.6' }));

    const response = await app.request('/api/catalog/locations');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { totalFiles: 0, locatedFiles: 0, totalPhotos: 0, locatedPhotos: 0, folders: {}, locations: [] },
    });
  });

  it('caches locations by store revision and invalidates on revision change, folder online toggle, or null revision', async () => {
    let catalogRevision: string | null = '1:1:1';
    let photosRevision: string | null = '1:1:1';
    let folderExists = true;
    const deps = createInMemoryDeps({ version: '4.5.6' });
    const globalCatalog: GlobalCatalogStore = deps.globalCatalog;
    const photos: PhotosStore = deps.photos;
    globalCatalog.stateRevision = () => catalogRevision;
    photos.stateRevision = () => photosRevision;
    const baseExists = deps.fs.exists.bind(deps.fs);
    deps.fs.exists = async (target) =>
      target === '/media/trip' ? ok(folderExists) : baseExists(target);

    await deps.globalCatalog.upsertFolder({
      folderId: 'path-01234567',
      currentPath: '/media/trip',
      displayName: 'trip',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    });
    await deps.globalCatalog.upsertFile({
      fingerprint: 'fp-1',
      folderId: 'path-01234567',
      fileName: 'clip.mp4',
      size: 100,
      durationS: 5,
      width: null,
      height: null,
      capturedAt: null,
      capturedAtSource: null,
      processedAt: '2026-01-01T00:00:00.000Z',
      analyzer: 'local',
      model: 'test',
      gpsLat: 50.06,
      gpsLon: 19.94,
      gpsSource: 'camera',
      gpsAccuracyM: null,
      gpsIntervalKind: null,
      gpsResolvedAt: null,
      missingAt: null,
      place: null,
    });

    const listSpy = vi.spyOn(deps.globalCatalog, 'listLocations');
    const app = buildApp(deps);

    const first = await app.request('/api/catalog/locations');
    expect(first.status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(1);

    const cached = await app.request('/api/catalog/locations');
    expect(cached.status).toBe(200);
    expect(await cached.json()).toEqual(await first.json());
    expect(listSpy).toHaveBeenCalledTimes(1);

    folderExists = false;
    const afterOffline = await app.request('/api/catalog/locations');
    expect(afterOffline.status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(2);

    catalogRevision = '1:2:1';
    const afterRevision = await app.request('/api/catalog/locations');
    expect(afterRevision.status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(3);

    photosRevision = null;
    const detachedFirst = await app.request('/api/catalog/locations');
    const detachedSecond = await app.request('/api/catalog/locations');
    expect(detachedFirst.status).toBe(200);
    expect(detachedSecond.status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(5);
  });

  it('excludes Null Island (0, 0) coordinates from catalog locations and located counts', async () => {
    const deps = createInMemoryDeps({ version: '4.5.6' });
    await deps.globalCatalog.upsertFolder({
      folderId: 'path-00000001',
      currentPath: '/media/trip',
      displayName: 'trip',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    });
    await deps.globalCatalog.upsertFile({
      fingerprint: 'fp-null-video',
      folderId: 'path-00000001',
      fileName: 'zero.mp4',
      size: 100,
      durationS: 5,
      width: null,
      height: null,
      capturedAt: null,
      capturedAtSource: null,
      processedAt: '2026-01-01T00:00:00.000Z',
      analyzer: 'local',
      model: 'test',
      gpsLat: 0,
      gpsLon: 0,
      gpsSource: 'camera',
      gpsAccuracyM: null,
      gpsIntervalKind: null,
      gpsResolvedAt: null,
      missingAt: null,
      place: null,
    });
    await deps.globalCatalog.upsertFile({
      fingerprint: 'fp-real-video',
      folderId: 'path-00000001',
      fileName: 'real.mp4',
      size: 100,
      durationS: 5,
      width: null,
      height: null,
      capturedAt: null,
      capturedAtSource: null,
      processedAt: '2026-01-01T00:00:00.000Z',
      analyzer: 'local',
      model: 'test',
      gpsLat: 50.06,
      gpsLon: 19.94,
      gpsSource: 'camera',
      gpsAccuracyM: null,
      gpsIntervalKind: null,
      gpsResolvedAt: null,
      missingAt: null,
      place: null,
    });

    const app = buildApp(deps);
    const response = await app.request('/api/catalog/locations');
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      ok: true,
      data: {
        totalFiles: 2,
        locatedFiles: 1,
        locations: [expect.objectContaining({ fingerprint: 'fp-real-video' })],
      },
    });
  });
});

describe('GET /api/faces/people cache', () => {
  it('caches people by store revision and invalidates on revision change, faces_enabled toggle, or null revision', async () => {
    let catalogRevision: string | null = '1:1:1';
    const photosRevision: string | null = '1:1:1';
    const deps = createInMemoryDeps({ version: '4.5.6' });
    const globalCatalog: GlobalCatalogStore = deps.globalCatalog;
    const photos: PhotosStore = deps.photos;
    globalCatalog.stateRevision = () => catalogRevision;
    photos.stateRevision = () => photosRevision;
    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');

    const listPeopleSpy = vi.spyOn(deps.globalCatalog, 'listPeople');
    const app = buildApp(deps);

    const first = await app.request('/api/faces/people');
    expect(first.status).toBe(200);
    expect(listPeopleSpy).toHaveBeenCalledTimes(1);

    const cached = await app.request('/api/faces/people');
    expect(cached.status).toBe(200);
    expect(await cached.json()).toEqual(await first.json());
    expect(listPeopleSpy).toHaveBeenCalledTimes(1);

    catalogRevision = '1:2:1';
    const afterRevision = await app.request('/api/faces/people');
    expect(afterRevision.status).toBe(200);
    expect(listPeopleSpy).toHaveBeenCalledTimes(2);

    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'false');
    const disabled = await app.request('/api/faces/people');
    expect(disabled.status).toBe(409);

    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');
    catalogRevision = null;
    const detachedFirst = await app.request('/api/faces/people');
    const detachedSecond = await app.request('/api/faces/people');
    expect(detachedFirst.status).toBe(200);
    expect(detachedSecond.status).toBe(200);
    expect(listPeopleSpy).toHaveBeenCalledTimes(4);
  });
});
