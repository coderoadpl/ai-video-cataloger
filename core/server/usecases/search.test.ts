import { describe, expect, it } from 'vitest';

import type { CatalogAnalysis, CatalogFile, CatalogFolder, FaceObservation, Person } from '@core/domain/index.js';

import { InMemoryFileSystem, InMemoryGlobalCatalogStore, InMemoryMedia, InMemoryPhotosStore } from '../../../test/server/usecases/test-fakes.js';
import { libraryCollection } from './collection.js';
import { buildSearchMatch, libraryPreviewDetail, sanitizeSearchQuery, search, type SearchFiltersInput } from './search.js';
import { GRID_THUMBNAIL_GENERATION_VERSION } from './thumbnail.js';

const EMPTY_FILTERS: SearchFiltersInput = {
  tags: [],
  people: [],
  place: null,
  from: null,
  to: null,
  hasGps: null,
  folderId: null,
};

const folderA: CatalogFolder = {
  folderId: '11111111-1111-4111-8111-111111111111',
  currentPath: '/media/online',
  displayName: 'online',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const folderB: CatalogFolder = {
  folderId: '22222222-2222-4222-8222-222222222222',
  currentPath: '/media/offline',
  displayName: 'offline',
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const file = (fingerprint: string, folderId: string, fileName: string): CatalogFile => ({
  fingerprint,
  folderId,
  fileName,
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

const analysis = (
  fingerprint: string,
  input: { finalName?: string; description?: string; transcript?: string; tags?: string[] },
): CatalogAnalysis => ({
  fingerprint,
  finalName: input.finalName ?? null,
  description: input.description ?? null,
  transcript: input.transcript ?? null,
  language: null,
  tags: input.tags ?? [],
});

describe('sanitizeSearchQuery', () => {
  it('ANDs exact terms by default, uses prefix matching when broad is enabled, and preserves sanitized phrases', () => {
    const sanitized = sanitizeSearchQuery(' drone (bay*) -test "golden gate" Łódź ');

    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(sanitized.value.rankingTerms).toEqual(['drone', 'bay', 'test', 'golden', 'gate', 'łódź']);
    expect(buildSearchMatch(sanitized.value.parts, new Map())).toBe(
      'drone AND bay* AND test AND "golden gate" AND łódź',
    );
    expect(buildSearchMatch(sanitized.value.parts, new Map(), { broad: true })).toBe(
      'drone* AND bay* AND test* AND "golden gate" AND łódź*',
    );
  });

  it('rejects syntax-only input before it reaches MATCH', () => {
    expect(sanitizeSearchQuery('*** -- () " "')).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });
});

describe('buildSearchMatch', () => {
  it('matches short words like "koń" exactly by default and expands to prefix only with broad search or an explicit trailing *', () => {
    const exact = sanitizeSearchQuery('koń');
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(buildSearchMatch(exact.value.parts, new Map())).toBe('koń');
    expect(buildSearchMatch(exact.value.parts, new Map(), { broad: true })).toBe('koń*');

    const explicitPrefix = sanitizeSearchQuery('koń*');
    expect(explicitPrefix.ok).toBe(true);
    if (!explicitPrefix.ok) return;
    expect(buildSearchMatch(explicitPrefix.value.parts, new Map())).toBe('koń*');
  });

  it('expands a term into an alternation when it has an alias equivalent (alias -> canonical)', () => {
    const sanitized = sanitizeSearchQuery('dogs');
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(buildSearchMatch(sanitized.value.parts, new Map([['dogs', ['psy']]]))).toBe('(dogs OR psy)');
    expect(buildSearchMatch(sanitized.value.parts, new Map([['dogs', ['psy']]]), { broad: true })).toBe('(dogs* OR psy)');
  });

  it('expands the canonical term back to its aliases (canonical -> alias)', () => {
    const sanitized = sanitizeSearchQuery('psy');
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(buildSearchMatch(sanitized.value.parts, new Map([['psy', ['dogs']]]))).toBe('(psy OR dogs)');
    expect(buildSearchMatch(sanitized.value.parts, new Map([['psy', ['dogs']]]), { broad: true })).toBe('(psy* OR dogs)');
  });

  it('renders a multi-word equivalent as a phrase', () => {
    const sanitized = sanitizeSearchQuery('campervan');
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(buildSearchMatch(sanitized.value.parts, new Map([['campervan', ['camper van']]]))).toBe(
      '(campervan OR "camper van")',
    );
  });

  it('never expands a quoted phrase even when it has a matching alias', () => {
    const sanitized = sanitizeSearchQuery('"dogs"');
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(buildSearchMatch(sanitized.value.parts, new Map([['dogs', ['psy']]]))).toBe('"dogs"');
  });
});

describe('search', () => {
  it('returns ordered hits with online state, tags and gps presence', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addDirectory('/media/online');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFolder(folderB);
    await store.upsertFile({
      ...file('fp-name', folderA.folderId, 'drone-sunset.mp4'),
      gpsLat: 51.1,
      gpsLon: 17.2,
    });
    await store.upsertAnalysis(analysis('fp-name', { transcript: 'quiet audio', tags: ['aerial'] }));
    await store.upsertFile(file('fp-transcript', folderB.folderId, 'clip.mp4'));
    await store.upsertAnalysis(analysis('fp-transcript', { transcript: 'a long drone transcript', tags: ['field'] }));

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'dron', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.results.map((row) => row.fingerprint)).toEqual(['fp-name', 'fp-transcript']);
    expect(result.value.results[0]?.folder.online).toBe(true);
    expect(result.value.results[0]?.folder.offlineReason).toBeNull();
    expect(result.value.results[0]?.variantCount).toBe(1);
    expect(result.value.results[0]?.gps).toEqual({ lat: 51.1, lon: 17.2 });
    expect(result.value.results[1]?.folder.online).toBe(false);
    expect(result.value.results[1]?.folder.offlineReason).toBe('file-missing');
    expect(result.value.results[1]?.tags).toEqual(['field']);
  });

  it('distinguishes a disconnected drive from a folder deleted on a still-mounted volume', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addDirectory('/Volumes/AvcBench');
    const disconnectedFolder: CatalogFolder = {
      folderId: '33333333-3333-4333-8333-333333333333',
      currentPath: '/Volumes/UnmountedDrive/clips',
      displayName: 'clips',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    };
    const deletedFolder: CatalogFolder = {
      folderId: '44444444-4444-4444-8444-444444444444',
      currentPath: '/Volumes/AvcBench/deleted-clips',
      displayName: 'deleted-clips',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    };
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(disconnectedFolder);
    await store.upsertFolder(deletedFolder);
    await store.upsertFile(file('fp-disconnected', disconnectedFolder.folderId, 'ghost.mp4'));
    await store.upsertFile(file('fp-deleted', deletedFolder.folderId, 'ghost2.mp4'));

    const result = await search(
      { globalCatalog: store, fs, media: new InMemoryMedia() },
      { query: null, filters: EMPTY_FILTERS, sort: 'captured_desc', thumbnails: 'existing' as const, limit: 10, offset: 0 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const disconnected = result.value.results.find((row) => row.fingerprint === 'fp-disconnected');
    const deleted = result.value.results.find((row) => row.fingerprint === 'fp-deleted');
    expect(disconnected?.folder.online).toBe(false);
    expect(disconnected?.folder.offlineReason).toBe('drive-disconnected');
    expect(deleted?.folder.online).toBe(false);
    expect(deleted?.folder.offlineReason).toBe('file-missing');
  });

  it('matches on fileName and finalName alone, with no tag/description/transcript overlap', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addDirectory('/media/online');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-original-name', folderA.folderId, 'amber-jellyfish.mp4'));
    await store.upsertAnalysis(analysis('fp-original-name', {}));
    await store.upsertFile(file('fp-final-name', folderA.folderId, 'raw.mp4'));
    await store.upsertAnalysis(analysis('fp-final-name', { finalName: 'crimson-octopus.mp4' }));
    await store.upsertFile(file('fp-unrelated', folderA.folderId, 'other.mp4'));
    await store.upsertAnalysis(analysis('fp-unrelated', { description: 'unrelated clip' }));

    const byFileName = await search(
      { globalCatalog: store, fs, media: new InMemoryMedia() },
      { query: 'jellyfish', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'existing' as const, limit: 10, offset: 0 },
    );
    expect(byFileName.ok && byFileName.value.results.map((row) => row.fingerprint)).toEqual(['fp-original-name']);

    const byFinalName = await search(
      { globalCatalog: store, fs, media: new InMemoryMedia() },
      { query: 'octopus', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'existing' as const, limit: 10, offset: 0 },
    );
    expect(byFinalName.ok && byFinalName.value.results.map((row) => row.fingerprint)).toEqual(['fp-final-name']);
  });

  it('resolves an existing thumbnail path for an online result and null when absent', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/renamed.mp4', { hash: 'fp-thumb' });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/renamed.jpg', { size: 1 });
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFolder(folderB);
    await store.upsertFile(file('fp-thumb', folderA.folderId, 'drone-a.mp4'));
    await store.upsertAnalysis(analysis('fp-thumb', { finalName: 'renamed.mp4', transcript: 'drone', tags: [] }));
    await store.upsertFile(file('fp-nothumb', folderB.folderId, 'drone-b.mp4'));
    await store.upsertAnalysis(analysis('fp-nothumb', { transcript: 'drone', tags: [] }));

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const online = result.value.results.find((row) => row.fingerprint === 'fp-thumb');
    const offline = result.value.results.find((row) => row.fingerprint === 'fp-nothumb');
    expect(online?.thumbnailPath).toBe('/media/online/.ai-video-cataloger/thumbnails/renamed.jpg');
    expect(offline?.thumbnailPath).toBeNull();
  });

  it('generates a missing thumbnail for an online hit with completed analysis', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-lazy-thumb', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-lazy-thumb', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.thumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone.jpg');
    expect(media.thumbnailInputs).toContainEqual({
      videoPath: '/media/online/drone.mp4',
      thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/drone.jpg',
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: false,
      priority: 'foreground',
    });
  });

  it('does not generate a thumbnail for a hit without completed analysis', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-pending', folderA.folderId, 'drone.mp4'));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.thumbnailPath).toBeNull();
    expect(media.thumbnailInputs).toEqual([]);
  });

  it('resolves an existing grid thumbnail path and null when absent', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/renamed.mp4', { hash: 'fp-grid' });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/renamed.grid.jpg', { size: 1 });
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFolder(folderB);
    await store.upsertFile(file('fp-grid', folderA.folderId, 'drone-a.mp4'));
    await store.upsertAnalysis(analysis('fp-grid', { finalName: 'renamed.mp4', transcript: 'drone', tags: [] }));
    await store.upsertFile(file('fp-nogrid', folderB.folderId, 'drone-b.mp4'));
    await store.upsertAnalysis(analysis('fp-nogrid', { transcript: 'drone', tags: [] }));

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const withGrid = result.value.results.find((row) => row.fingerprint === 'fp-grid');
    const withoutGrid = result.value.results.find((row) => row.fingerprint === 'fp-nogrid');
    expect(withGrid?.gridThumbnailPath).toBe('/media/online/.ai-video-cataloger/thumbnails/renamed.grid.jpg');
    expect(withoutGrid?.gridThumbnailPath).toBeNull();
  });

  it('generates a missing grid thumbnail only when a stored analysis frame exists, in ensure mode', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    fs.addFile('/media/online/frames/drone/frame-001.jpg');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-lazy-grid', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-lazy-grid', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.gridThumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg');
    expect(media.thumbnailFromFrameInputs).toContainEqual(expect.objectContaining({
      framePath: '/media/online/frames/drone/frame-001.jpg',
      thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg',
      width: 512,
      height: 512,
      fit: 'cover',
    }));
  });

  it('never generates a grid thumbnail in existing mode', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    fs.addFile('/media/online/frames/drone/frame-001.jpg');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-existing-mode', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-existing-mode', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'existing' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.gridThumbnailPath).toBeNull();
    expect(media.thumbnailFromFrameInputs).toEqual([]);
  });

  it('falls back to seeking the source video for the grid thumb when no frame is stored (native-style variant)', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-no-frame', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-no-frame', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.gridThumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg');
    expect(media.thumbnailFromFrameInputs).toEqual([]);
    expect(media.thumbnailInputs).toContainEqual(expect.objectContaining({
      videoPath: '/media/online/drone.mp4',
      thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg',
      width: 512,
      height: 512,
      fit: 'cover',
    }));
  });

  it('uses a staged-but-unprojected frame for the grid thumb instead of seeking the source video', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    fs.addFile('/media/online/.ai-video-cataloger/artifacts/frames/fp-staged/frm_a/frame-001.jpg');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-staged', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-staged', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result.ok && result.value.results[0]?.gridThumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg');
    expect(media.thumbnailFromFrameInputs).toContainEqual(expect.objectContaining({
      framePath: '/media/online/.ai-video-cataloger/artifacts/frames/fp-staged/frm_a/frame-001.jpg',
      thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg',
    }));
    expect(media.thumbnailInputs.some((input) => input.thumbnailPath === '/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg')).toBe(false);
  });

  it('expands the match handed to the store through a tag alias in both directions', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.aliasTag({ from: 'dogs', to: 'psy' });

    await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'dogs', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });
    expect(store.lastSearchInput?.match).toBe('(dogs OR psy)');

    await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'psy', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });
    expect(store.lastSearchInput?.match).toBe('(psy OR dogs)');

    await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'dogs', broad: true, filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });
    expect(store.lastSearchInput?.match).toBe('(dogs* OR psy)');
  });

  it('propagates an expandTagTerms failure as a failed Result', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    store.expandTagTerms = () => Promise.resolve({ ok: false, error: { code: 'read_error', message: 'boom' } });

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, { query: 'drone', filters: EMPTY_FILTERS, sort: undefined, thumbnails: 'ensure' as const, limit: 10, offset: 0 });

    expect(result).toEqual({ ok: false, error: { code: 'read_error', message: 'boom' } });
  });

  it('passes structured filters through to the store, expanding tags with their aliases', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.aliasTag({ from: 'psy', to: 'dogs' });

    await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, {
      query: null,
      filters: { ...EMPTY_FILTERS, tags: ['dogs'], people: ['person-1'], place: 'wroc', from: '2026-01-01', to: '2026-01-31', hasGps: true, folderId: folderA.folderId },
      sort: 'captured_desc',
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    expect(store.lastSearchInput?.filters).toEqual({
      tagTermSets: [['dogs', 'psy']],
      personIds: ['person-1'],
      place: 'wroc',
      capturedFrom: '2026-01-01',
      capturedTo: '2026-01-31',
      hasGps: true,
      folderId: folderA.folderId,
      excludeFolderIds: [],
      excludeMissing: false,
      hidden: 'exclude',
    });
    expect(store.lastSearchInput?.sort).toBe('captured_desc');
    expect(store.lastSearchInput?.match).toBeNull();
  });

  it('rejects a request with neither a query nor any filter', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, {
      query: null,
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects an explicit relevance sort without a query', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, {
      query: null,
      filters: { ...EMPTY_FILTERS, tags: ['dogs'] },
      sort: 'relevance',
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('allows a Library-style browse-everything request when a sort is stated explicitly', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-browse', folderA.folderId, 'clip.mp4'));

    const result = await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, {
      query: null,
      filters: EMPTY_FILTERS,
      sort: 'captured_desc',
      thumbnails: 'existing',
      limit: 10,
      offset: 0,
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.value.results.map((row) => row.fingerprint)).toEqual(['fp-browse']);
  });

  it('defaults to captured_desc when no query and no explicit sort are given', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);

    await search({ globalCatalog: store, fs, media: new InMemoryMedia() }, {
      query: null,
      filters: { ...EMPTY_FILTERS, tags: ['dogs'] },
      sort: undefined,
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    expect(store.lastSearchInput?.sort).toBe('captured_desc');
  });

  it('an "existing" thumbnails mode never falls through to generation, even with completed analysis', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-existing-only', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-existing-only', { description: 'drone flight' }));

    const result = await search({ globalCatalog: store, fs, media }, {
      query: 'drone',
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'existing',
      limit: 10,
      offset: 0,
    });

    expect(result.ok && result.value.results[0]?.thumbnailPath).toBeNull();
    expect(media.thumbnailInputs).toEqual([]);
  });

  it('an "existing" thumbnails mode still returns an on-disk thumbnail without regenerating it', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/renamed.mp4', { hash: 'fp-existing-hit' });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/renamed.jpg', { size: 1 });
    const media = new InMemoryMedia();
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-existing-hit', folderA.folderId, 'drone-a.mp4'));
    await store.upsertAnalysis(analysis('fp-existing-hit', { finalName: 'renamed.mp4', transcript: 'drone' }));

    const result = await search({ globalCatalog: store, fs, media }, {
      query: 'drone',
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'existing',
      limit: 10,
      offset: 0,
    });

    expect(result.ok && result.value.results[0]?.thumbnailPath).toBe('/media/online/.ai-video-cataloger/thumbnails/renamed.jpg');
    expect(media.thumbnailInputs).toEqual([]);
    const preview = await libraryPreviewDetail({ globalCatalog: store, fs, media }, { fingerprint: 'fp-existing-hit' });
    expect(preview.ok && preview.value.path).toBe('/media/online/renamed.mp4');
  });

  it.each([true, false])('CAT-02 rejects a colliding suggested name when recorded file exists: %s', async (recordedExists) => {
    const fs = new InMemoryFileSystem('/media');
    if (recordedExists) fs.addFile('/media/online/clip.mp4', { hash: 'fp-collision' });
    fs.addFile('/media/online/other.mp4', { hash: 'fp-other' });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/clip.jpg', { size: 1 });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/clip.grid.jpg', { size: 1 });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/other.jpg', { size: 1 });
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/other.grid.jpg', { size: 1 });
    for (const name of ['clip', 'other']) {
      fs.addFile(`/media/online/transcripts/${name}.txt`, { content: `${name} transcript` });
      fs.addFile(`/media/online/transcripts/${name}.json`, { content: JSON.stringify([{ start: 0, end: 2, text: `${name} transcript` }]) });
    }
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-collision', folderA.folderId, 'clip.mp4'));
    await store.upsertAnalysis(analysis('fp-collision', { finalName: 'other.mp4' }));
    const media = new InMemoryMedia(fs);
    media.dimensions.set('/media/online/clip.mp4', { width: 1920, height: 1080 });
    media.dimensions.set('/media/online/other.mp4', { width: 640, height: 480 });
    const result = await search({ globalCatalog: store, fs, media }, {
      query: null, filters: EMPTY_FILTERS, sort: 'captured_desc', thumbnails: 'existing', limit: 10, offset: 0,
    });
    expect(result.ok && result.value.results[0]).toMatchObject({
      thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/clip.jpg',
      gridThumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/clip.grid.jpg',
    });
    const preview = await libraryPreviewDetail({ globalCatalog: store, fs, media }, { fingerprint: 'fp-collision' });
    expect(preview.ok && preview.value).toMatchObject({ path: '/media/online/clip.mp4', width: 1920, transcriptSegments: [{ start: 0, end: 2, text: 'clip transcript' }] });
    const collection = await libraryCollection({ globalCatalog: store, fs, media, photos: new InMemoryPhotosStore() }, {
      query: null, filters: { ...EMPTY_FILTERS, hideUnavailable: false }, sort: 'captured_desc', media: 'video', limit: 10, cursor: null,
    });
    expect(collection.ok && collection.value.items[0]).toMatchObject({ thumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/clip.jpg', gridThumbnailPath: '/media/online/.ai-video-cataloger/thumbnails/clip.grid.jpg' });
  });

  it('resolves the on-disk cover of a file whose analysis carries a final name that was never applied', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone-a.mp4');
    fs.addFile('/media/online/.ai-video-cataloger/thumbnails/drone-a.jpg', { size: 1 });
    const media = new InMemoryMedia(fs);
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-stale-final-name', folderA.folderId, 'drone-a.mp4'));
    await store.upsertAnalysis(analysis('fp-stale-final-name', { finalName: 'renamed.mp4', transcript: 'drone' }));

    const result = await search({ globalCatalog: store, fs, media }, {
      query: 'drone',
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    expect(result.ok && result.value.results[0]?.thumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone-a.jpg');
    expect(media.thumbnailInputs.map((input) => input.thumbnailPath))
      .not.toContain('/media/online/.ai-video-cataloger/thumbnails/drone-a.jpg');
  });

  it('leaves a single cover artifact behind when a stale final name is searched twice', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone-a.mp4');
    const media = new InMemoryMedia(fs);
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-stale-twice', folderA.folderId, 'drone-a.mp4'));
    await store.upsertAnalysis(analysis('fp-stale-twice', { finalName: 'renamed.mp4', description: 'drone flight' }));
    const query = {
      query: 'drone',
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'ensure' as const,
      limit: 10,
      offset: 0,
    };

    const first = await search({ globalCatalog: store, fs, media }, query);
    const second = await search({ globalCatalog: store, fs, media }, query);

    expect(first.ok && first.value.results[0]?.thumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone-a.jpg');
    expect(second.ok && second.value.results[0]?.thumbnailPath)
      .toBe('/media/online/.ai-video-cataloger/thumbnails/drone-a.jpg');
    const covers = await fs.listDirectory('/media/online/.ai-video-cataloger/thumbnails');
    expect(covers.ok && covers.value.map((entry) => entry.name).sort())
      .toEqual(['drone-a.grid.jpg', 'drone-a.jpg']);
  });

  it('returns a native-resolution grid thumbnail when every candidate source is below the grid floor', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addFile('/media/online/drone.mp4');
    fs.addFile('/media/online/frames/drone/frame-001.jpg');
    const media = new InMemoryMedia(fs);
    media.dimensions.set('/media/online/frames/drone/frame-001.jpg', { width: 320, height: 180 });
    media.dimensions.set('/media/online/drone.mp4', { width: 320, height: 180 });
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-tiny-source', folderA.folderId, 'drone.mp4'));
    await store.upsertAnalysis(analysis('fp-tiny-source', { transcript: 'drone' }));

    const result = await search({ globalCatalog: store, fs, media }, {
      query: 'drone',
      filters: EMPTY_FILTERS,
      sort: undefined,
      thumbnails: 'ensure',
      limit: 10,
      offset: 0,
    });

    const gridThumbnailPath = '/media/online/.ai-video-cataloger/thumbnails/drone.grid.jpg';
    expect(result.ok && result.value.results[0]?.gridThumbnailPath).toBe(gridThumbnailPath);
    await expect(fs.isFile(gridThumbnailPath)).resolves.toEqual({ ok: true, value: true });
    expect(media.thumbnailFromFrameInputs.filter((input) => input.thumbnailPath === gridThumbnailPath)).toEqual([
      expect.objectContaining({
        framePath: '/media/online/frames/drone/frame-001.jpg', width: 180, height: 180, fit: 'cover',
      }),
    ]);
    await expect(store.getGridThumbnail(gridThumbnailPath)).resolves.toEqual({
      ok: true,
      value: {
        outputPath: gridThumbnailPath, generationVersion: GRID_THUMBNAIL_GENERATION_VERSION,
        sourcePath: '/media/online/frames/drone/frame-001.jpg', sourceKind: 'frame', primary: true,
      },
    });
  });
});

