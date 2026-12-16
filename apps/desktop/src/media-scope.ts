import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { canonicalPath } from '@core/domain/index.js';

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm']);
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

export interface MediaRoot {
  path: string;
  allowedChildren?: ReadonlySet<string> | undefined;
  grants?: 'images' | 'media' | undefined;
}

// A folder the app cannot write keeps its thumbnails and frames in the home mirror, not beside the
// video, so scoping media to the opened folder alone leaves every read-only folder blank — search
// renders those thumbnails for folders that are not the current one. The mirror is admitted one
// folder id at a time instead of wholesale: only the folders the catalog knows can be read.
// A writable catalog folder keeps its thumbnails/frames beside the video, in its own
// `.ai-video-cataloger` sidecar — not the home mirror above. Without an explicit root per known
// folder, only the currently-open folder's sidecar was reachable, so search/Library thumbnails from
// any other writable catalog folder rendered blank (Library spec 1, media-scope fix).
export const catalogMediaRoots = (
  homeDirectory: string,
  mirrorFolderIds: Iterable<string>,
  catalogFolderPaths: readonly string[] = [],
): readonly MediaRoot[] => [
  { path: path.join(homeDirectory, '.ai-video-cataloger', 'faces') },
  {
    path: path.join(homeDirectory, '.ai-video-cataloger', 'read-only-folders'),
    allowedChildren: new Set(mirrorFolderIds),
  },
  { path: path.join(homeDirectory, '.ai-video-cataloger', 'photo-artifacts') },
  ...catalogFolderPaths.map((folderPath) => ({ path: path.join(folderPath, '.ai-video-cataloger') })),
  // The catalogued folder itself, distinct from its images-only sidecar above: this is what lets
  // Library preview play a catalogued video that lives outside the currently open folder.
  ...catalogFolderPaths.map((folderPath): MediaRoot => ({ path: folderPath, grants: 'media' })),
];

