import { describe, expect, it, vi } from 'vitest';

import type { AppError, CatalogFile, CatalogFolder, FaceObservation, Result } from '@core/domain/index.js';

import { InMemoryFileSystem, InMemoryGlobalCatalogStore, InMemoryPhotosStore } from '../../../test/server/usecases/test-fakes.js';
import type { SubjectKindFilter } from '../ports.js';
import { libraryFacets } from './library-facets.js';

const folderOnline: CatalogFolder = {
  folderId: '11111111-1111-4111-8111-111111111111',
  currentPath: '/media/online',
  displayName: 'online',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const folderOffline: CatalogFolder = {
  folderId: '22222222-2222-4222-8222-222222222222',
  currentPath: '/media/offline',
  displayName: 'offline',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const file = (fingerprint: string, folderId: string): CatalogFile => ({
  fingerprint,
  folderId,
  fileName: `${fingerprint}.mp4`,
  size: 100,
  durationS: null,
  width: null,
  height: null,
  gpsLat: null,
  gpsLon: null,
  processedAt: '2026-01-02T00:00:00.000Z',
  analyzer: null,
  model: null,
  missingAt: null,
  capturedAt: null,
  capturedAtSource: null,
  gpsSource: null,
  gpsAccuracyM: null,
  gpsIntervalKind: null,
  gpsResolvedAt: null,
  place: null,
});

const personRecord = (personId: string, displayName: string | null) => ({
  personId,
  displayName,
  kind: 'face' as const,
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: [],
  exemplarCount: 0,
});

class ObservationScanCountingCatalog extends InMemoryGlobalCatalogStore {
  fullObservationScans = 0;

  override listFaceObservations(
    input: { kind: SubjectKindFilter; fingerprint?: string | undefined; personId?: string | undefined },
  ): Promise<Result<FaceObservation[], AppError>> {
    if (input.fingerprint === undefined && input.personId === undefined) this.fullObservationScans += 1;
    return super.listFaceObservations(input);
  }
}

const deps = (globalCatalog: InMemoryGlobalCatalogStore, fs: InMemoryFileSystem) => ({
  globalCatalog,
  fs,
  photos: new InMemoryPhotosStore(),
});

describe('libraryFacets people ordering', () => {
  it('attaches the People-surface index to unnamed people and sorts named first, then unnamed by that index', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const fs = new InMemoryFileSystem();
    await globalCatalog.upsertFolder(folderOnline);
    await globalCatalog.upsertFile(file('fp-1', folderOnline.folderId));
    await globalCatalog.upsertFile(file('fp-2', folderOnline.folderId));
    await globalCatalog.upsertFile(file('fp-3', folderOnline.folderId));
    await globalCatalog.upsertPerson(personRecord('p-unnamed-a', null));
    await globalCatalog.upsertPerson(personRecord('p-named', 'Alex'));
    await globalCatalog.upsertPerson(personRecord('p-unnamed-b', null));
    await globalCatalog.upsertFaceObservation({
      obsId: 'o1', fingerprint: 'fp-1', kind: 'face', frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 }, embedding: [], quality: 0.9,
      personId: 'p-unnamed-a', cropPath: null, media: 'video',
    });
    await globalCatalog.upsertFaceObservation({
      obsId: 'o2', fingerprint: 'fp-2', kind: 'face', frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 }, embedding: [], quality: 0.9,
      personId: 'p-named', cropPath: null, media: 'video',
    });
    await globalCatalog.upsertFaceObservation({
      obsId: 'o3', fingerprint: 'fp-3', kind: 'face', frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 }, embedding: [], quality: 0.9,
      personId: 'p-unnamed-b', cropPath: null, media: 'video',
    });

    const result = await libraryFacets(deps(globalCatalog, fs));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.people.map((person) => person.personId)).toEqual(['p-named', 'p-unnamed-a', 'p-unnamed-b']);
    expect(result.value.people.find((person) => person.personId === 'p-unnamed-a')?.fallbackIndex).toBe(0);
    expect(result.value.people.find((person) => person.personId === 'p-unnamed-b')?.fallbackIndex).toBe(2);
  });
});

