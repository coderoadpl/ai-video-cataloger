import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { API_ROUTES, collectionOutputSchema, libraryFacetsOutputSchema, libraryPreviewOutputSchema } from '@core/contract/index.js';
import { derivedFolderId, type AppError, type Result } from '@core/domain/index.js';

import { NodeFileSystemPort } from '../adapters/fs/index.js';
import { openReadOnlyDatabase } from '../adapters/db/sqlite-client.js';
import { catalogMediaRoots, resolveScopedMediaFile, type MediaRoot } from '../apps/desktop/src/media-scope.js';
import { buildApp } from '../apps/server/src/app.js';
import { createDeps, type AppDeps } from '../apps/server/src/composition.js';
import { buildSpatialIndex, visibleClusters, type LocatedItem, type SpatialIndex } from '../apps/web/src/features/map/core/cluster.js';
import { project } from '../apps/web/src/features/map/core/projection.js';
import { batchFoldersOnline, FolderProbeCache } from '../core/server/usecases/folder-probe-cache.js';
import { photoArtifactsRoot, photoGridThumbPath } from '../core/server/usecases/photo-artifacts.js';
import { createDeepScroll, type DeepScroll, type ScrolledPage } from './bench/deep-scroll.js';
import { TINY_VIDEO } from './bench/fixtures/tiny-video.js';
import { explainQueryPlan, recordSql, summarizeTrials, type RecordedStatement, type TrialSummary } from './bench/measure.js';
import { seedSyntheticLibrary, type SyntheticItem, type SyntheticLibrary } from './bench/seed-synthetic-library.js';

process.env.AI_VIDEO_CATALOGER_DISABLE_KEYCHAIN = '1';

const PAGE_SIZE = 200;
const PROFILE_TRIALS = 3;

const { values: options } = parseArgs({
  options: {
    trials: { type: 'string', default: '30' },
    only: { type: 'string', default: '' },
    json: { type: 'string', default: '' },
    keep: { type: 'boolean', default: false },
    plans: { type: 'boolean', default: false },
  },
});
const warmTrials = Number.parseInt(options.trials, 10);
const COLD_TRIALS = 1;
const runsPerScenario = COLD_TRIALS + warmTrials + PROFILE_TRIALS;

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

interface Session {
  deps: AppDeps;
  request: (url: string) => Promise<Uint8Array>;
  dispose: () => Promise<void>;
}

const openSession = (home: string): Session => {
  const warn = console.warn;
  console.warn = () => undefined;
  const deps = createDeps({ homeDirectory: home, processName: 'gui', version: 'bench' });
  console.warn = warn;
  const app = buildApp(deps);
  return {
    deps,
    request: async (url) => {
      const response = await app.request(url);
      const body = new Uint8Array(await response.arrayBuffer());
      if (response.status !== 200) throw new Error(`${url} answered ${String(response.status)}: ${Buffer.from(body).toString('utf8').slice(0, 300)}`);
      return body;
    },
    dispose: async () => {
      await deps.catalogs.dispose();
      await deps.photos.dispose();
      await deps.globalCatalog.dispose();
    },
  };
};

const totalSchema = z.object({ total: z.number() });

const parseData = (body: Uint8Array): unknown => {
  const envelope: unknown = JSON.parse(Buffer.from(body).toString('utf8'));
  if (typeof envelope !== 'object' || envelope === null || !('data' in envelope)) throw new Error('Expected a success envelope');
  return envelope.data;
};

interface Trial {
  session: Session;
  index: number;
}

interface Scenario {
  group: string;
  label: string;
  freshSessionPerTrial?: boolean;
  before?: (trial: Trial) => Promise<void> | void;
  run: (trial: Trial) => Promise<number> | number;
  after?: () => Promise<void> | void;
  verify?: (session: Session) => Promise<void>;
  evidence?: () => string;
}

interface ScenarioReport extends TrialSummary {
  group: string;
  label: string;
  payloadBytes: number;
  sqlShare: number;
  statements: RecordedStatement[];
}

const at = <T>(values: readonly T[], index: number): T => {
  const value = values[index % values.length];
  if (value === undefined) throw new Error('The benchmark needs a non-empty sample');
  return value;
};

const collectionUrl = (filters: Record<string, string> = {}): string =>
  `${API_ROUTES.libraryCollection.path}?${new URLSearchParams({
    sort: 'captured_desc', media: 'all', hideUnavailable: 'false', hidden: 'exclude', limit: String(PAGE_SIZE), ...filters,
  }).toString()}`;