const personFor = (personId: string, displayName: string | null): Person => ({
  personId,
  displayName,
  kind: 'face',
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: Array.from({ length: 128 }, () => 0.1),
  exemplarCount: 1,
});

const observationFor = (obsId: string, fingerprint: string, personId: string | null): FaceObservation => ({
  obsId,
  fingerprint,
  kind: 'face',
  media: 'video',
  frameTsS: 1,
  bbox: { x: 0, y: 0, width: 10, height: 10 },
  embedding: Array.from({ length: 128 }, () => 0.2),
  quality: 0.9,
  personId,
  cropPath: null,
});

describe('libraryPreviewDetail', () => {
  it('combines file size/duration, the selected transcript and the observed people for a preview', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile({
      ...file('fp-preview', folderA.folderId, 'drone-sunset.mp4'),
      size: 12_582_912,
      durationS: 90,
    });
    await store.upsertAnalysis(analysis('fp-preview', { transcript: 'quiet audio over the bay' }));
    await store.upsertPerson(personFor('person-a', 'Ada'));
    await store.upsertFaceObservation(observationFor('obs-1', 'fp-preview', 'person-a'));

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media: new InMemoryMedia() }, { fingerprint: 'fp-preview' });

    expect(result).toEqual({
      ok: true,
      value: {
        fingerprint: 'fp-preview',
        path: '/media/online/drone-sunset.mp4',
        fileName: 'drone-sunset.mp4',
        size: 12_582_912,
        sizeFormatted: '12.0 MB',
        durationS: 90,
        durationFormatted: '1:30',
        transcript: 'quiet audio over the bay',
        transcriptSegments: null,
        width: null,
        height: null,
        rotation: null,
        people: [{ personId: 'person-a', kind: 'face', displayName: 'Ada', fallbackIndex: 0 }],
        analysis: { label: 'settings partly unknown', createdAt: '2026-01-02T00:00:00.000Z' },
      },
    });
  });

  it('reports the selected variant as the preview analysis provenance', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-preview', folderA.folderId, 'drone-sunset.mp4'));
    await store.upsertVariant({
      ...analysis('fp-preview', {}),
      configId: 'cfg-a',
      descriptor: null,
      analyzer: 'harness',
      model: 'claude-code',
      createdAt: '2026-02-03T09:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    });
    await store.setSelectedVariant('fp-preview', 'cfg-a');

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media: new InMemoryMedia() }, { fingerprint: 'fp-preview' });

    expect(result).toMatchObject({
      ok: true,
      value: { analysis: { label: 'harness / claude-code', createdAt: '2026-02-03T09:00:00.000Z' } },
    });
  });

  it('reports a null preview analysis provenance for a catalogued file with no analysis', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-preview', folderA.folderId, 'drone-sunset.mp4'));

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media: new InMemoryMedia() }, { fingerprint: 'fp-preview' });

    expect(result).toMatchObject({ ok: true, value: { analysis: null } });
  });

  it('reports not_found for an unknown fingerprint', async () => {
    const fs = new InMemoryFileSystem('/media');
    const store = new InMemoryGlobalCatalogStore();

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media: new InMemoryMedia() }, { fingerprint: 'missing' });

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('adds timestamped transcript segments and the source dimensions for an online tile, mirroring the details player', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addDirectory('/media/online');
    fs.addFile('/media/online/transcripts/drone-sunset.txt', { content: 'Hello there.' });
    fs.addFile(
      '/media/online/transcripts/drone-sunset.json',
      { content: JSON.stringify([{ start: 0, end: 2, text: 'Hello there.' }]) },
    );
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-preview', folderA.folderId, 'drone-sunset.mp4'));
    await store.upsertAnalysis(analysis('fp-preview', { transcript: 'Hello there.' }));
    const media = new InMemoryMedia();
    media.dimensions.set('/media/online/drone-sunset.mp4', { width: 720, height: 1280 });

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media }, { fingerprint: 'fp-preview' });

    expect(result).toMatchObject({
      ok: true,
      value: {
        transcriptSegments: [{ start: 0, end: 2, text: 'Hello there.' }],
        width: 720,
        height: 1280,
        rotation: null,
      },
    });
  });

  it('leaves player fields null for an online tile with no transcript artifacts on disk', async () => {
    const fs = new InMemoryFileSystem('/media');
    fs.addDirectory('/media/online');
    const store = new InMemoryGlobalCatalogStore();
    await store.upsertFolder(folderA);
    await store.upsertFile(file('fp-preview', folderA.folderId, 'drone-sunset.mp4'));
    await store.upsertAnalysis(analysis('fp-preview', {}));

    const result = await libraryPreviewDetail({ globalCatalog: store, fs, media: new InMemoryMedia() }, { fingerprint: 'fp-preview' });

    expect(result).toMatchObject({
      ok: true,
      value: { transcriptSegments: null, width: null, height: null, rotation: null },
    });
  });
});
