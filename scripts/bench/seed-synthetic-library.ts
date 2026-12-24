import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { derivedFolderId, FACE_EMBEDDING_DIM } from '@core/domain/index.js';

import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { NodeFileSystemPort } from '../../adapters/fs/index.js';
import { SqliteClient, withSqliteTransaction, type SqliteValue } from '../../adapters/db/sqlite-client.js';
import { folderArtifactRoot } from '../../core/server/usecases/artifact-root.js';
import { artifactPaths } from '../../core/server/usecases/shared.js';
import { GRID_THUMBNAIL_GENERATION_VERSION } from '../../core/server/usecases/thumbnail.js';
import { OFFLINE_MOUNT } from './fixtures/offline-mount.js';
import { TINY_VIDEO } from './fixtures/tiny-video.js';

export interface SyntheticLibraryShape {
  photos: number;
  videos: number;
  folders: number;
  foldersPerRoot: number;
  tags: number;
  people: number;
  faceObservations: number;
}

export const FULL_LIBRARY_SHAPE: SyntheticLibraryShape = {
  photos: 60_000,
  videos: 5_000,
  folders: 500,
  foldersPerRoot: 10,
  tags: 400,
  people: 600,
  faceObservations: 40_000,
};

export interface SyntheticFolder {
  index: number;
  path: string;
  root: string;
  online: boolean;
  photoFolderId: string;
  videoFolderId: string | null;
}

export interface SyntheticItem {
  fingerprint: string;
  path: string;
  online: boolean;
}

export interface SyntheticLibrary {
  home: string;
  shape: SyntheticLibraryShape;
  folders: SyntheticFolder[];
  tags: string[];
  people: string[];
  places: string[];
  photoSamples: SyntheticItem[];
  videoSamples: SyntheticItem[];
  photoConfigId: string;
  rows: {
    photos: number;
    videos: number;
    photoAnalyses: number;
    photoTags: number;
    videoAnalyses: number;
    videoTags: number;
    geotagged: number;
    untaggedPhotos: number;
    faceObservations: number;
    thumbnailFiles: number;
  };
}

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

const PHOTO_CONFIG_ID = 'cfg_0000000000a1';
const PHOTO_ALTERNATE_CONFIG_ID = 'cfg_0000000000a2';
const VIDEO_CONFIG_ID = 'cfg_0000000000b1';

const POLISH_WORDS = [
  'wakacje', 'rodzina', 'zdjęcie', 'przedstawia', 'dziecko', 'plaża', 'morze', 'góry', 'śnieg', 'zachód', 'słońca',
  'spacer', 'las', 'jezioro', 'łódka', 'żagle', 'uśmiechnięta', 'kobieta', 'mężczyzna', 'ogród', 'kwiaty', 'urodziny',
  'tort', 'świeczki', 'kolacja', 'miasto', 'ulica', 'wieczór', 'poranek', 'śniadanie', 'pies', 'kot', 'rower',
  'wycieczka', 'szlak', 'schronisko', 'zamek', 'muzeum', 'kościół', 'święta', 'choinka', 'prezenty', 'zima', 'lato',
  'jesień', 'wiosna', 'liście', 'most', 'rzeka', 'pociąg', 'lotnisko', 'przyjaciele', 'taniec', 'wesele', 'koncert',
] as const;

const ENGLISH_WORDS = [
  'holiday', 'family', 'photo', 'shows', 'child', 'beach', 'sea', 'mountain', 'snow', 'sunset', 'golden', 'light',
  'walk', 'forest', 'lake', 'boat', 'sailing', 'smiling', 'woman', 'man', 'garden', 'flowers', 'birthday', 'cake',
  'candles', 'dinner', 'city', 'street', 'evening', 'morning', 'breakfast', 'dog', 'cat', 'bicycle', 'trip', 'trail',
  'shelter', 'castle', 'museum', 'church', 'christmas', 'tree', 'presents', 'winter', 'summer', 'autumn', 'spring',
  'leaves', 'bridge', 'river', 'train', 'airport', 'friends', 'dancing', 'wedding', 'concert', 'wide', 'portrait',
] as const;