const searchUrl = (query: string): string =>
  `${API_ROUTES.searchQuery.path}?${new URLSearchParams({ query, limit: '50', offset: '0', thumbnails: 'existing', hidden: 'exclude' }).toString()}`;

const landWrite = async (library: SyntheticLibrary, { session, index }: Trial): Promise<void> => {
  const photo = at(library.photoSamples, index * 13);
  unwrap(await session.deps.photos.recordPhotoAnalysis({
    fingerprint: photo.fingerprint,
    configId: library.photoConfigId,
    description: `Nowy opis zdjęcia ${String(index)}, a new description of the photo`,
    scene: 'outdoor',
    quality: 'good',
    language: 'pl',
    analyzer: 'harness',
    model: 'synthetic',
    batchSize: 1,
    createdAt: '2025-02-01T00:00:00.000Z',
    usageJson: null,
    tags: [at(library.tags, index), at(library.tags, index + 7)],
  }));
  const video = at(library.videoSamples, index);
  unwrap(await session.deps.globalCatalog.recordGridThumbnail({
    outputPath: `${video.path}.grid.jpg`, generationVersion: 1, sourcePath: video.path, sourceKind: 'video', primary: true,
  }));
};

const collectionScenarios = (library: SyntheticLibrary, folderIds: readonly string[]): Scenario[] => {
  const monthRange = (index: number): Record<string, string> => {
    const year = 2005 + (index * 7) % 20;
    return { from: `${String(year)}-03-01`, to: `${String(year)}-09-30` };
  };
  const filtered = (label: string, filters: (index: number) => Record<string, string>): Scenario => ({
    group: 'Collection',
    label,
    run: async ({ session, index }) => (await session.request(collectionUrl(filters(index)))).byteLength,
  });
  const deepScroll = (sort: string): Scenario => {
    let scroll: DeepScroll<ScrolledPage & { byteLength: number }> | null = null;
    return {
      group: 'Collection',
      label: `deep scroll, ${sort}, last pages of the walk`,
      before: async ({ session }) => {
        if (scroll !== null) return;
        scroll = createDeepScroll({
          pageSize: PAGE_SIZE,
          measuredPages: runsPerScenario,
          loadPage: async (cursor) => {
            const body = await session.request(collectionUrl(cursor === null ? { sort } : { sort, cursor }));
            const { total, items, nextCursor } = collectionOutputSchema.parse(parseData(body));
            return { total, nextCursor, fingerprints: items.map((item) => item.fingerprint), byteLength: body.byteLength };
          },
        });
        await scroll.position();
      },
      run: async () => {
        if (scroll === null) throw new Error('The deep scroll has no starting position');
        return (await scroll.advance()).byteLength;
      },
      evidence: () => scroll?.summary() ?? 'not run',
    };
  };
  return [
    filtered('first page', () => ({})),
    { ...filtered('first page, after a write', () => ({})), before: (trial) => landWrite(library, trial) },
    deepScroll('captured_desc'),
    deepScroll('name_asc'),
    filtered('photos only, oldest first', () => ({ media: 'photo', sort: 'captured_asc' })),
    filtered('folder filter', (index) => ({ folderId: at(folderIds, index * 11) })),
    filtered('date range filter', monthRange),
    filtered('tag filter', (index) => ({ tags: at(library.tags, index * 3) })),
    filtered('tag + date range', (index) => ({ tags: at(library.tags, index), ...monthRange(index) })),
    filtered('folder + tag', (index) => ({ folderId: at(folderIds, index * 5), tags: at(library.tags, index) })),
    {
      group: 'Collection',
      label: 'untagged photos (direct SQL, no route offers it)',
      run: ({ session }) => {
        const client = openReadOnlyDatabase(session.deps.photos.databasePath());
        try {
          return client.exec(`SELECT p.fingerprint FROM photos p
            WHERE p.missing_at IS NULL AND p.hidden_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM photo_file_tags pft WHERE pft.fingerprint = p.fingerprint)
            ORDER BY p.captured_at DESC, p.fingerprint LIMIT 200`)[0]?.values.length ?? 0;
        } finally {
          client.close();
        }
      },
    },
  ];
};

