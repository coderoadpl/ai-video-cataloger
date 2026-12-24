import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../apps/server/src/app.js';
import { createDeps } from '../../apps/server/src/composition.js';
import { API_ROUTES, collectionOutputSchema, libraryFacetsOutputSchema, libraryPreviewOutputSchema } from '../../core/contract/index.js';
import { explainQueryPlan, nearestRank, recordSql, summarizeTrials } from './measure.js';
import { OFFLINE_MOUNT } from './fixtures/offline-mount.js';
import { TINY_VIDEO } from './fixtures/tiny-video.js';
import { seedSyntheticLibrary, type SyntheticLibraryShape } from './seed-synthetic-library.js';

const SMALL_SHAPE: SyntheticLibraryShape = {
  photos: 240,
  videos: 30,
  folders: 20,
  foldersPerRoot: 5,
  tags: 40,
  people: 6,
  faceObservations: 60,
};

const homes: string[] = [];

const tempHome = async (): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'avc-synthetic-'));
  homes.push(home);
  return home;
};

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const dataOf = async (response: Response): Promise<unknown> => {
  expect(response.status).toBe(200);
  const envelope: unknown = await response.json();
  return typeof envelope === 'object' && envelope !== null && 'data' in envelope ? envelope.data : null;
};

describe('synthetic library', () => {
  it('seeds a library the real routes can read, with offline folders and thumbnails on disk', async () => {
    vi.stubEnv('AI_VIDEO_CATALOGER_DISABLE_KEYCHAIN', '1');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const home = await tempHome();
    const library = await seedSyntheticLibrary({ home, shape: SMALL_SHAPE });
    expect(library.rows).toMatchObject({ photos: 240, videos: 30, faceObservations: 60 });
    expect(library.rows.untaggedPhotos).toBeGreaterThan(0);
    expect(library.rows.geotagged).toBeGreaterThan(0);
    expect(library.folders.some((folder) => !folder.online && folder.path.startsWith(OFFLINE_MOUNT))).toBe(true);
    expect(library.photoSamples.filter((item) => item.online).every((item) => existsSync(item.path))).toBe(true);

    const deps = createDeps({ homeDirectory: home, processName: 'cli', version: 'bench-test' });
    const app = buildApp(deps);
    const recorder = recordSql();
    try {
      const page = collectionOutputSchema.parse(await dataOf(await app.request(
        `${API_ROUTES.libraryCollection.path}?sort=captured_desc&media=all&hideUnavailable=false&hidden=include&limit=50`,
      )));
      expect(page.mediaTotals.video).toBe(30);
      expect(page.items).toHaveLength(50);
      const facets = libraryFacetsOutputSchema.parse(await dataOf(await app.request(API_ROUTES.libraryFacets.path)));
      expect(facets.folders.some((folder) => !folder.online)).toBe(true);
      const video = library.videoSamples.find((item) => item.online);
      const preview = libraryPreviewOutputSchema.parse(await dataOf(await app.request(
        `${API_ROUTES.libraryPreview.path}?fingerprint=${video?.fingerprint ?? ''}`,
      )));
      expect(preview).toMatchObject({ path: video?.path, width: TINY_VIDEO.width, height: TINY_VIDEO.height });
      expect(await deps.media.probe({ videoPath: preview.path })).toMatchObject({
        ok: true, value: { duration: TINY_VIDEO.durationSeconds },
      });
    } finally {
      recorder.stop();
    }
    const pageStatement = recorder.statements().find((statement) => statement.sql.includes('ORDER BY p.captured_at'));
    expect(pageStatement?.calls).toBeGreaterThan(0);
    expect(explainQueryPlan([deps.photos.databasePath()], pageStatement?.sql ?? '').length).toBeGreaterThan(0);
    await deps.catalogs.dispose();
    await deps.photos.dispose();
    await deps.globalCatalog.dispose();
  });

  it('is deterministic for a seed', async () => {
    const [first, second] = [
      await seedSyntheticLibrary({ home: await tempHome(), shape: SMALL_SHAPE }),
      await seedSyntheticLibrary({ home: await tempHome(), shape: SMALL_SHAPE }),
    ];
    expect(second.rows).toEqual(first.rows);
    expect(second.photoSamples.map((item) => item.fingerprint)).toEqual(first.photoSamples.map((item) => item.fingerprint));
  });
});

describe('trial statistics', () => {
  it('uses the nearest rank, so P95 of 30 trials is the 29th', () => {
    const warm = Array.from({ length: 30 }, (_, index) => 30 - index);
    expect(summarizeTrials(99, warm)).toEqual({ coldMs: 99, medianMs: 15, p95Ms: 29, maxMs: 30 });
    expect(nearestRank([], 0.5)).toBe(0);
  });
});