const PLACES = [
  ['Gdańsk', 'Pomorskie', 'Polska', 'PL', 54.35, 18.65], ['Kraków', 'Małopolskie', 'Polska', 'PL', 50.06, 19.94],
  ['Zakopane', 'Małopolskie', 'Polska', 'PL', 49.3, 19.95], ['Wrocław', 'Dolnośląskie', 'Polska', 'PL', 51.11, 17.03],
  ['Poznań', 'Wielkopolskie', 'Polska', 'PL', 52.41, 16.93], ['Giżycko', 'Mazury', 'Polska', 'PL', 54.04, 21.76],
  ['Berlin', 'Berlin', 'Germany', 'DE', 52.52, 13.4], ['Prague', 'Prague', 'Czechia', 'CZ', 50.08, 14.44],
  ['Vienna', 'Vienna', 'Austria', 'AT', 48.21, 16.37], ['Venice', 'Veneto', 'Italy', 'IT', 45.44, 12.33],
  ['Rome', 'Lazio', 'Italy', 'IT', 41.9, 12.5], ['Split', 'Dalmatia', 'Croatia', 'HR', 43.51, 16.44],
  ['Athens', 'Attica', 'Greece', 'GR', 37.98, 23.73], ['Lisbon', 'Lisbon', 'Portugal', 'PT', 38.72, -9.14],
  ['Barcelona', 'Catalonia', 'Spain', 'ES', 41.39, 2.17], ['Paris', 'Ile-de-France', 'France', 'FR', 48.86, 2.35],
  ['London', 'England', 'United Kingdom', 'GB', 51.51, -0.13], ['Oslo', 'Oslo', 'Norway', 'NO', 59.91, 10.75],
  ['Reykjavik', 'Capital Region', 'Iceland', 'IS', 64.15, -21.94], ['New York', 'New York', 'United States', 'US', 40.71, -74.01],
  ['Tokyo', 'Tokyo', 'Japan', 'JP', 35.68, 139.69], ['Bangkok', 'Bangkok', 'Thailand', 'TH', 13.76, 100.5],
  ['Marrakesh', 'Marrakesh-Safi', 'Morocco', 'MA', 31.63, -7.99], ['Cape Town', 'Western Cape', 'South Africa', 'ZA', -33.92, 18.42],
] as const;

const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const pick = <T>(random: () => number, values: readonly [T, ...T[]] | readonly T[], fallback: T): T =>
  values[Math.floor(random() * values.length)] ?? fallback;

const sentence = (random: () => number, wordCount: number): string => {
  const polish = random() < 0.6;
  const words = Array.from({ length: wordCount }, () =>
    polish ? pick(random, POLISH_WORDS, 'zdjęcie') : pick(random, ENGLISH_WORDS, 'photo'));
  return `${words.join(' ')}.`;
};

const tagVocabulary = (count: number): string[] => {
  const base = [...new Set<string>([...POLISH_WORDS, ...ENGLISH_WORDS])];
  return Array.from({ length: count }, (_, index) => {
    const first = base[index % base.length] ?? 'tag';
    if (index < base.length) return first;
    return `${first}-${base[(index * 7 + 3) % base.length] ?? 'tag'}-${String(Math.floor(index / base.length))}`;
  });
};

const skewedTagIds = (random: () => number, tagCount: number, wanted: number): number[] => {
  const picked = new Set<number>();
  while (picked.size < Math.min(wanted, tagCount)) picked.add(1 + Math.floor(tagCount * random() ** 2.5));
  return [...picked].sort((left, right) => left - right);
};

const embeddingBlob = (random: () => number): Buffer => {
  const values = new Float32Array(FACE_EMBEDDING_DIM);
  for (let index = 0; index < values.length; index += 1) values[index] = random() * 2 - 1;
  return Buffer.from(values.buffer);
};

const DAY_MS = 86_400_000;
const isoAt = (epochMs: number): string => new Date(epochMs).toISOString();
const SEEDED_AT = isoAt(Date.UTC(2025, 0, 1));

const inserter = (client: SqliteClient, table: string, columns: readonly string[]): {
  insert: (values: readonly SqliteValue[]) => void;
  free: () => void;
} => {
  const statement = client.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  );
  return {
    insert: (values) => { statement.run(values); },
    free: () => { statement.free(); },
  };
};