const searchScenarios = (): Scenario[] => {
  const prefixes = ['wak*', 'zdj*', 'uśm*', 'chr*', 'sun*', 'gór*', 'mount*', 'świ*', 'bir*', 'jez*'];
  const phrases = ['wakacje rodzina', 'zachód słońca plaża', 'golden light beach', 'birthday cake', 'góry śnieg szlak', 'family walk forest'];
  const queried = (label: string, queries: readonly string[], url: (query: string) => string): Scenario => ({
    group: 'Search',
    label,
    run: async ({ session, index }) => (await session.request(url(at(queries, index)))).byteLength,
    verify: async (session) => {
      for (const query of queries) {
        const { total } = totalSchema.parse(parseData(await session.request(url(query))));
        if (total === 0) throw new Error(`${label}: "${query}" matches nothing in the synthetic library`);
      }
    },
  });
  return [
    queried('prefix, search route', prefixes, searchUrl),
    queried('multi-word, search route', phrases, searchUrl),
    queried('prefix, Collection grid', prefixes, (query) => collectionUrl({ query })),
    queried('multi-word, Collection grid', phrases, (query) => collectionUrl({ query })),
  ];
};

const previewScenarios = (library: SyntheticLibrary): Scenario[] => {
  const fs = new NodeFileSystemPort({ workingDirectory: library.home, homeDirectory: library.home });
  const localVideos = library.videoSamples.filter((item) => item.online);
  const probedVideos = new Set<string>();
  const localPhotos = library.photoSamples.filter((item) => item.online);
  const offlinePhotos = library.photoSamples.filter((item) => !item.online);
  const mediaRoots = (): readonly MediaRoot[] => {
    const folders = library.folders.map((folder) => folder.path);
    return catalogMediaRoots(library.home, folders.map((folder) => derivedFolderId(path.resolve(folder))), folders);
  };
  const resolvePage = async (paths: readonly string[], expectFound: boolean): Promise<number> => {
    const roots = mediaRoots();
    const resolved = await Promise.all(paths.map((target) => resolveScopedMediaFile(target, null, roots)));
    if (resolved.some((entry) => (entry !== null) !== expectFound)) throw new Error('Unexpected media resolution');
    return 0;
  };
  const pageOf = (items: readonly SyntheticItem[], index: number): SyntheticItem[] =>
    Array.from({ length: PAGE_SIZE }, (_, offset) => at(items, index * 31 + offset));
  return [
    {
      group: 'Preview',
      label: 'photo detail',
      run: async ({ session, index }) =>
        (await session.request(`${API_ROUTES.photosDetail.path}?fingerprint=${at(library.photoSamples, index * 7).fingerprint}`)).byteLength,
    },
    {
      group: 'Preview',
      label: 'video preview',
      run: async ({ session, index }) => {
        const video = at(localVideos, index * 7);
        const body = await session.request(`${API_ROUTES.libraryPreview.path}?fingerprint=${video.fingerprint}`);
        const { path: previewPath, width, height } = libraryPreviewOutputSchema.parse(parseData(body));
        if (previewPath !== video.path || width !== TINY_VIDEO.width || height !== TINY_VIDEO.height) {
          throw new Error(`The preview of ${video.path} was not probed as a video: ${String(width)}x${String(height)}`);
        }
        probedVideos.add(video.path);
        return body.byteLength;
      },
      verify: async (session) => {
        for (const videoPath of probedVideos) {
          const { duration } = unwrap(await session.deps.media.probe({ videoPath }));
          if (duration !== TINY_VIDEO.durationSeconds) throw new Error(`${videoPath} has no video duration: ${String(duration)}`);
        }
      },
      evidence: () =>
        `${String(probedVideos.size)} distinct files probed as ${String(TINY_VIDEO.width)}x${String(TINY_VIDEO.height)} video lasting ${String(TINY_VIDEO.durationSeconds)} s`,
    },
    {
      group: 'Preview',
      label: 'media:// scope, 200 cached thumbnails',
      run: ({ session, index }) => {
        const artifacts = photoArtifactsRoot(fs, session.deps.photos);
        return resolvePage(pageOf(library.photoSamples, index).map((item) => photoGridThumbPath(fs, artifacts, item.fingerprint)), true);
      },
    },
    {
      group: 'Preview',
      label: 'media:// scope, 200 online originals',
      run: ({ index }) => resolvePage(pageOf(localPhotos, index).map((item) => item.path), true),
    },
    {
      group: 'Preview',
      label: 'media:// scope, 200 originals on an offline mount',
      run: ({ index }) => resolvePage(pageOf(offlinePhotos, index).map((item) => item.path), false),
    },
    {
      group: 'Preview',
      label: 'folder reachability, 500 roots, empty probe cache',
      run: async () => unwrap(await batchFoldersOnline(fs, library.folders.map((folder) => folder.path), new FolderProbeCache())).size,
    },
  ];
};