export const parseMediaUrl = (urlValue: string): string | null => {
  try {
    const url = new URL(urlValue);
    if (url.protocol !== 'media:' || url.hostname !== 'local') return null;
    const encoded = url.pathname.replace(/^\//, '');
    if (encoded.length === 0) return null;
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
};

export interface MediaScopeFsOps {
  realpath: (targetPath: string) => Promise<string>;
  stat: (targetPath: string) => Promise<{ isFile: () => boolean; size: number }>;
}

const DEFAULT_FS_OPS: MediaScopeFsOps = { realpath, stat };

export interface ResolvedScopedMediaFile {
  path: string;
  size: number;
}

export const resolveScopedImageFile = async (
  requestedPath: string,
  rootFolder: string | null,
  maxBytes = MAX_MEDIA_BYTES,
  extraRoots: readonly MediaRoot[] = [],
  fsOps: MediaScopeFsOps = DEFAULT_FS_OPS,
): Promise<ResolvedScopedMediaFile | null> => {
  if (!ALLOWED_EXTENSIONS.has(path.extname(requestedPath).toLowerCase())) return null;

  const realRequested = await resolveAnyScopedPath(
    requestedPath,
    rootFolder === null ? extraRoots : [{ path: rootFolder }, ...extraRoots],
    fsOps,
  );
  if (realRequested === null) return null;

  try {
    const stats = await fsOps.stat(realRequested);
    if (!stats.isFile()) return null;
    if (stats.size > maxBytes) return null;
    return { path: realRequested, size: stats.size };
  } catch {
    return null;
  }
};

export const resolveScopedImage = async (
  requestedPath: string,
  rootFolder: string | null,
  maxBytes = MAX_MEDIA_BYTES,
  extraRoots: readonly MediaRoot[] = [],
): Promise<string | null> =>
  (await resolveScopedImageFile(requestedPath, rootFolder, maxBytes, extraRoots))?.path ?? null;

export const resolveScopedMediaFile = async (
  requestedPath: string,
  rootFolder: string | null,
  extraRoots: readonly MediaRoot[] = [],
  fsOps: MediaScopeFsOps = DEFAULT_FS_OPS,
): Promise<ResolvedScopedMediaFile | null> => {
  const extension = path.extname(requestedPath).toLowerCase();
  if (ALLOWED_EXTENSIONS.has(extension)) {
    return resolveScopedImageFile(requestedPath, rootFolder, MAX_MEDIA_BYTES, extraRoots, fsOps);
  }
  if (!ALLOWED_VIDEO_EXTENSIONS.has(extension)) return null;

  const videoExtraRoots = extraRoots.filter((root) => root.grants === 'media');
  const realRequested = await resolveAnyScopedPath(
    requestedPath,
    rootFolder === null ? videoExtraRoots : [{ path: rootFolder }, ...videoExtraRoots],
    fsOps,
  );
  if (realRequested === null) return null;

  try {
    const stats = await fsOps.stat(realRequested);
    if (!stats.isFile()) return null;
    return { path: realRequested, size: stats.size };
  } catch {
    return null;
  }
};

export const resolveScopedMedia = async (
  requestedPath: string,
  rootFolder: string | null,
  extraRoots: readonly MediaRoot[] = [],
): Promise<string | null> =>
  (await resolveScopedMediaFile(requestedPath, rootFolder, extraRoots))?.path ?? null;

export const resolveRevealPath = async (
  requestedPath: string,
  rootFolders: readonly (string | null)[],
): Promise<string | null> => {
  if (!path.isAbsolute(requestedPath)) return null;
  const roots = rootFolders
    .filter((folder): folder is string => folder !== null)
    .map((folder) => ({ path: folder }));
  return resolveAnyScopedPath(requestedPath, roots);
};

export const resolveRegisteredRevealPath = async (
  requestedPath: string,
  currentFolder: string | null,
  catalogFolderPaths: readonly string[],
  photoRootPaths: readonly string[],
): Promise<string | null> =>
  resolveRevealPath(requestedPath, [currentFolder, ...catalogFolderPaths, ...photoRootPaths]);

interface PreparedRoot {
  root: MediaRoot;
  rawPath: string;
  normalizedRoot: string;
  prefix: string;
  normalizedRootNfc: string;
  prefixNfc: string;
  canUseLexicalFastPath: boolean;
  isVolumePath: boolean;
}

const MAX_NON_LEXICAL_LIVE_PROBES = 16;
const inFlightRootRealpaths = new Map<string, Promise<string | null>>();
const preparedRootCache = new WeakMap<MediaRoot, PreparedRoot>();

const isLexicallyCleanAbsolute = (value: string): boolean => {
  if (!path.isAbsolute(value)) return false;
  const segments = value.split(path.sep);
  return !segments.includes('.') && !segments.includes('..');
};

const prepareRoot = (root: MediaRoot): PreparedRoot => {
  const cached = preparedRootCache.get(root);
  if (cached !== undefined && cached.rawPath === root.path) return cached;
  const normalizedRoot = path.resolve(root.path);
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  const normalizedRootNfc = canonicalPath(normalizedRoot);
  const prefixNfc = canonicalPath(prefix);
  const prepared: PreparedRoot = {
    root,
    rawPath: root.path,
    normalizedRoot,
    prefix,
    normalizedRootNfc,
    prefixNfc,
    canUseLexicalFastPath: isLexicallyCleanAbsolute(root.path),
    isVolumePath: normalizedRoot.startsWith('/Volumes/'),
  };
  preparedRootCache.set(root, prepared);
  return prepared;
};

const prepareRoots = (roots: readonly MediaRoot[]): readonly PreparedRoot[] => roots.map(prepareRoot);

const matchesAllowedChild = (allowedChildren: ReadonlySet<string> | undefined, rest: string): boolean => {
  if (allowedChildren === undefined) return true;
  const sepIndex = rest.indexOf(path.sep);
  const firstChild = sepIndex === -1 ? rest : rest.slice(0, sepIndex);
  return allowedChildren.has(firstChild) || allowedChildren.has(canonicalPath(firstChild));
};

const lexicalContainsExact = (prepared: PreparedRoot, candidate: string): boolean => {
  if (candidate === prepared.normalizedRoot) {
    return prepared.root.allowedChildren === undefined;
  }
  if (!candidate.startsWith(prepared.prefix)) return false;
  return matchesAllowedChild(prepared.root.allowedChildren, candidate.slice(prepared.prefix.length));
};

const lexicalContainsNfc = (prepared: PreparedRoot, candidateNfc: string): boolean => {
  if (candidateNfc === prepared.normalizedRootNfc) {
    return prepared.root.allowedChildren === undefined;
  }
  if (!candidateNfc.startsWith(prepared.prefixNfc)) return false;
  return matchesAllowedChild(prepared.root.allowedChildren, candidateNfc.slice(prepared.prefixNfc.length));
};

const liveCanonicalRoot = (rootPath: string, fsOps: MediaScopeFsOps): Promise<string | null> => {
  const useSharedInFlight = fsOps === DEFAULT_FS_OPS;
  if (useSharedInFlight) {
    const running = inFlightRootRealpaths.get(rootPath);
    if (running !== undefined) return running;
  }
  const promise = fsOps.realpath(rootPath).then(
    (resolved) => resolved,
    () => null,
  ).finally(() => {
    if (useSharedInFlight && inFlightRootRealpaths.get(rootPath) === promise) inFlightRootRealpaths.delete(rootPath);
  });
  if (useSharedInFlight) inFlightRootRealpaths.set(rootPath, promise);
  return promise;
};

const containsScopedPath = (realRoot: string, realRequested: string, root: MediaRoot): boolean => {
  const relative = path.relative(realRoot, realRequested);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  if (root.allowedChildren !== undefined) {
    const firstChild = relative.split(path.sep)[0] ?? '';
    if (!root.allowedChildren.has(firstChild) && !root.allowedChildren.has(canonicalPath(firstChild))) return false;
  }
  return true;
};

const resolveAnyScopedPath = async (
  requestedPath: string,
  roots: readonly MediaRoot[],
  fsOps: MediaScopeFsOps = DEFAULT_FS_OPS,
): Promise<string | null> => {
  if (!path.isAbsolute(requestedPath)) return null;
  const normalizedRequested = path.resolve(requestedPath);
  let realRequested: string;
  try {
    realRequested = await fsOps.realpath(requestedPath);
  } catch {
    return null;
  }

  const requestedIsCanonical = realRequested === normalizedRequested;
  const realRequestedNfc = canonicalPath(realRequested);
  const normalizedRequestedNfc = canonicalPath(normalizedRequested);
  const prepared = prepareRoots(roots);
  const lexicalMatches: PreparedRoot[] = [];
  const nonLexicalRoots: PreparedRoot[] = [];
  for (const entry of prepared) {
    if (
      lexicalContainsExact(entry, realRequested)
      || lexicalContainsNfc(entry, realRequestedNfc)
      || (!requestedIsCanonical && (lexicalContainsExact(entry, normalizedRequested) || lexicalContainsNfc(entry, normalizedRequestedNfc)))
    ) {
      lexicalMatches.push(entry);
    } else {
      nonLexicalRoots.push(entry);
    }
  }

  for (const entry of lexicalMatches) {
    // When both requested and root are lexically clean and realpath(requested) === path.resolve(requested), no prefix component including root is a symlink or traversal segment.
    if (requestedIsCanonical && entry.canUseLexicalFastPath && lexicalContainsExact(entry, realRequested)) {
      return realRequested;
    }
    const verifiedRoot = await liveCanonicalRoot(entry.root.path, fsOps);
    if (verifiedRoot !== null && containsScopedPath(verifiedRoot, realRequested, entry.root)) {
      return realRequested;
    }
  }

  // Never walk hundreds of unrelated network roots on a miss: check all roots on small sets,
  // and on large catalogs check only traversal roots plus up to MAX_NON_LEXICAL_LIVE_PROBES local roots.
  let localProbesRemaining = MAX_NON_LEXICAL_LIVE_PROBES;
  const largeSet = nonLexicalRoots.length > MAX_NON_LEXICAL_LIVE_PROBES;
  for (const entry of nonLexicalRoots) {
    if (largeSet && entry.canUseLexicalFastPath) {
      if (entry.isVolumePath || localProbesRemaining <= 0) continue;
      localProbesRemaining -= 1;
    }
    const verifiedRoot = await liveCanonicalRoot(entry.root.path, fsOps);
    if (verifiedRoot !== null && containsScopedPath(verifiedRoot, realRequested, entry.root)) {
      return realRequested;
    }
  }
  return null;
};

export const resolveScopedPath = async (
  requestedPath: string,
  rootFolder: string | null,
): Promise<string | null> =>
  rootFolder === null ? null : resolveAnyScopedPath(requestedPath, [{ path: rootFolder }]);
