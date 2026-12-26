import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { FfmpegMediaAdapter } from '../../adapters/ffmpeg/index.js';
import { NodeFileSystemPort } from '../../adapters/fs/index.js';
import { catalogLocations } from '../../core/server/usecases/catalog-locations.js';
import { libraryCollection, type CollectionInput } from '../../core/server/usecases/collection.js';
import { buildVisiblePeople } from '../../core/server/usecases/faces.js';
import { libraryFacets } from '../../core/server/usecases/library-facets.js';
import { sortPeople } from '../../apps/web/src/features/people/core/person-media.js';

const [mode, ...rest] = process.argv.slice(2);

const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

const dumpSchema = (databasePath: string, outputPath: string): void => {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  const objects = database.prepare(
    `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
      ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`,
  ).all();
  const virtualTables = objects
    .filter((entry) => String(entry.sql).startsWith('CREATE VIRTUAL TABLE'))
    .map((entry) => String(entry.name));
  const isShadow = (name: string): boolean => virtualTables.some((table) => name.startsWith(`${table}_`));
  const statements = objects
    .filter((entry) => !isShadow(String(entry.name)))
    .map((entry) => `${String(entry.sql).trim()};`);
  const versions = database.prepare('SELECT version FROM schema_meta').all();
  for (const entry of versions) statements.push(`INSERT INTO schema_meta (version) VALUES (${String(entry.version)});`);
  database.close();
  writeFileSync(outputPath, `${statements.join('\n\n')}\n`);
};