const mapScenarios = (library: SyntheticLibrary): Scenario[] => {
  let located: LocatedItem[] = [];
  let index: SpatialIndex = null;
  const loadPins = async ({ session }: Trial): Promise<void> => {
    if (located.length > 0) return;
    const data = API_ROUTES.catalogLocations.output.parse(parseData(await session.request(API_ROUTES.catalogLocations.path)));
    located = data.locations.map((pin) => ({ id: pin.fingerprint, lon: pin.lon, lat: pin.lat }));
    index = buildSpatialIndex(located);
  };
  const clusters = (label: string, scale: number): Scenario => ({
    group: 'Map',
    label,
    before: loadPins,
    run: ({ index: trial }) => {
      const center = project(at(located, trial * 997));
      return visibleClusters(index, { width: 1440, height: 900, scale, centerX: center.x, centerY: center.y }).length;
    },
  });
  const locations: Scenario = {
    group: 'Map',
    label: 'pins route, unchanged library',
    run: async ({ session }) => (await session.request(API_ROUTES.catalogLocations.path)).byteLength,
  };
  return [
    locations,
    { ...locations, label: 'pins route, after a write', before: (trial) => landWrite(library, trial) },
    { group: 'Map', label: 'spatial index build', before: loadPins, run: () => (buildSpatialIndex(located) === null ? 0 : located.length) },
    clusters('clusters, whole world', 1),
    clusters('clusters, one country', 32),
    clusters('clusters, one city', 1024),
  ];
};

const peopleScenarios = (library: SyntheticLibrary): Scenario[] => {
  const people: Scenario = {
    group: 'People',
    label: 'people list, unchanged library',
    run: async ({ session }) => (await session.request(`${API_ROUTES.facesPeople.path}?kind=face`)).byteLength,
  };
  return [
    people,
    { ...people, label: 'people list, after a write', before: (trial) => landWrite(library, trial) },
    {
      group: 'People',
      label: 'person detail (Collection by person)',
      run: async ({ session, index }) => (await session.request(collectionUrl({ people: at(library.people, index * 4) }))).byteLength,
    },
  ];
};

const contentionScenarios = (library: SyntheticLibrary): Scenario[] => {
  const contended = (label: string, url: (index: number) => string): Scenario => {
    let writer: { stop: () => Promise<void>; session: Session } | null = null;
    const stopWriter = async (): Promise<void> => {
      await writer?.stop();
      writer = null;
    };
    return {
      group: 'Under writes',
      label,
      before: async ({ session }) => {
        if (writer?.session === session) return;
        await stopWriter();
        let running = true;
        const loop = (async () => {
          for (let index = 0; running; index += 1) {
            await landWrite(library, { session, index });
            await sleep(2);
          }
        })();
        writer = { session, stop: async () => { running = false; await loop; } };
      },
      run: async ({ session, index }) => (await session.request(url(index))).byteLength,
      after: stopWriter,
    };
  };
  return [
    contended('first Collection page', () => collectionUrl()),
    contended('facets', () => API_ROUTES.libraryFacets.path),
    contended('multi-word search', (index) => searchUrl(at(['wakacje rodzina', 'golden light', 'góry śnieg'], index))),
  ];
};

const bootstrapScenarios = (library: SyntheticLibrary): Scenario[] => {
  const facets: Scenario = {
    group: 'Open',
    label: 'facets, unchanged library',
    run: async ({ session }) => (await session.request(API_ROUTES.libraryFacets.path)).byteLength,
  };
  return [
    {
      group: 'Open',
      label: 'open both databases + first page + facets + tags',
      freshSessionPerTrial: true,
      run: async ({ session }) => {
        const bodies = await Promise.all([collectionUrl(), API_ROUTES.libraryFacets.path, API_ROUTES.tagsList.path].map(session.request));
        return bodies.reduce((total, body) => total + body.byteLength, 0);
      },
    },
    facets,
    { ...facets, label: 'facets, after a write', before: (trial) => landWrite(library, trial) },
  ];
};

