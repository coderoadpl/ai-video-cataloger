import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { FfmpegMediaAdapter } from '../../adapters/ffmpeg/index.js';
import { NodeFileSystemPort } from '../../adapters/fs/index.js';
import { catalogLocations } from '../../core/server/usecases/catalog-locations.js';
import { libraryCollection, type CollectionInput } from '../../core/server/usecases/collection.js';
import { libraryFacets } from '../../core/server/usecases/library-facets.js';

const [home, iterationsArgument] = process.argv.slice(2);
if (home === undefined) throw new Error('Usage: bench-electron.mts <synthetic-home> [iterations]');
const iterations = Number(iterationsArgument ?? 30);

const deps = {
  globalCatalog: new SqliteGlobalCatalogStore({ homeDirectory: home }),
  photos: new SqlitePhotosStore({ homeDirectory: home }),
  fs: new NodeFileSystemPort({ homeDirectory: home }),
  media: new FfmpegMediaAdapter(),
};

const collection = (input: Partial<Omit<CollectionInput, 'filters'>>, tags: string[] = []) => () => libraryCollection(deps, {
  query: null, sort: undefined, media: 'all', limit: 100, cursor: null, ...input,
  filters: { tags, people: [], place: null, from: null, to: null, hasGps: null, folderId: null, hideUnavailable: false },
});

const scenarios: Array<[string, () => Promise<{ ok: boolean }>]> = [
  ['Collection page 1, newest first', collection({})],
  ['Collection page 1, by name', collection({ sort: 'name_asc' })],
  ['Collection filtered by tag', collection({}, ['beach'])],
  ['Library facets', () => libraryFacets(deps)],
  ['Search, selective term', collection({ query: '12345' })],
  ['Search, medium term', collection({ query: 'łódź' })],
  ['Search, every file matches, ranked', collection({ query: 'sunset' })],
  ['Map locations', () => catalogLocations(deps)],
];

console.log('| Scenario | First ms | Warm P50 ms | Warm P95 ms |\n|---|---:|---:|---:|');
for (const [name, run] of scenarios) {
  const samples: number[] = [];
  for (let index = 0; index <= iterations; index += 1) {
    const start = performance.now();
    const result = await run();
    samples.push(performance.now() - start);
    if (!result.ok) throw new Error(`${name} failed: ${JSON.stringify(result)}`);
  }
  const [first = 0, ...warm] = samples;
  warm.sort((left, right) => left - right);
  const percentile = (share: number): string => (warm[Math.max(0, Math.ceil(share * warm.length) - 1)] ?? 0).toFixed(1);
  console.log(`| ${name} | ${first.toFixed(1)} | ${percentile(0.5)} | ${percentile(0.95)} |`);
}
await deps.globalCatalog.dispose();
await deps.photos.dispose();
