import { z } from 'zod';

import { appError, compareUtf8Bytes, derivedFolderId, ok, type AppError, type CatalogPlace, type PhotoExtension, type Result } from '@core/domain/index.js';

import type {
  CatalogSearchInput,
  CatalogSearchRow,
  CatalogSearchSort,
  CollectionRowAnchor,
  FileSystemPort,
  GlobalCatalogStore,
  MediaPort,
  PhotoSearchRow,
  PhotosStore,
} from '../ports.js';
import { photoArtifactsRoot, photoGridThumbPath, photoProxyPath, photoThumbPath } from './photo-artifacts.js';
import { discoverArtifactRoot, folderArtifactRoot, type ArtifactRoot } from './artifact-root.js';
import { batchFoldersOnline, type DirectoryListingIndex, type FolderProbeCache } from './folder-probe-cache.js';
import { buildSearchMatch, resolveExistingVideoThumbnails, resolveOfflineReason, sanitizeSearchQuery, type SearchDeps } from './search.js';
import { artifactPaths, type OfflineReason } from './shared.js';
import { GRID_THUMBNAIL_GENERATION_VERSION } from './thumbnail.js';

export interface CollectionDeps {
  globalCatalog: GlobalCatalogStore;
  photos: PhotosStore;
  fs: FileSystemPort;
  media: MediaPort;
  folderProbeCache?: FolderProbeCache | undefined;
}

export interface CollectionFiltersInput {
  tags: string[];
  people: string[];
  place: string | null;
  from: string | null;
  to: string | null;
  hasGps: boolean | null;
  folderId: string | null;
  hideUnavailable: boolean;
  hidden?: 'exclude' | 'only' | 'include' | undefined;
}

export type CollectionMedia = 'all' | 'video' | 'photo';

export interface CollectionInput {
  query: string | null;
  broad?: boolean | undefined;
  filters: CollectionFiltersInput;
  sort: CatalogSearchSort | undefined;
  media: CollectionMedia;
  limit: number;
  cursor: string | null;
}

export interface CollectionVideoItem {
  media: 'video';
  fingerprint: string;
  variantCount: number;
  fileName: string;
  finalName: string | null;
  description: string | null;
  snippet: string;
  thumbnailPath: string | null;
  gridThumbnailPath: string | null;
  tags: string[];
  folder: { folderId: string; currentPath: string; displayName: string; online: boolean; offlineReason: OfflineReason | null };
  gps: { lat: number; lon: number } | null;
  missing: boolean;
  capturedAt: string | null;
  place: CatalogPlace | null;
  width: number | null;
  height: number | null;
}

export interface CollectionPhotoItem {
  media: 'photo';
  fingerprint: string;
  fileName: string;
  currentPath: string;
  ext: PhotoExtension;
  capturedAt: string | null;
  description: string | null;
  snippet: string;
  tags: string[];
  variantCount: number;
  missingAt: number | null;
  thumbPath: string | null;
  gridThumbPath: string | null;
  proxyPath: string | null;
}

export type CollectionItem = CollectionVideoItem | CollectionPhotoItem;

export interface CollectionOutput {
  query: string | null;
  media: CollectionMedia;
  limit: number;
  total: number;
  videoTotal: number;
  photoTotal: number;
  mediaTotals: { all: number; video: number; photo: number };
  count: number;
  items: CollectionItem[];
  nextCursor: string | null;
}

const collectionAnchorSchema = z.object({
  capturedAt: z.string().nullable(),
  fileName: z.string(),
  displayName: z.string(),
  fingerprint: z.string(),
}).strict();

const collectionCursorSchema = z.object({
  v: z.literal(2),
  video: z.number().int().nonnegative(),
  photo: z.number().int().nonnegative(),
  videoAfter: collectionAnchorSchema.nullable(),
  photoAfter: collectionAnchorSchema.nullable(),
});

type CollectionCursor = z.output<typeof collectionCursorSchema>;

export const encodeCollectionCursor = (cursor: CollectionCursor): string =>
  Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');

export const decodeCollectionCursor = (encoded: string): Result<CollectionCursor, AppError> => {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: appError('validation', 'Invalid collection cursor') };
  }
  const parsed = collectionCursorSchema.safeParse(decoded);
  if (!parsed.success) return { ok: false, error: appError('validation', 'Invalid collection cursor') };
  return ok(parsed.data);
};