const measureScenario = async (library: SyntheticLibrary, scenario: Scenario): Promise<ScenarioReport> => {
  let session = openSession(library.home);
  let payloadBytes = 0;
  const trial = async (index: number): Promise<number> => {
    if (scenario.freshSessionPerTrial === true && index > 0) {
      await session.dispose();
      session = openSession(library.home);
    }
    await scenario.before?.({ session, index });
    const startedAt = performance.now();
    payloadBytes = await scenario.run({ session, index });
    return performance.now() - startedAt;
  };
  try {
    const coldMs = await trial(0);
    const warm: number[] = [];
    for (let index = 1; index <= warmTrials; index += 1) warm.push(await trial(index));

    let profiledMs = 0;
    const statements = new Map<string, RecordedStatement>();
    for (let index = 1; index <= PROFILE_TRIALS; index += 1) {
      if (scenario.freshSessionPerTrial === true) {
        await session.dispose();
        session = openSession(library.home);
      }
      await scenario.before?.({ session, index: warmTrials + index });
      const recorder = recordSql();
      try {
        const startedAt = performance.now();
        await scenario.run({ session, index: warmTrials + index });
        profiledMs += performance.now() - startedAt;
      } finally {
        recorder.stop();
      }
      for (const statement of recorder.statements()) {
        const merged = statements.get(statement.sql);
        if (merged === undefined) statements.set(statement.sql, statement);
        else {
          merged.calls += statement.calls;
          merged.totalMs += statement.totalMs;
        }
      }
    }
    await scenario.after?.();
    await scenario.verify?.(session);
    const databases = [session.deps.photos.databasePath(), session.deps.globalCatalog.databasePath()];
    const slowest = [...statements.values()].sort((left, right) => right.totalMs - left.totalMs);
    const sqlMs = slowest.reduce((total, statement) => total + statement.totalMs, 0);
    return {
      group: scenario.group,
      label: scenario.label,
      ...summarizeTrials(coldMs, warm),
      payloadBytes,
      sqlShare: profiledMs === 0 ? 0 : Math.min(1, sqlMs / profiledMs),
      statements: slowest.slice(0, 4).map((statement) => ({
        ...statement,
        calls: statement.calls / PROFILE_TRIALS,
        totalMs: statement.totalMs / PROFILE_TRIALS,
        plan: explainQueryPlan(databases, statement.sql),
      })),
    };
  } finally {
    await scenario.after?.();
    await session.dispose();
  }
};

const ms = (value: number): string => value.toFixed(value < 10 ? 2 : 1);

const printPlans = (reports: readonly ScenarioReport[]): void => {
  for (const report of reports) {
    console.log(`\n### ${report.group}: ${report.label}`);
    for (const statement of report.statements) {
      console.log(`- ${ms(statement.totalMs)} ms, ${statement.calls.toFixed(1)} calls: ${statement.sql.replaceAll(/\s+/g, ' ').trim().slice(0, 400)}`);
      for (const line of statement.plan) console.log(`    ${line}`);
    }
  }
};

const main = async (): Promise<void> => {
  const home = mkdtempSync(path.join(tmpdir(), 'avc-large-library-'));
  try {
    const seedStartedAt = performance.now();
    const library = await seedSyntheticLibrary({ home });
    console.log(`Synthetic library ready in ${String(Math.round((performance.now() - seedStartedAt) / 1000))} s: ${JSON.stringify(library.rows)}`);
    const setup = openSession(home);
    unwrap(await setup.deps.config.set({ kind: 'home' }, 'faces_enabled', 'true'));
    const facets = libraryFacetsOutputSchema.parse(parseData(await setup.request(API_ROUTES.libraryFacets.path)));
    await setup.dispose();
    const scenarios = [
      ...bootstrapScenarios(library),
      ...collectionScenarios(library, facets.folders.map((folder) => folder.folderId)),
      ...searchScenarios(),
      ...previewScenarios(library),
      ...mapScenarios(library),
      ...peopleScenarios(library),
      ...contentionScenarios(library),
    ].filter((scenario) => `${scenario.group} ${scenario.label}`.toLowerCase().includes(options.only.toLowerCase()));
    console.log(`\nNode ${process.version}, ${process.platform} ${process.arch}, ${String(warmTrials)} warm trials\n`);
    console.log('| Area | Scenario | Cold ms | Median ms | P95 ms | Max ms | SQL share | Payload KB |');
    console.log('|---|---|--:|--:|--:|--:|--:|--:|');
    const reports: ScenarioReport[] = [];
    for (const scenario of scenarios) {
      const report = await measureScenario(library, scenario);
      reports.push(report);
      console.log(`| ${report.group} | ${report.label} | ${ms(report.coldMs)} | ${ms(report.medianMs)} | ${ms(report.p95Ms)} | ${ms(report.maxMs)} | ${String(Math.round(report.sqlShare * 100))}% | ${(report.payloadBytes / 1024).toFixed(0)} |`);
    }
    console.log('');
    for (const scenario of scenarios) {
      if (scenario.evidence !== undefined) console.log(`Checked ${scenario.group}: ${scenario.label}: ${scenario.evidence()}`);
    }
    if (options.plans) printPlans(reports);
    if (options.json !== '') writeFileSync(options.json, `${JSON.stringify({ rows: library.rows, reports }, null, 2)}\n`);
  } finally {
    if (options.keep) console.log(`Kept ${home}`);
    else rmSync(home, { recursive: true, force: true });
  }
};

await main();
