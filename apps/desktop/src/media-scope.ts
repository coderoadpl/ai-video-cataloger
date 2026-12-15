import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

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

export const resolveScopedImage = async (
  requestedPath: string,
  rootFolder: string | null,
  maxBytes = MAX_MEDIA_BYTES,
  extraRoots: readonly MediaRoot[] = [],
): Promise<string | null> => {
  if (!ALLOWED_EXTENSIONS.has(path.extname(requestedPath).toLowerCase())) return null;

  const realRequested = await resolveAnyScopedPath(
    requestedPath,
    rootFolder === null ? extraRoots : [{ path: rootFolder }, ...extraRoots],
  );
  if (realRequested === null) return null;

  try {
    const stats = await stat(realRequested);
    if (!stats.isFile()) return null;
    if (stats.size > maxBytes) return null;
  } catch {
    return null;
  }

  return realRequested;
};

export const resolveScopedMedia = async (
  requestedPath: string,
  rootFolder: string | null,
  extraRoots: readonly MediaRoot[] = [],
): Promise<string | null> => {
  const extension = path.extname(requestedPath).toLowerCase();
  if (ALLOWED_EXTENSIONS.has(extension)) return resolveScopedImage(requestedPath, rootFolder, MAX_MEDIA_BYTES, extraRoots);
  if (!ALLOWED_VIDEO_EXTENSIONS.has(extension)) return null;

  const videoExtraRoots = extraRoots.filter((root) => root.grants === 'media');
  const realRequested = await resolveAnyScopedPath(
    requestedPath,
    rootFolder === null ? videoExtraRoots : [{ path: rootFolder }, ...videoExtraRoots],
  );
  if (realRequested === null) return null;

  try {
    const stats = await stat(realRequested);
    if (!stats.isFile()) return null;
  } catch {
    return null;
  }

  return realRequested;
};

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

const ROOT_CACHE_TTL_MS = 5_000;
const ROOT_CACHE_LIMIT = 2_048;
const canonicalRoots = new Map<string, { expiresAt: number; resolved: Promise<string | null> }>();

const liveCanonicalRoot = (rootPath: string): Promise<string | null> => {
  if (canonicalRoots.size >= ROOT_CACHE_LIMIT && !canonicalRoots.has(rootPath)) {
    const oldest = canonicalRoots.keys().next().value;
    if (oldest !== undefined) canonicalRoots.delete(oldest);
  }
  const resolved = realpath(rootPath).catch(() => {
    if (canonicalRoots.get(rootPath)?.resolved === resolved) canonicalRoots.delete(rootPath);
    return null;
  });
  canonicalRoots.set(rootPath, { expiresAt: Date.now() + ROOT_CACHE_TTL_MS, resolved });
  return resolved;
};

const canonicalRoot = (rootPath: string): { fromCache: boolean; resolved: Promise<string | null> } => {
  const cached = canonicalRoots.get(rootPath);
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    return { fromCache: true, resolved: cached.resolved };
  }
  return { fromCache: false, resolved: liveCanonicalRoot(rootPath) };
};

const containsScopedPath = (realRoot: string, realRequested: string, root: MediaRoot): boolean => {
  const relative = path.relative(realRoot, realRequested);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  if (root.allowedChildren !== undefined && !root.allowedChildren.has(relative.split(path.sep)[0] ?? '')) return false;
  return true;
};

const resolveAnyScopedPath = async (
  requestedPath: string,
  roots: readonly MediaRoot[],
): Promise<string | null> => {
  if (!path.isAbsolute(requestedPath)) return null;
  let realRequested: string;
  try {
    realRequested = await realpath(requestedPath);
  } catch {
    return null;
  }
  const staleCandidates: MediaRoot[] = [];
  for (const root of roots) {
    const { fromCache, resolved } = canonicalRoot(root.path);
    const realRoot = await resolved;
    if (realRoot !== null && containsScopedPath(realRoot, realRequested, root)) {
      if (!fromCache) return realRequested;
      const verifiedRoot = await liveCanonicalRoot(root.path);
      if (verifiedRoot !== null && containsScopedPath(verifiedRoot, realRequested, root)) {
        return realRequested;
      }
      continue;
    }
    if (fromCache) staleCandidates.push(root);
  }
  for (const root of staleCandidates) {
    const verifiedRoot = await liveCanonicalRoot(root.path);
    if (verifiedRoot !== null && containsScopedPath(verifiedRoot, realRequested, root)) {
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