export type CollectionSortKey = Exclude<CatalogSearchSort, 'relevance'>;

interface ComparableItem {
  media: 'video' | 'photo';
  capturedAt: string | null;
  displayName: string;
  fileName: string;
  fingerprint: string;
}

export const compareCollectionItems = (
  sort: CollectionSortKey,
  left: ComparableItem,
  right: ComparableItem,
): number => {
  const tieBreak = (): number => {
    if (left.media !== right.media) return left.media === 'video' ? -1 : 1;
    return compareUtf8Bytes(left.fingerprint, right.fingerprint);
  };
  const nameTieBreak = (): number => compareUtf8Bytes(left.fileName, right.fileName) || tieBreak();
  switch (sort) {
    case 'captured_desc':
      return capturedAtCompare(left.capturedAt, right.capturedAt, -1) || nameTieBreak();
    case 'captured_asc':
      return capturedAtCompare(left.capturedAt, right.capturedAt, 1) || nameTieBreak();
    case 'name_asc':
      return compareUtf8Bytes(left.displayName, right.displayName) || nameTieBreak();
  }
};

const capturedAtCompare = (left: string | null, right: string | null, direction: 1 | -1): number => {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return direction * compareUtf8Bytes(left, right);
};

const resolveSort = (requested: CatalogSearchSort | undefined, hasQuery: boolean): CatalogSearchSort =>
  requested ?? (hasQuery ? 'relevance' : 'captured_desc');

const photoUnsupportedFiltersActive = (filters: CollectionFiltersInput): boolean =>
  filters.place !== null || filters.hasGps !== null;