const exportSchema = async (outputDirectory: string): Promise<void> => {
  const home = mkdtempSync(path.join(tmpdir(), 'avc-schema-'));
  try {
    const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
    unwrap(await catalog.listFolders());
    unwrap(await catalog.withBatch(async () => ({ ok: true, value: undefined } as const)));
    unwrap(await catalog.dispose());
    const photos = new SqlitePhotosStore({ homeDirectory: home });
    unwrap(await photos.listFolders());
    unwrap(await photos.withBatch(async () => ({ ok: true, value: undefined } as const)));
    unwrap(await photos.dispose());
    const root = path.join(home, '.ai-video-cataloger');
    dumpSchema(path.join(root, 'catalog.db'), path.join(outputDirectory, 'catalog-schema.sql'));
    dumpSchema(path.join(root, 'photos.db'), path.join(outputDirectory, 'photos-schema.sql'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

const noFilters: CollectionInput['filters'] = {
  tags: [], people: [], place: null, from: null, to: null, hasGps: null, folderId: null, hideUnavailable: false,
};

const collectionCase = (
  name: string,
  input: Partial<Omit<CollectionInput, 'filters'>> & { filters?: Partial<CollectionInput['filters']> },
  pages = 1,
): { name: string; pages: number; input: CollectionInput } => ({
  name,
  pages,
  input: {
    query: null, sort: undefined, media: 'all', limit: 25, cursor: null, ...input,
    filters: { ...noFilters, ...input.filters },
  },
});

const collectionCases = [
  collectionCase('default', {}, 5),
  collectionCase('oldest-first', { sort: 'captured_asc' }, 5),
  collectionCase('by-name', { sort: 'name_asc' }, 5),
  collectionCase('undated-tail', { sort: 'captured_desc', limit: 90 }, 5),
  collectionCase('photos-only', { media: 'photo' }, 2),
  collectionCase('videos-only', { media: 'video' }, 2),
  collectionCase('query', { query: 'sunset' }, 3),
  collectionCase('query-two-terms', { query: 'sunset beach' }, 2),
  collectionCase('query-prefix', { query: 'wak*' }, 3),
  collectionCase('query-broad', { query: 'wak', broad: true }, 2),
  collectionCase('query-phrase', { query: '"family garden"' }),
  collectionCase('query-alias', { query: 'seaside' }, 2),
  collectionCase('query-diacritics', { query: 'łódź' }),
  collectionCase('query-newest', { query: 'mountain', sort: 'captured_desc' }, 3),
  collectionCase('query-by-name', { query: 'mountain', sort: 'name_asc' }, 3),
  collectionCase('query-no-match', { query: 'zzzunknown' }),
  collectionCase('tag', { filters: { tags: ['beach'] } }, 2),
  collectionCase('tag-alias', { filters: { tags: ['seaside'] } }),
  collectionCase('two-tags', { filters: { tags: ['beach', 'family'] } }),
  collectionCase('person', { filters: { people: ['person_000001'] } }, 2),
  collectionCase('person-without-faces', { filters: { people: ['person_missing'] } }),
  collectionCase('place', { filters: { place: 'northport' } }),
  collectionCase('with-gps', { filters: { hasGps: true } }),
  collectionCase('without-gps', { filters: { hasGps: false } }),
  collectionCase('date-range', { filters: { from: '2024-03-01', to: '2024-06-30T23:59:59.999Z' } }),
  collectionCase('hidden-only', { filters: { hidden: 'only' } }),
  collectionCase('hidden-included', { filters: { hidden: 'include' } }),
  collectionCase('video-folder', { filters: { folderId: 'folder-0001' } }),
  collectionCase('photo-folder', { filters: { folderId: 'path-26e2b294' } }),
  collectionCase('photo-folder-by-name', { sort: 'name_asc', filters: { folderId: 'path-26e2b294' } }),
  collectionCase('shared-folder', { filters: { folderId: 'folder-0000' } }, 2),
  collectionCase('shared-folder-photos', { media: 'photo', filters: { folderId: 'folder-0000' } }),
  collectionCase('unknown-folder', { filters: { folderId: 'folder-missing' } }),
  collectionCase('folder-and-tag', { filters: { folderId: 'folder-0000', tags: ['street'] } }),
  collectionCase('photo-folder-and-tag', { filters: { folderId: 'path-26e2b294', tags: ['street'] } }),
  collectionCase('folder-and-person', { filters: { folderId: 'folder-0000', people: ['person_000001'] } }),
  collectionCase('tag-and-person', { filters: { tags: ['street'], people: ['person_000001'] } }),
  collectionCase('tag-oldest-first', { sort: 'captured_asc', filters: { tags: ['street'] } }),
  collectionCase('query-in-folder', { query: 'mountain', filters: { folderId: 'folder-0000' } }),
  collectionCase('query-with-tag', { query: 'mountain', sort: 'captured_desc', filters: { tags: ['mountain'] } }),
  collectionCase('hidden-in-folder', { filters: { folderId: 'folder-0000', hidden: 'only' } }),
];

const exportGolden = async (home: string, outputPath: string): Promise<void> => {
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const photos = new SqlitePhotosStore({ homeDirectory: home });
  const deps = {
    globalCatalog: catalog,
    photos,
    fs: new NodeFileSystemPort({ homeDirectory: home }),
    media: new FfmpegMediaAdapter(),
  };
  const collections = [];
  for (const entry of collectionCases) {
    const pages = [];
    let cursor: string | null = null;
    for (let index = 0; index < entry.pages; index += 1) {
      const page = unwrap(await libraryCollection(deps, { ...entry.input, cursor }));
      pages.push({
        total: page.total,
        videoTotal: page.videoTotal,
        photoTotal: page.photoTotal,
        mediaTotals: page.mediaTotals,
        hasMore: page.nextCursor !== null,
        items: page.items.map((item) => ({
          media: item.media,
          fingerprint: item.fingerprint,
          fileName: item.fileName,
          finalName: item.media === 'video' ? item.finalName : null,
          capturedAt: item.capturedAt,
          description: item.description,
          snippet: item.snippet,
          tags: item.tags,
          variantCount: item.variantCount,
          missing: item.media === 'video' ? item.missing : item.missingAt !== null,
        })),
      });
      cursor = page.nextCursor;
      if (cursor === null) break;
    }
    const { query, broad, filters, sort, media, limit } = entry.input;
    collections.push({ name: entry.name, input: { query, broad: broad ?? false, filters: { ...filters, hidden: filters.hidden ?? 'exclude' }, sort: sort ?? null, media, limit }, pages });
  }
  const facets = unwrap(await libraryFacets(deps));
  const locations = unwrap(await catalogLocations(deps));
  const root = path.dirname(catalog.databasePath());
  const hidden = new Set([...unwrap(await catalog.listHiddenFingerprints()), ...unwrap(await photos.listHiddenFingerprints())]);
  const observations = unwrap(await catalog.listFaceObservationSummaries('face'))
    .filter((observation) => !hidden.has(observation.fingerprint));
  const people = sortPeople(buildVisiblePeople(unwrap(await catalog.listPeople('face')), observations, root), 'frequent');
  const golden = {
    people: people.map((person) => ({
      personId: person.personId,
      displayName: person.displayName,
      fallbackIndex: person.fallbackIndex,
      videoCount: person.fileCounts.video,
      photoCount: person.fileCounts.photo,
      faceCount: person.observationCount,
      coverCropPath: person.exemplarCropPath?.replace(root, '<catalog>') ?? null,
    })),
    collections,
    facets: {
      tags: facets.tags,
      people: facets.people.filter(({ kind }) => kind === 'face')
        .map(({ personId, displayName, count, fallbackIndex }) => ({ personId, displayName, count, fallbackIndex })),
      places: facets.places,
      years: facets.years,
      folders: facets.folders.map(({ folderId, displayName, currentPath, count, media }) =>
        ({ folderId, displayName, currentPath, count, media: media ?? 'video' })),
      counts: {
        total: facets.counts.total,
        withGps: facets.counts.withGps,
        withoutCaptureDate: facets.counts.withoutCaptureDate,
        missing: facets.counts.missing,
        hidden: facets.counts.hidden,
      },
    },
    locations: {
      totalFiles: locations.totalFiles,
      locatedFiles: locations.locatedFiles,
      totalPhotos: locations.totalPhotos,
      locatedPhotos: locations.locatedPhotos,
      points: locations.locations.map(({ media, fingerprint, lat, lon }) => ({ media, fingerprint, lat, lon })),
    },
  };
  unwrap(await catalog.dispose());
  unwrap(await photos.dispose());
  writeFileSync(outputPath, `${JSON.stringify(golden)}\n`);
};

if (mode === 'schema' && rest[0] !== undefined) await exportSchema(rest[0]);
else if (mode === 'golden' && rest[0] !== undefined && rest[1] !== undefined) await exportGolden(rest[0], rest[1]);
else throw new Error('Usage: export-fixtures.mts schema <output-directory> | golden <home> <output-file>');