const createEmptyStores = async (home: string): Promise<{ catalogDb: string; photosDb: string }> => {
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const photos = new SqlitePhotosStore({ homeDirectory: home });
  const catalogReady = await catalog.withBatch(() => catalog.listFolders());
  if (!catalogReady.ok) throw new Error(`catalog schema failed: ${catalogReady.error.message}`);
  const photosReady = await photos.withBatch(() => photos.listFolders());
  if (!photosReady.ok) throw new Error(`photos schema failed: ${photosReady.error.message}`);
  const paths = { catalogDb: catalog.databasePath(), photosDb: photos.databasePath() };
  await catalog.dispose();
  await photos.dispose();
  return paths;
};

const buildFolders = (home: string, shape: SyntheticLibraryShape): SyntheticFolder[] =>
  Array.from({ length: shape.folders }, (_, index) => {
    const online = index % 5 < 3;
    const rootIndex = Math.floor(index / 5 / shape.foldersPerRoot) * 5 + (index % 5);
    const root = online
      ? path.join(home, 'media', `library-${String(rootIndex).padStart(3, '0')}`)
      : path.join(OFFLINE_MOUNT, `archive-${String(rootIndex).padStart(3, '0')}`);
    const folderPath = path.join(root, `event-${String(index).padStart(3, '0')}`);
    return {
      index,
      path: folderPath,
      root,
      online,
      photoFolderId: derivedFolderId(folderPath),
      videoFolderId: index % 4 === 0 ? `00000000-0000-4000-8000-${String(index).padStart(12, '0')}` : null,
    };
  });