export const libraryCollection = async (
  deps: CollectionDeps,
  input: CollectionInput,
): Promise<Result<CollectionOutput, AppError>> => {
  const sort = resolveSort(input.sort, input.query !== null);
  if (sort === 'relevance' && input.query === null) {
    return { ok: false, error: appError('validation', "Sort 'relevance' requires a query") };
  }

  const cursor: Result<CollectionCursor, AppError> = input.cursor === null
    ? ok({ v: 2, video: 0, photo: 0, videoAfter: null, photoAfter: null })
    : decodeCollectionCursor(input.cursor);
  if (!cursor.ok) return cursor;

  const videoEnabled = input.media !== 'photo';
  const photosMatchFilters = !photoUnsupportedFiltersActive(input.filters);
  const photoEnabled = input.media !== 'video' && photosMatchFilters;
  let photoFolderId = input.filters.folderId;
  if (photoFolderId !== null) {
    const folder = await deps.globalCatalog.getFolder(photoFolderId);
    if (!folder.ok) return folder;
    if (folder.value !== null) photoFolderId = derivedFolderId(folder.value.currentPath);
  }

  const offlineFolderIds = await resolveOfflineFolderIds(deps, input.filters.hideUnavailable);
  if (!offlineFolderIds.ok) return offlineFolderIds;

  let photoFingerprints: string[] | null = null;
  if (photosMatchFilters && input.filters.people.length > 0) {
    const matched = await deps.globalCatalog.listFingerprintsForPeople({
      personIds: input.filters.people,
      media: 'photo',
    });
    if (!matched.ok) return matched;
    photoFingerprints = matched.value;
  }

  let videoMatch: string | null = null;
  let videoRankingTerms: string[] = [];
  let photoMatch: string | null = null;
  let photoRankingTerms: string[] = [];

  if (input.query !== null) {
    const sanitized = sanitizeSearchQuery(input.query);
    if (!sanitized.ok) return sanitized;

    const videoExpansions = await deps.globalCatalog.expandTagTerms([...sanitized.value.rankingTerms, ...input.filters.tags]);
    if (!videoExpansions.ok) return videoExpansions;
    const videoEquivalents = new Map(videoExpansions.value.map((entry) => [entry.term, entry.equivalents]));
    videoMatch = buildSearchMatch(sanitized.value.parts, videoEquivalents, { broad: input.broad });
    videoRankingTerms = sanitized.value.rankingTerms;
    if (photosMatchFilters) {
      const photoExpansions = await deps.photos.expandPhotoTagTerms([...sanitized.value.rankingTerms, ...input.filters.tags]);
      if (!photoExpansions.ok) return photoExpansions;
      const photoEquivalents = new Map(photoExpansions.value.map((entry) => [entry.term, entry.equivalents]));
      photoMatch = buildSearchMatch(sanitized.value.parts, photoEquivalents, { broad: input.broad });
      photoRankingTerms = sanitized.value.rankingTerms;
    }
  }

  const videoTagTermSets = await tagTermSetsFor(deps, 'video', input.filters.tags, true);
  if (!videoTagTermSets.ok) return videoTagTermSets;
  const photoTagTermSets = await tagTermSetsFor(deps, 'photo', input.filters.tags, photosMatchFilters);
  if (!photoTagTermSets.ok) return photoTagTermSets;

  const emptyVideoPage: { total: number; rows: CatalogSearchRow[] } = { total: 0, rows: [] };
  const videoPage = videoEnabled
    ? await fetchVideoPage(deps, {
      match: videoMatch,
      rankingTerms: videoRankingTerms,
      filters: input.filters,
      excludeFolderIds: offlineFolderIds.value,
      tagTermSets: videoTagTermSets.value,
      sort,
      limit: input.limit,
      offset: cursor.value.video,
      after: cursor.value.videoAfter,
    })
    : ok(emptyVideoPage);
  if (!videoPage.ok) return videoPage;

  const emptyPhotoPage: { total: number; rows: PhotoSearchRow[] } = { total: 0, rows: [] };
  const photoPage = photoEnabled
    ? await deps.photos.collectionPage({
      match: photoMatch,
      rankingTerms: photoRankingTerms,
      from: input.filters.from,
      to: input.filters.to,
      folderId: photoFolderId,
      fingerprints: photoFingerprints,
      tagTermSets: photoTagTermSets.value,
      excludeMissing: input.filters.hideUnavailable,
      hidden: input.filters.hidden ?? 'exclude',
      sort,
      limit: input.limit,
      offset: cursor.value.photo,
      after: cursor.value.photoAfter,
    })
    : ok(emptyPhotoPage);
  if (!photoPage.ok) return photoPage;

  const videoTotalsPage = videoEnabled
    ? videoPage
    : await fetchVideoPage(deps, {
      match: videoMatch,
      rankingTerms: videoRankingTerms,
      filters: input.filters,
      excludeFolderIds: offlineFolderIds.value,
      tagTermSets: videoTagTermSets.value,
      sort,
      limit: 0,
      offset: 0,
    });
  if (!videoTotalsPage.ok) return videoTotalsPage;

  const photoTotalsPage = !photosMatchFilters
    ? ok(emptyPhotoPage)
    : photoEnabled
      ? photoPage
      : await deps.photos.collectionPage({
        match: photoMatch,
        rankingTerms: photoRankingTerms,
        from: input.filters.from,
        to: input.filters.to,
        folderId: photoFolderId,
        fingerprints: photoFingerprints,
        tagTermSets: photoTagTermSets.value,
        excludeMissing: input.filters.hideUnavailable,
        hidden: input.filters.hidden ?? 'exclude',
        sort,
        limit: 0,
        offset: 0,
      });
  if (!photoTotalsPage.ok) return photoTotalsPage;

  const merged = await mergePage(deps, {
    videoRows: videoPage.value.rows,
    photoRows: photoPage.value.rows,
    limit: input.limit,
    sort,
    videoOffset: cursor.value.video,
    photoOffset: cursor.value.photo,
  });
  if (!merged.ok) return merged;

  const keyset = sort !== 'relevance';
  const nextVideoOffset = cursor.value.video + merged.value.videoConsumed;
  const nextPhotoOffset = cursor.value.photo + merged.value.photoConsumed;
  const videoExhausted = !videoEnabled
    || (keyset
      ? sourceExhausted(videoPage.value.rows.length, merged.value.videoConsumed, input.limit)
      : nextVideoOffset >= videoPage.value.total);
  const photoExhausted = !photoEnabled
    || (keyset
      ? sourceExhausted(photoPage.value.rows.length, merged.value.photoConsumed, input.limit)
      : nextPhotoOffset >= photoPage.value.total);
  const nextCursor = videoExhausted && photoExhausted
    ? null
    : encodeCollectionCursor({
      v: 2,
      video: keyset ? 0 : nextVideoOffset,
      photo: keyset ? 0 : nextPhotoOffset,
      videoAfter: keyset
        ? videoAnchor(videoPage.value.rows[merged.value.videoConsumed - 1]) ?? cursor.value.videoAfter
        : null,
      photoAfter: keyset
        ? photoAnchor(photoPage.value.rows[merged.value.photoConsumed - 1]) ?? cursor.value.photoAfter
        : null,
    });

  return ok({
    query: input.query,
    media: input.media,
    limit: input.limit,
    total: videoPage.value.total + photoPage.value.total,
    videoTotal: videoPage.value.total,
    photoTotal: photoPage.value.total,
    mediaTotals: {
      all: videoTotalsPage.value.total + photoTotalsPage.value.total,
      video: videoTotalsPage.value.total,
      photo: photoTotalsPage.value.total,
    },
    count: merged.value.items.length,
    items: merged.value.items,
    nextCursor,
  });
};

