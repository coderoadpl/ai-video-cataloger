import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { FfmpegMediaAdapter } from '../../adapters/ffmpeg/index.js';
import { NodeFileSystemPort } from '../../adapters/fs/index.js';
import { catalogLocations } from '../../core/server/usecases/catalog-locations.js';
import { libraryCollection, type CollectionInput } from '../../core/server/usecases/collection.js';
import { FolderProbeCache } from '../../core/server/usecases/folder-probe-cache.js';
import { libraryFacets } from '../../core/server/usecases/library-facets.js';

const [home, iterationsArgument] = process.argv.slice(2);
if (home === undefined) throw new Error('Usage: bench-electron.mts <synthetic-home> [iterations]');
const iterations = Number(iterationsArgument ?? 30);

const openLibrary = () => ({
  globalCatalog: new SqliteGlobalCatalogStore({ homeDirectory: home }),
  photos: new SqlitePhotosStore({ homeDirectory: home }),
  fs: new NodeFileSystemPort({ homeDirectory: home }),
  media: new FfmpegMediaAdapter(),
  folderProbeCache: new FolderProbeCache(),
});
type Library = ReturnType<typeof openLibrary>;
type Scenario = [name: string, run: (library: Library) => Promise<number>];

const closeLibrary = async (library: Library): Promise<void> => {
  await library.globalCatalog.dispose();
  await library.photos.dispose();
};

const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};

const page = async (
  library: Library,
  input: Partial<Omit<CollectionInput, 'filters'>> = {},
  filters: Partial<CollectionInput['filters']> = {},
) => unwrap(await libraryCollection(library, {
  query: null, sort: undefined, media: 'all', limit: 100, cursor: null, ...input,
  filters: {
    tags: [], people: [], place: null, from: null, to: null, hasGps: null, folderId: null, hideUnavailable: false,
    ...filters,
  },
}));

const collection = (
  name: string,
  input: Partial<Omit<CollectionInput, 'filters'>> = {},
  filters: Partial<CollectionInput['filters']> = {},
): Scenario => [name, async (library) => (await page(library, input, filters)).total];

const openings: Scenario[] = [
  collection('Open to first page'),
  ['Open to first page and facets', async (library) => {
    const [first, facets] = await Promise.all([page(library), libraryFacets(library)]);
    return first.total + unwrap(facets).tags.length;
  }],
];

const scenarios: Scenario[] = [
  collection('Collection page 1, newest first'),
  collection('Collection page 1, by name', { sort: 'name_asc' }),
  collection('Collection page 1, photos only', { media: 'photo' }),
  collection('Filter by folder', {}, { folderId: 'folder-0004' }),
  collection('Filter by tag', {}, { tags: ['beach'] }),
  collection('Filter by folder and tag', {}, { folderId: 'folder-0004', tags: ['beach'] }),
  collection('Filter by person', {}, { people: ['person_000001'] }),
  ['Deep scroll, 100 pages', async (library) => {
    let cursor: string | null = null;
    let items = 0;
    for (let index = 0; index < 100; index += 1) {
      const next: Awaited<ReturnType<typeof page>> = await page(library, { cursor });
      items += next.items.length;
      cursor = next.nextCursor;
    }
    return items;
  }],
  ['Library facets', async (library) => unwrap(await libraryFacets(library)).tags.length],
  collection('Search, selective term', { query: '12345' }),
  collection('Search, medium term', { query: 'łódź' }),
  collection('Search, prefix while typing', { query: '123*' }),
  collection('Search, every file matches, ranked', { query: 'sunset' }),
  collection('Search, every file matches, newest', { query: 'sunset', sort: 'captured_desc' }),
  ['Map, every pin', async (library) => unwrap(await catalogLocations(library)).locations.length],
];

const timed = async (run: () => Promise<number>): Promise<{ elapsed: number; result: number }> => {
  const start = performance.now();
  const result = await run();
  return { elapsed: performance.now() - start, result };
};

const report = async (name: string, sample: () => Promise<{ elapsed: number; result: number }>): Promise<void> => {
  const { elapsed: first, result } = await sample();
  const warm: number[] = [];
  for (let index = 0; index < iterations; index += 1) warm.push((await sample()).elapsed);
  warm.sort((left, right) => left - right);
  const percentile = (share: number): string => (warm[Math.max(0, Math.ceil(share * warm.length) - 1)] ?? 0).toFixed(2);
  console.log(`| ${name} | ${result} | ${first.toFixed(2)} | ${percentile(0.5)} | ${percentile(0.95)} |`);
};

console.log('| Scenario | Rows | First ms | Warm P50 ms | Warm P95 ms |\n|---|---:|---:|---:|---:|');
for (const [name, run] of openings) {
  await report(name, async () => {
    const library = openLibrary();
    const sample = await timed(() => run(library));
    await closeLibrary(library);
    return sample;
  });
}
for (const [name, run] of scenarios) {
  const library = openLibrary();
  unwrap(await library.globalCatalog.listFolders());
  unwrap(await library.photos.listFolders());
  await report(name, () => timed(() => run(library)));
  await closeLibrary(library);
}