export const seedSyntheticLibrary = async (input: {
  home: string;
  shape?: Partial<SyntheticLibraryShape> | undefined;
  seed?: number | undefined;
}): Promise<SyntheticLibrary> => {
  const shape: SyntheticLibraryShape = { ...FULL_LIBRARY_SHAPE, ...input.shape };
  const random = seededRandom(input.seed ?? 20_260_103);
  const fs = new NodeFileSystemPort({ workingDirectory: input.home, homeDirectory: input.home });
  const { catalogDb, photosDb } = await createEmptyStores(input.home);
  const folders = buildFolders(input.home, shape);
  const videoFolders = folders.filter((folder) => folder.videoFolderId !== null);
  const tags = tagVocabulary(shape.tags);
  const people = Array.from({ length: shape.people }, (_, index) => `person_${String(index).padStart(6, '0')}`);
  const photoThumbs = path.join(path.dirname(photosDb), 'photo-artifacts', 'thumbs');
  mkdirSync(photoThumbs, { recursive: true });
  for (const folder of folders) if (folder.online) mkdirSync(folder.path, { recursive: true });

  const eventStart = folders.map(() => Date.UTC(2005, 0, 1) + Math.floor(random() * 20 * 365) * DAY_MS);
  const eventPlace = folders.map(() => Math.floor(random() * PLACES.length));
  const rows: SyntheticLibrary['rows'] = {
    photos: 0, videos: 0, photoAnalyses: 0, photoTags: 0, videoAnalyses: 0, videoTags: 0,
    geotagged: 0, untaggedPhotos: 0, faceObservations: 0, thumbnailFiles: 0,
  };
  const photoSamples: SyntheticItem[] = [];
  const videoSamples: SyntheticItem[] = [];

  const locationFor = (folderIndex: number, located: boolean): SqliteValue[] => {
    const place = PLACES[eventPlace[folderIndex] ?? 0];
    if (!located || place === undefined) return Array.from({ length: 11 }, () => null);
    rows.geotagged += 1;
    const [name, region, country, code, lat, lon] = place;
    return [
      lat + (random() - 0.5) * 0.4, lon + (random() - 0.5) * 0.4, 'camera', null, null,
      name, region, country, code, 800, 'synthetic',
    ];
  };
  const placeText = (location: readonly SqliteValue[]): string =>
    location.slice(5, 8).filter((value) => value !== null).join('\n');

  const photosClient = new SqliteClient(photosDb, false);
  const photoFingerprints: string[] = [];
  withSqliteTransaction(photosClient, () => {
    const folderInsert = inserter(photosClient, 'photo_folders', ['folder_id', 'current_path', 'display_name', 'first_seen_at', 'last_seen_at']);
    for (const folder of folders) folderInsert.insert([folder.photoFolderId, folder.path, path.basename(folder.path), SEEDED_AT, SEEDED_AT]);
    folderInsert.free();
    const runInsert = inserter(photosClient, 'photo_runs', [
      'run_id', 'root', 'stage', 'started_at', 'finished_at', 'files_total', 'files_done', 'files_skipped', 'files_failed', 'last_activity_at',
    ]);
    for (const [index, root] of [...new Set(folders.map((folder) => folder.root))].entries()) {
      for (const stage of ['scan', 'process']) {
        runInsert.insert([`run-${String(index)}-${stage}`, root, stage, SEEDED_AT, SEEDED_AT, 0, 0, 0, 0, SEEDED_AT]);
      }
    }
    runInsert.free();
    const configInsert = inserter(photosClient, 'photo_analysis_configs', ['config_id', 'descriptor_json', 'label', 'first_seen_at', 'last_used_at']);
    for (const configId of [PHOTO_CONFIG_ID, PHOTO_ALTERNATE_CONFIG_ID]) configInsert.insert([configId, '{}', configId, SEEDED_AT, SEEDED_AT]);
    configInsert.free();
    const tagInsert = inserter(photosClient, 'photo_tags', ['tag_id', 'name']);
    tags.forEach((name, index) => { tagInsert.insert([index + 1, name]); });
    tagInsert.free();

    const photoInsert = inserter(photosClient, 'photos', [
      'fingerprint', 'folder_id', 'file_name', 'current_path', 'ext', 'size', 'width', 'height', 'captured_at', 'captured_at_source',
      'gps_lat', 'gps_lon', 'gps_source', 'gps_accuracy_m', 'gps_interval_kind',
      'place_name', 'place_region', 'place_country', 'place_country_code', 'place_distance_m', 'place_dataset',
      'discovered_at', 'exif_read_at', 'proxy_state', 'proxy_width', 'proxy_height', 'thumb_state', 'missing_at', 'hidden_at',
    ]);
    const pathInsert = inserter(photosClient, 'photo_paths', ['fingerprint', 'current_path', 'folder_id', 'size', 'mtime_ms', 'last_seen_at']);
    const analysisInsert = inserter(photosClient, 'photo_analyses', [
      'fingerprint', 'config_id', 'description', 'scene', 'quality', 'language', 'analyzer', 'model', 'batch_size', 'created_at',
    ]);
    const fileTagInsert = inserter(photosClient, 'photo_file_tags', ['fingerprint', 'config_id', 'tag_id']);
    const documentInsert = inserter(photosClient, 'photo_search_documents', ['docid', 'fingerprint', 'file_name', 'description', 'tags_text', 'place']);
    const ftsInsert = inserter(photosClient, 'photo_search_documents_fts', ['docid', 'file_name', 'description', 'tags_text', 'place']);
    for (let index = 0; index < shape.photos; index += 1) {
      const folder = folders[Math.floor(folders.length * random() ** 1.4)] ?? folders[0];
      if (folder === undefined) throw new Error('The synthetic library needs at least one folder');
      const fingerprint = `ph_${Math.floor(random() * 0x1_0000_0000).toString(16).padStart(8, '0')}${index.toString(16).padStart(8, '0')}`;
      photoFingerprints.push(fingerprint);
      const fileName = `${pick(random, ['IMG', 'DSC', 'PXL'], 'IMG')}_${String(index).padStart(6, '0')}.jpg`;
      const currentPath = path.join(folder.path, fileName);
      const capturedAt = random() < 0.02
        ? null
        : isoAt((eventStart[folder.index] ?? 0) + Math.floor(random() * 10 * DAY_MS));
      const location = locationFor(folder.index, random() < 0.47);
      photoInsert.insert([
        fingerprint, folder.photoFolderId, fileName, currentPath, 'jpg', 4_000_000, 6000, 4000, capturedAt, capturedAt === null ? null : 'exif_offset',
        ...location, SEEDED_AT, SEEDED_AT, 'done', 2048, 1365, 'done',
        random() < 0.005 ? 1_700_000_000_000 : null, random() < 0.01 ? 1_700_000_000_000 : null,
      ]);
      rows.photos += 1;
      pathInsert.insert([fingerprint, currentPath, folder.photoFolderId, 4_000_000, 1_700_000_000_000, SEEDED_AT]);
      if (random() < 0.05) {
        const second = pick(random, folders, folder);
        if (second !== folder) {
          pathInsert.insert([fingerprint, path.join(second.path, fileName), second.photoFolderId, 4_000_000, 1_700_000_000_000, SEEDED_AT]);
        }
      }
      let description = '';
      let tagsText = '';
      if (random() < 0.92) {
        description = sentence(random, 30);
        const configs = random() < 0.1 ? [PHOTO_ALTERNATE_CONFIG_ID, PHOTO_CONFIG_ID] : [PHOTO_CONFIG_ID];
        for (const [variant, configId] of configs.entries()) {
          analysisInsert.insert([
            fingerprint, configId, description, 'outdoor', 'good', 'pl', 'harness', 'synthetic', 1, isoAt(Date.UTC(2025, 1, 1 + variant)),
          ]);
          rows.photoAnalyses += 1;
          const tagIds = random() < 0.06 ? [] : skewedTagIds(random, tags.length, 1 + Math.floor(random() * 4));
          for (const tagId of tagIds) fileTagInsert.insert([fingerprint, configId, tagId]);
          rows.photoTags += tagIds.length;
          tagsText = tagIds.map((tagId) => tags[tagId - 1] ?? '').sort().join('\n');
        }
        if (tagsText === '') rows.untaggedPhotos += 1;
      }
      documentInsert.insert([index + 1, fingerprint, fileName, description, tagsText, placeText(location)]);
      ftsInsert.insert([index + 1, fileName, description, tagsText, placeText(location)]);
      writeFileSync(path.join(photoThumbs, `${fingerprint}.grid.jpg`), TINY_JPEG);
      rows.thumbnailFiles += 1;
      if (index % 40 === 0) {
        if (folder.online) writeFileSync(currentPath, TINY_JPEG);
        photoSamples.push({ fingerprint, path: currentPath, online: folder.online });
      }
    }
    for (const statement of [photoInsert, pathInsert, analysisInsert, fileTagInsert, documentInsert, ftsInsert]) statement.free();
  });
  photosClient.close();

  const catalogClient = new SqliteClient(catalogDb, false);
  withSqliteTransaction(catalogClient, () => {
    const folderInsert = inserter(catalogClient, 'folders', ['folder_id', 'current_path', 'display_name', 'first_seen_at', 'last_seen_at']);
    for (const folder of videoFolders) folderInsert.insert([folder.videoFolderId, folder.path, path.basename(folder.path), SEEDED_AT, SEEDED_AT]);
    folderInsert.free();
    const configInsert = inserter(catalogClient, 'analysis_configs', ['config_id', 'descriptor_json', 'label', 'first_seen_at', 'last_used_at']);
    configInsert.insert([VIDEO_CONFIG_ID, '{}', 'synthetic', SEEDED_AT, SEEDED_AT]);
    configInsert.free();
    const tagInsert = inserter(catalogClient, 'tags', ['tag_id', 'name']);
    tags.forEach((name, index) => { tagInsert.insert([index + 1, name]); });
    tagInsert.free();

    const fileInsert = inserter(catalogClient, 'files', [
      'fingerprint', 'folder_id', 'file_name', 'size', 'duration_s', 'width', 'height', 'processed_at', 'analyzer', 'model', 'captured_at', 'captured_at_source',
      'gps_lat', 'gps_lon', 'gps_source', 'gps_accuracy_m', 'gps_interval_kind',
      'place_name', 'place_region', 'place_country', 'place_country_code', 'place_distance_m', 'place_dataset', 'hidden_at',
    ]);
    const analysisInsert = inserter(catalogClient, 'analyses', [
      'fingerprint', 'config_id', 'final_name', 'description', 'transcript', 'language', 'analyzer', 'model', 'created_at',
    ]);
    const fileTagInsert = inserter(catalogClient, 'file_tags', ['fingerprint', 'config_id', 'tag_id']);
    const documentInsert = inserter(catalogClient, 'search_documents', ['docid', 'fingerprint', 'file_name', 'final_name', 'description', 'transcript', 'tags_text', 'place']);
    const ftsInsert = inserter(catalogClient, 'search_documents_fts', ['docid', 'file_name', 'final_name', 'description', 'transcript', 'tags_text', 'place']);
    const gridStateInsert = inserter(catalogClient, 'grid_thumbnail_state', ['output_path', 'generation_version', 'source_path', 'source_kind', 'is_primary']);
    const videoFingerprints: string[] = [];
    const thumbnailDirectories = new Set<string>();
    for (let index = 0; index < shape.videos; index += 1) {
      const folder = videoFolders[Math.floor(random() * videoFolders.length)];
      if (folder === undefined) throw new Error('The synthetic library needs at least one video folder');
      const fingerprint = `vid_${String(index).padStart(8, '0')}`;
      videoFingerprints.push(fingerprint);
      const fileName = `VID_${String(index).padStart(6, '0')}.mp4`;
      const filePath = path.join(folder.path, fileName);
      const location = locationFor(folder.index, random() < 0.4);
      const finalName = random() < 0.2 ? `${pick(random, POLISH_WORDS, 'film')}-${String(index)}.mp4` : null;
      fileInsert.insert([
        fingerprint, folder.videoFolderId, fileName, 20_000_000, 45, 1920, 1080, SEEDED_AT, 'harness', 'synthetic',
        isoAt((eventStart[folder.index] ?? 0) + Math.floor(random() * 10 * DAY_MS)), 'container', ...location,
        random() < 0.01 ? 1_700_000_000_000 : null,
      ]);
      rows.videos += 1;
      const description = sentence(random, 40);
      const transcript = sentence(random, 300);
      analysisInsert.insert([fingerprint, VIDEO_CONFIG_ID, finalName, description, transcript, 'pl', 'harness', 'synthetic', SEEDED_AT]);
      rows.videoAnalyses += 1;
      const tagIds = skewedTagIds(random, tags.length, 2 + Math.floor(random() * 4));
      for (const tagId of tagIds) fileTagInsert.insert([fingerprint, VIDEO_CONFIG_ID, tagId]);
      rows.videoTags += tagIds.length;
      const document = [fileName, finalName ?? '', description, transcript, tagIds.map((tagId) => tags[tagId - 1] ?? '').sort().join('\n'), placeText(location)];
      documentInsert.insert([index + 1, fingerprint, ...document]);
      ftsInsert.insert([index + 1, ...document]);
      if (folder.online) {
        const gridPath = artifactPaths(fs, folderArtifactRoot(fs, folder.path), filePath, null).gridThumbnailPath;
        if (!thumbnailDirectories.has(folder.path)) {
          mkdirSync(path.dirname(gridPath), { recursive: true });
          thumbnailDirectories.add(folder.path);
        }
        writeFileSync(gridPath, TINY_JPEG);
        gridStateInsert.insert([gridPath, GRID_THUMBNAIL_GENERATION_VERSION, filePath, 'video', 1]);
        rows.thumbnailFiles += 1;
      }
      if (index % 20 === 0) {
        if (folder.online) writeFileSync(filePath, TINY_VIDEO.bytes);
        videoSamples.push({ fingerprint, path: filePath, online: folder.online });
      }
    }
    for (const statement of [fileInsert, analysisInsert, fileTagInsert, documentInsert, ftsInsert, gridStateInsert]) statement.free();

    const personInsert = inserter(catalogClient, 'people', ['person_id', 'display_name', 'kind', 'created_at', 'centroid', 'exemplar_count']);
    people.forEach((personId, index) => {
      personInsert.insert([personId, index % 4 === 0 ? `Synthetic Person ${String(index)}` : null, 'face', SEEDED_AT, embeddingBlob(random), 3]);
    });
    personInsert.free();
    const observationInsert = inserter(catalogClient, 'face_observations', [
      'obs_id', 'fingerprint', 'kind', 'frame_ts_s', 'bbox_json', 'embedding', 'quality', 'person_id', 'media',
    ]);
    for (let index = 0; index < shape.faceObservations; index += 1) {
      const onPhoto = index % 4 !== 0;
      const fingerprint = onPhoto
        ? pick(random, photoFingerprints, photoFingerprints[0] ?? '')
        : pick(random, videoFingerprints, videoFingerprints[0] ?? '');
      const personId = random() < 0.1 ? null : people[Math.floor(people.length * random() ** 2)] ?? null;
      observationInsert.insert([
        `obs_${String(index).padStart(8, '0')}`, fingerprint, 'face', onPhoto ? null : 1.5,
        '{"x":10,"y":10,"width":80,"height":80}', embeddingBlob(random), random(), personId, onPhoto ? 'photo' : 'video',
      ]);
      rows.faceObservations += 1;
    }
    observationInsert.free();
  });
  catalogClient.close();

  return {
    home: input.home,
    shape,
    folders,
    tags,
    people,
    places: [...new Set(eventPlace.map((index) => PLACES[index]?.[0] ?? 'Kraków'))],
    photoSamples,
    videoSamples,
    photoConfigId: PHOTO_CONFIG_ID,
    rows,
  };
};