const sourceExhausted = (fetched: number, consumed: number, limit: number): boolean =>
  fetched < limit && consumed === fetched;

const videoAnchor = (row: CatalogSearchRow | undefined): CollectionRowAnchor | null =>
  row === undefined
    ? null
    : {
      capturedAt: row.capturedAt,
      fileName: row.fileName,
      displayName: row.finalName !== null && row.finalName.length > 0 ? row.finalName : row.fileName,
      fingerprint: row.fingerprint,
    };

const photoAnchor = (row: PhotoSearchRow | undefined): CollectionRowAnchor | null =>
  row === undefined
    ? null
    : {
      capturedAt: row.capturedAt,
      fileName: row.fileName,
      displayName: row.fileName,
      fingerprint: row.fingerprint,
    };

const tagTermSetsFor = async (
  deps: CollectionDeps,
  media: 'video' | 'photo',
  tags: readonly string[],
  enabled: boolean,
): Promise<Result<string[][], AppError>> => {
  if (!enabled || tags.length === 0) return ok([]);
  const expansions = media === 'video'
    ? await deps.globalCatalog.expandTagTerms(tags)
    : await deps.photos.expandPhotoTagTerms(tags);
  if (!expansions.ok) return expansions;
  const equivalents = new Map(expansions.value.map((entry) => [entry.term, entry.equivalents]));
  return ok(tags.map((tag) => [tag, ...(equivalents.get(tag) ?? [])]));
};

const resolveOfflineFolderIds = async (
  deps: CollectionDeps,
  hideUnavailable: boolean,
): Promise<Result<string[], AppError>> => {
  if (!hideUnavailable) return ok([]);
  const folders = await deps.globalCatalog.listFolders();
  if (!folders.ok) return folders;
  const onlineMap = await batchFoldersOnline(
    deps.fs,
    folders.value.map((folder) => folder.currentPath),
    deps.folderProbeCache,
  );
  if (!onlineMap.ok) return onlineMap;
  const offline: string[] = [];
  for (const folder of folders.value) {
    if (!(onlineMap.value.get(folder.currentPath) ?? false)) offline.push(folder.folderId);
  }
  return ok(offline);
};

const fetchVideoPage = async (
  deps: CollectionDeps,
  input: {
    match: string | null;
    rankingTerms: string[];
    filters: CollectionFiltersInput;
    excludeFolderIds: string[];
    tagTermSets: string[][];
    sort: CatalogSearchSort;
    limit: number;
    offset: number;
    after?: CollectionRowAnchor | null | undefined;
  },
): Promise<Result<{ total: number; rows: CatalogSearchRow[] }, AppError>> => {
  const searched: CatalogSearchInput = {
    match: input.match,
    rankingTerms: input.rankingTerms,
    filters: {
      tagTermSets: input.tagTermSets,
      personIds: input.filters.people,
      place: input.filters.place,
      capturedFrom: input.filters.from,
      capturedTo: input.filters.to,
      hasGps: input.filters.hasGps,
      folderId: input.filters.folderId,
      excludeFolderIds: input.excludeFolderIds,
      excludeMissing: input.filters.hideUnavailable,
        hidden: input.filters.hidden ?? 'exclude',
    },
    sort: input.sort,
    limit: input.limit,
    offset: input.offset,
    after: input.after ?? null,
  };
  return deps.globalCatalog.search(searched);
};