describe('libraryFacets', () => {
  it('does not count people whose only observations are hidden photos', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const photos = new InMemoryPhotosStore();
    const fs = new InMemoryFileSystem();
    await globalCatalog.upsertPerson(personRecord('p-photo-hidden', null));
    await photos.upsertFolder({
      folderId: 'path-aaaaaaaa',
      currentPath: '/media/photos',
      displayName: 'photos',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      defaultConfigId: null,
    });
    await photos.upsertPhoto({
      fingerprint: 'ph-hidden',
      folderId: 'path-aaaaaaaa',
      fileName: 'hidden.jpg',
      currentPath: '/media/photos/hidden.jpg',
      ext: 'jpg',
      size: 100,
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
      exifReadAt: '2026-01-01T00:00:00.000Z',
      proxyState: 'pending',
      proxyWidth: null,
      proxyHeight: null,
      thumbState: 'pending',
      missingAt: null,
      hiddenAt: 1760000000000,
      selectedConfigId: null,
    });
    await globalCatalog.upsertFaceObservation({
      obsId: 'o-hidden-photo', fingerprint: 'ph-hidden', kind: 'face', frameTsS: null,
      bbox: { x: 0, y: 0, width: 1, height: 1 }, embedding: [], quality: 0.9,
      personId: 'p-photo-hidden', cropPath: null, media: 'photo',
    });

    const result = await libraryFacets({ globalCatalog, fs, photos });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.people).toEqual([]);
  });

  it('returns empty facets and zero counts for an empty catalog', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const fs = new InMemoryFileSystem();

    const result = await libraryFacets(deps(globalCatalog, fs));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      tags: [],
      people: [],
      places: [],
      years: [],
      folders: [],
      counts: { total: 0, withGps: 0, withoutCaptureDate: 0, missing: 0, hidden: 0, offlineFolders: 0 },
    });
  });

  it('counts a folder as offline when its path is absent on disk', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const fs = new InMemoryFileSystem();
    fs.addDirectory(folderOnline.currentPath);
    await globalCatalog.upsertFolder(folderOnline);
    await globalCatalog.upsertFolder(folderOffline);
    await globalCatalog.upsertFile(file('fp-1', folderOnline.folderId));
    await globalCatalog.upsertFile(file('fp-2', folderOffline.folderId));

    const result = await libraryFacets(deps(globalCatalog, fs));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.counts.offlineFolders).toBe(1);
    expect(result.value.counts.total).toBe(2);
  });

  it('facets every catalogued folder with its persisted id, path, online flag and file count', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const fs = new InMemoryFileSystem();
    fs.addDirectory(folderOnline.currentPath);
    await globalCatalog.upsertFolder(folderOnline);
    await globalCatalog.upsertFolder(folderOffline);
    await globalCatalog.upsertFile(file('fp-1', folderOnline.folderId));
    await globalCatalog.upsertFile(file('fp-2', folderOnline.folderId));

    const result = await libraryFacets(deps(globalCatalog, fs));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.folders).toEqual([
      { folderId: folderOffline.folderId, displayName: 'offline', currentPath: '/media/offline', online: false, count: 0 },
      { folderId: folderOnline.folderId, displayName: 'online', currentPath: '/media/online', online: true, count: 2 },
    ]);
  });

  it('includes photo folders from photos.db, merges dual paths, and probes only photo roots instead of every subfolder', async () => {
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const photos = new InMemoryPhotosStore();
    const fs = new InMemoryFileSystem();
    fs.addDirectory(folderOnline.currentPath);
    fs.addDirectory('/media/photos');
    await globalCatalog.upsertFolder(folderOnline);
    await globalCatalog.upsertFile(file('fp-1', folderOnline.folderId));
    await photos.startPhotoRun({
      runId: 'run-1',
      root: '/media/photos',
      stage: 'scan',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:01:00.000Z',
      filesTotal: 2,
      filesDone: 2,
      filesSkipped: 0,
      filesFailed: 0,
      lastActivityAt: '2026-01-01T00:01:00.000Z',
      batchJson: null,
    });
    await photos.upsertFolder({
      folderId: 'path-11111111',
      currentPath: '/media/photos/2025-04-07 Zażółć',
      displayName: '2025-04-07 Zażółć',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      defaultConfigId: null,
    });
    await photos.upsertFolder({
      folderId: 'path-22222222',
      currentPath: folderOnline.currentPath,
      displayName: 'online',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      defaultConfigId: null,
    });
    const basePhoto = {
      ext: 'jpg' as const, size: 100, width: null, height: null, orientation: null,
      cameraMake: null, cameraModel: null, lens: null, iso: null, fNumber: null, exposureTime: null,
      exifRating: null, capturedAt: '2026-01-01T00:00:00.000Z', capturedAtSource: 'file_mtime' as const,
      gpsLat: null, gpsLon: null, gpsSource: null, gpsAccuracyM: null, gpsIntervalKind: null, gpsResolvedAt: null,
      placeName: null, placeRegion: null, placeCountry: null, placeCountryCode: null, placeDistanceM: null,
      placeDataset: null, discoveredAt: '2026-01-01T00:00:00.000Z', exifReadAt: '2026-01-01T00:00:00.000Z',
      proxyState: 'done' as const, proxyWidth: 100, proxyHeight: 100, thumbState: 'done' as const,
      missingAt: null, hiddenAt: null, selectedConfigId: null,
    };
    await photos.upsertPhoto({
      ...basePhoto,
      fingerprint: 'ph-1',
      folderId: 'path-11111111',
      fileName: 'a.jpg',
      currentPath: '/media/photos/2025-04-07 Zażółć/a.jpg',
    });
    await photos.upsertPhoto({
      ...basePhoto,
      fingerprint: 'ph-2',
      folderId: 'path-22222222',
      fileName: 'b.jpg',
      currentPath: `${folderOnline.currentPath}/b.jpg`,
    });
    await photos.upsertFolder({
      folderId: 'path-33333333',
      currentPath: '/media/photos/unanalyzed-only',
      displayName: 'unanalyzed-only',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
      defaultConfigId: null,
    });
    await photos.upsertPhoto({
      ...basePhoto,
      fingerprint: 'ph-3',
      folderId: 'path-33333333',
      fileName: 'c.jpg',
      currentPath: '/media/photos/unanalyzed-only/c.jpg',
    });
    await photos.upsertPhoto({
      ...basePhoto,
      fingerprint: 'ph-4',
      folderId: 'path-11111111',
      fileName: 'd.jpg',
      currentPath: '/media/photos/2025-04-07 Zażółć/d.jpg',
      hiddenAt: 1760000000000,
    });
    await photos.upsertAnalysisConfig({
      configId: 'cfg-1',
      descriptorJson: '{}',
      label: 'local · gemma3:4b · pl',
      now: '2026-01-01T00:00:00.000Z',
    });
    for (const fingerprint of ['ph-1', 'ph-2', 'ph-4']) {
      await photos.recordPhotoAnalysis({
        fingerprint,
        configId: 'cfg-1',
        description: 'desc',
        scene: 'other',
        quality: 'good',
        language: 'pl',
        analyzer: 'local',
        model: 'gemma3:4b',
        batchSize: 1,
        usageJson: null,
        tags: ['tag'],
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    }

    const existsSpy = vi.spyOn(fs, 'exists');
    const result = await libraryFacets({ globalCatalog, fs, photos });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.folders).toEqual([
      { folderId: 'path-11111111', displayName: '2025-04-07 Zażółć', currentPath: '/media/photos/2025-04-07 Zażółć', online: true, count: 1, media: 'photo' },
      { folderId: folderOnline.folderId, displayName: 'online', currentPath: '/media/online', online: true, count: 2, media: 'both' },
    ]);
    expect(existsSpy.mock.calls.map(([p]) => p)).not.toContain('/media/photos/2025-04-07 Zażółć');
  });

  it('counts people from the observation summary projection, never by loading every face embedding', async () => {
    const globalCatalog = new ObservationScanCountingCatalog();
    const fs = new InMemoryFileSystem();
    await globalCatalog.upsertFolder(folderOnline);
    await globalCatalog.upsertFile(file('fp-1', folderOnline.folderId));
    await globalCatalog.upsertPerson(personRecord('p-named', 'Alex'));
    await globalCatalog.upsertFaceObservation({
      obsId: 'o1', fingerprint: 'fp-1', kind: 'face', frameTsS: 1,
      bbox: { x: 0, y: 0, width: 1, height: 1 }, embedding: [], quality: 0.9,
      personId: 'p-named', cropPath: null, media: 'video',
    });

    const result = await libraryFacets({ globalCatalog, fs, photos: new InMemoryPhotosStore() });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.people).toEqual([{ personId: 'p-named', kind: 'face', displayName: 'Alex', count: 1, fallbackIndex: 0 }]);
    expect(globalCatalog.fullObservationScans).toBe(0);
  });
});

it('CP-04 uses the aggregate without loading observation summaries or centroids', async () => {
  const catalog = new InMemoryGlobalCatalogStore();
  const people = vi.spyOn(catalog, 'listPeople');
  const observations = vi.spyOn(catalog, 'listFaceObservationSummaries');
  expect((await libraryFacets(deps(catalog, new InMemoryFileSystem()))).ok).toBe(true);
  expect(people).not.toHaveBeenCalled();
  expect(observations).not.toHaveBeenCalled();
});