const mergePage = async (
  deps: CollectionDeps,
  input: {
    videoRows: CatalogSearchRow[];
    photoRows: PhotoSearchRow[];
    limit: number;
    sort: CatalogSearchSort;
    videoOffset: number;
    photoOffset: number;
  },
): Promise<Result<{ items: CollectionItem[]; videoConsumed: number; photoConsumed: number }, AppError>> => {
  let videoIndex = 0;
  let photoIndex = 0;
  const selected: ({ kind: 'video'; row: CatalogSearchRow } | { kind: 'photo'; row: PhotoSearchRow })[] = [];

  while (selected.length < input.limit && (videoIndex < input.videoRows.length || photoIndex < input.photoRows.length)) {
    const videoRow = input.videoRows[videoIndex];
    const photoRow = input.photoRows[photoIndex];
    const pickVideo = videoRow !== undefined && (
      photoRow === undefined
      || (input.sort === 'relevance'
        ? (input.videoOffset + videoIndex) <= (input.photoOffset + photoIndex)
        : compareCollectionItems(
          input.sort,
          { media: 'video', capturedAt: videoRow.capturedAt, displayName: videoRow.finalName ?? videoRow.fileName, fileName: videoRow.fileName, fingerprint: videoRow.fingerprint },
          { media: 'photo', capturedAt: photoRow.capturedAt, displayName: photoRow.fileName, fileName: photoRow.fileName, fingerprint: photoRow.fingerprint },
        ) <= 0)
    );
    if (pickVideo && videoRow !== undefined) {
      selected.push({ kind: 'video', row: videoRow });
      videoIndex += 1;
      continue;
    }
    if (photoRow !== undefined) {
      selected.push({ kind: 'photo', row: photoRow });
      photoIndex += 1;
    }
  }

  const folderCache: VideoFolderCache = new Map();
  const uniqueFolders = new Map<string, CatalogSearchRow['folder']>();
  const videoRowsByFolder = new Map<string, CatalogSearchRow[]>();
  for (const entry of selected) {
    if (entry.kind === 'video') {
      if (!uniqueFolders.has(entry.row.folder.folderId)) {
        uniqueFolders.set(entry.row.folder.folderId, entry.row.folder);
      }
      const list = videoRowsByFolder.get(entry.row.folder.folderId);
      if (list === undefined) videoRowsByFolder.set(entry.row.folder.folderId, [entry.row]);
      else list.push(entry.row);
    }
  }
  const confirmedGridByFingerprint = new Map<string, string>();
  if (uniqueFolders.size > 0) {
    const onlineMap = await batchFoldersOnline(
      deps.fs,
      [...uniqueFolders.values()].map((folder) => folder.currentPath),
      deps.folderProbeCache,
    );
    if (!onlineMap.ok) return onlineMap;

    if (deps.folderProbeCache !== undefined) {
      const candidateGridPaths: string[] = [];
      const rowCandidates: { row: CatalogSearchRow; origGrid: string; finalGrid: string | null }[] = [];
      for (const entry of selected) {
        if (entry.kind !== 'video') continue;
        if (onlineMap.value.get(entry.row.folder.currentPath) !== true) continue;
        const root = folderArtifactRoot(deps.fs, entry.row.folder.currentPath);
        const origGrid = artifactPaths(deps.fs, root, deps.fs.join(entry.row.folder.currentPath, entry.row.fileName), null).gridThumbnailPath;
        candidateGridPaths.push(origGrid);
        const finalGrid = entry.row.finalName !== null && entry.row.finalName !== entry.row.fileName
          ? artifactPaths(deps.fs, root, deps.fs.join(entry.row.folder.currentPath, entry.row.finalName), null).gridThumbnailPath
          : null;
        if (finalGrid !== null) candidateGridPaths.push(finalGrid);
        rowCandidates.push({ row: entry.row, origGrid, finalGrid });
      }
      if (candidateGridPaths.length > 0) {
        const staleGrid = await deps.globalCatalog.listGridThumbnailCandidates(candidateGridPaths, GRID_THUMBNAIL_GENERATION_VERSION);
        if (staleGrid.ok) {
          const staleSet = new Set(staleGrid.value);
          for (const candidate of rowCandidates) {
            if (!staleSet.has(candidate.origGrid)) {
              confirmedGridByFingerprint.set(candidate.row.fingerprint, candidate.origGrid);
            } else if (candidate.finalGrid !== null && !staleSet.has(candidate.finalGrid)) {
              confirmedGridByFingerprint.set(candidate.row.fingerprint, candidate.finalGrid);
            }
          }
        }
      }
    }

    const folderStates = await Promise.all([...uniqueFolders.values()].map((folder) => {
      const rows = videoRowsByFolder.get(folder.folderId) ?? [];
      const allConfirmed = rows.length > 0 && rows.every((row) => confirmedGridByFingerprint.has(row.fingerprint));
      const online = onlineMap.value.get(folder.currentPath) ?? false;
      if (online && allConfirmed) {
        folderCache.set(folder.folderId, {
          online: true,
          offlineReason: null,
          artifactRoot: undefined,
          thumbsListing: null,
          folderListing: null,
        });
        return Promise.resolve(ok(folderCache.get(folder.folderId)));
      }
      return videoFolderStateFrom(deps, folderCache, folder, online, rows);
    }));
    for (const folderState of folderStates) {
      if (!folderState.ok) return folderState;
    }
  }

  const artifactsRoot = photoArtifactsRoot(deps.fs, deps.photos);
  const hydrated = await Promise.all(selected.map((entry) =>
    entry.kind === 'video'
      ? videoItemFrom(deps, folderCache, entry.row, confirmedGridByFingerprint.get(entry.row.fingerprint) ?? null)
      : photoItemFrom(deps, entry.row, artifactsRoot)));
  const items: CollectionItem[] = [];
  for (const item of hydrated) {
    if (!item.ok) return item;
    items.push(item.value);
  }

  return ok({ items, videoConsumed: videoIndex, photoConsumed: photoIndex });
};

const searchDepsFrom = (deps: CollectionDeps): SearchDeps => ({
  globalCatalog: deps.globalCatalog,
  fs: deps.fs,
  media: deps.media,
  folderProbeCache: deps.folderProbeCache,
});

interface VideoFolderState {
  online: boolean;
  offlineReason: OfflineReason | null;
  artifactRoot: ArtifactRoot | undefined;
  thumbsListing: DirectoryListingIndex | null;
  folderListing: DirectoryListingIndex | null;
}

type VideoFolderCache = Map<string, VideoFolderState>;

const thumbsListingHasRenamedCandidate = (
  fs: FileSystemPort,
  artifactRoot: ArtifactRoot,
  thumbsListing: DirectoryListingIndex,
  rows: readonly CatalogSearchRow[],
): boolean => {
  for (const row of rows) {
    if (row.finalName === null || row.finalName === row.fileName) continue;
    const renamedPath = fs.join(row.folder.currentPath, row.finalName);
    const { thumbnailPath, gridThumbnailPath } = artifactPaths(fs, artifactRoot, renamedPath, null);
    for (const candidatePath of [thumbnailPath, gridThumbnailPath]) {
      const name = fs.basename(candidatePath);
      if (thumbsListing.exact.has(name) || thumbsListing.lower.has(name.toLowerCase())) return true;
    }
  }
  return false;
};

const videoFolderStateFrom = async (
  deps: CollectionDeps,
  cache: VideoFolderCache,
  folder: CatalogSearchRow['folder'],
  knownOnline?: boolean,
  folderRows: readonly CatalogSearchRow[] = [],
): Promise<Result<VideoFolderState, AppError>> => {
  const cached = cache.get(folder.folderId);
  if (cached !== undefined) return ok(cached);
  const onlineResult = knownOnline !== undefined
    ? ok(knownOnline)
    : deps.folderProbeCache !== undefined
      ? await deps.folderProbeCache.folderExists(deps.fs, folder.currentPath)
      : await deps.fs.exists(folder.currentPath);
  if (!onlineResult.ok) return onlineResult;
  const online = onlineResult.value;
  const offlineReason = await resolveOfflineReason(deps.fs, folder.currentPath, online);
  if (!offlineReason.ok) return offlineReason;
  const artifactRootResult = online
    ? deps.folderProbeCache !== undefined
      ? await deps.folderProbeCache.discoverArtifactRoot(deps.fs, folder.currentPath, folder.folderId)
      : await discoverArtifactRoot(deps.fs, folder.currentPath, folder.folderId)
    : ok(undefined);
  if (!artifactRootResult.ok) return artifactRootResult;

  let thumbsListing: DirectoryListingIndex | null = null;
  let folderListing: DirectoryListingIndex | null = null;
  if (online && artifactRootResult.value !== undefined && deps.folderProbeCache !== undefined) {
    const thumbsDir = deps.fs.join(artifactRootResult.value.catalogDirectory, 'thumbnails');
    const thumbsResult = await deps.folderProbeCache.listDirectoryIndex(deps.fs, thumbsDir);
    if (thumbsResult.ok) {
      thumbsListing = thumbsResult.value;
      if (thumbsListingHasRenamedCandidate(deps.fs, artifactRootResult.value, thumbsListing, folderRows)) {
        const folderResult = await deps.folderProbeCache.listDirectoryIndex(deps.fs, folder.currentPath);
        if (folderResult.ok) folderListing = folderResult.value;
      }
    }
  }

  const state: VideoFolderState = {
    online,
    offlineReason: offlineReason.value,
    artifactRoot: artifactRootResult.value,
    thumbsListing,
    folderListing,
  };
  cache.set(folder.folderId, state);
  return ok(state);
};

const videoItemFrom = async (
  deps: CollectionDeps,
  cache: VideoFolderCache,
  row: CatalogSearchRow,
  confirmedGridThumbnailPath: string | null = null,
): Promise<Result<CollectionVideoItem, AppError>> => {
  const searchDeps = searchDepsFrom(deps);
  const folderState = await videoFolderStateFrom(deps, cache, row.folder);
  if (!folderState.ok) return folderState;
  const { online, offlineReason, artifactRoot, thumbsListing, folderListing } = folderState.value;
  const thumbnails = confirmedGridThumbnailPath !== null && online
    ? ok({ thumbnailPath: null, gridThumbnailPath: confirmedGridThumbnailPath })
    : online && artifactRoot !== undefined
      ? await resolveExistingVideoThumbnails(searchDeps, row, online, {
        artifactRoot,
        thumbsListing,
        folderListing,
        folderProbeCache: deps.folderProbeCache,
      })
      : ok({ thumbnailPath: null, gridThumbnailPath: null });
  if (!thumbnails.ok) return thumbnails;
  return ok({
    media: 'video',
    fingerprint: row.fingerprint,
    variantCount: row.variantCount,
    fileName: row.fileName,
    finalName: row.finalName,
    description: row.description,
    snippet: row.snippet,
    thumbnailPath: thumbnails.value.thumbnailPath,
    gridThumbnailPath: thumbnails.value.gridThumbnailPath,
    tags: row.tags,
    folder: {
      folderId: row.folder.folderId,
      currentPath: row.folder.currentPath,
      displayName: row.folder.displayName,
      online,
      offlineReason,
    },
    gps: row.gps,
    missing: row.missing,
    capturedAt: row.capturedAt,
    place: row.place,
    width: row.width,
    height: row.height,
  });
};

const photoItemFrom = async (
  deps: CollectionDeps,
  row: PhotoSearchRow,
  artifactsRoot: string,
): Promise<Result<CollectionPhotoItem, AppError>> => {
  const gridThumbPath = photoGridThumbPath(deps.fs, artifactsRoot, row.fingerprint);
  const gridExists = await deps.fs.exists(gridThumbPath);
  if (!gridExists.ok) return gridExists;
  return ok({
    media: 'photo',
    fingerprint: row.fingerprint,
    fileName: row.fileName,
    currentPath: row.currentPath,
    ext: row.ext,
    capturedAt: row.capturedAt,
    description: row.description,
    snippet: row.snippet,
    tags: row.tags,
    variantCount: row.variantCount,
    missingAt: row.missingAt,
    thumbPath: row.thumbState === 'done' ? photoThumbPath(deps.fs, artifactsRoot, row.fingerprint) : null,
    gridThumbPath: gridExists.value ? gridThumbPath : null,
    proxyPath: row.proxyState === 'done' ? photoProxyPath(deps.fs, artifactsRoot, row.fingerprint) : null,
  });
};
