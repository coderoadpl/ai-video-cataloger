import { ok, type AppError, type Result } from '@core/domain/index.js';

import type { DirectoryEntry, FileSystemPort } from '../ports.js';
import { discoverArtifactRoot, type ArtifactRoot } from './artifact-root.js';

export interface FolderProbeCacheOptions {
  folderExistsTtlMs?: number;
  artifactRootTtlMs?: number;
  dirListTtlMs?: number;
  hashTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export interface DirectoryListingIndex {
  readonly exact: ReadonlyMap<string, DirectoryEntry>;
  readonly lower: ReadonlyMap<string, DirectoryEntry>;
}

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_FOLDER_EXISTS_TTL_MS = 180_000;
const DEFAULT_ARTIFACT_ROOT_TTL_MS = 300_000;
const DEFAULT_DIR_LIST_TTL_MS = 180_000;
const DEFAULT_HASH_TTL_MS = 300_000;
const DEFAULT_MAX_ENTRIES = 4_096;
const PARENT_BATCH_THRESHOLD = 3;

const macMountRootOf = (folderPath: string): string | null => {
  if (!folderPath.startsWith('/Volumes/')) return null;
  const secondSlash = folderPath.indexOf('/', '/Volumes/'.length);
  return secondSlash === -1 ? null : folderPath.slice(0, secondSlash);
};

const indexDirectoryEntries = (entries: readonly DirectoryEntry[]): DirectoryListingIndex => {
  const exact = new Map<string, DirectoryEntry>();
  const lower = new Map<string, DirectoryEntry>();
  for (const entry of entries) {
    exact.set(entry.name, entry);
    const key = entry.name.toLowerCase();
    if (!lower.has(key)) lower.set(key, entry);
  }
  return { exact, lower };
};

export class FolderProbeCache {
  private readonly folderExistsTtlMs: number;
  private readonly artifactRootTtlMs: number;
  private readonly dirListTtlMs: number;
  private readonly hashTtlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  private generation = 0;
  private readonly dirGenerations = new Map<string, number>();
  private readonly artifactRootGenerations = new Map<string, number>();

  private readonly existsCache = new Map<string, TimedEntry<boolean>>();
  private readonly existsInFlight = new Map<string, Promise<Result<boolean, AppError>>>();
  private readonly artifactRootCache = new Map<string, TimedEntry<ArtifactRoot>>();
  private readonly artifactRootInFlight = new Map<string, Promise<Result<ArtifactRoot, AppError>>>();
  private readonly dirCache = new Map<string, TimedEntry<DirectoryListingIndex>>();
  private readonly dirInFlight = new Map<string, Promise<Result<DirectoryListingIndex, AppError>>>();
  private readonly hashCache = new Map<string, TimedEntry<string | null>>();
  private readonly hashInFlight = new Map<string, Promise<Result<string | null, AppError>>>();

  constructor(options: FolderProbeCacheOptions = {}) {
    this.folderExistsTtlMs = options.folderExistsTtlMs ?? DEFAULT_FOLDER_EXISTS_TTL_MS;
    this.artifactRootTtlMs = options.artifactRootTtlMs ?? DEFAULT_ARTIFACT_ROOT_TTL_MS;
    this.dirListTtlMs = options.dirListTtlMs ?? DEFAULT_DIR_LIST_TTL_MS;
    this.hashTtlMs = options.hashTtlMs ?? DEFAULT_HASH_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());
  }

  invalidateAll(): void {
    this.generation += 1;
    this.dirGenerations.clear();
    this.artifactRootGenerations.clear();
    this.existsCache.clear();
    this.existsInFlight.clear();
    this.artifactRootCache.clear();
    this.artifactRootInFlight.clear();
    this.dirCache.clear();
    this.dirInFlight.clear();
    this.hashCache.clear();
    this.hashInFlight.clear();
  }

  invalidateDirectory(dirPath: string): void {
    this.dirGenerations.set(dirPath, (this.dirGenerations.get(dirPath) ?? 0) + 1);
    this.dirCache.delete(dirPath);
    this.dirInFlight.delete(dirPath);
  }

  invalidateArtifactRoot(folderPath: string, folderId?: string): void {
    const key = `${folderPath}\0${folderId ?? ''}`;
    this.artifactRootGenerations.set(key, (this.artifactRootGenerations.get(key) ?? 0) + 1);
    this.artifactRootCache.delete(key);
    this.artifactRootInFlight.delete(key);
  }

  private putBounded<T>(cache: Map<string, TimedEntry<T>>, key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (cache.size >= this.maxEntries && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  private getFresh<T>(cache: Map<string, TimedEntry<T>>, key: string): T | undefined {
    const entry = cache.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= this.now()) {
      cache.delete(key);
      return undefined;
    }
    return entry.value;
  }

  folderExists(fs: FileSystemPort, targetPath: string): Promise<Result<boolean, AppError>> {
    const fresh = this.getFresh(this.existsCache, targetPath);
    if (fresh !== undefined) return Promise.resolve(ok(fresh));
    const running = this.existsInFlight.get(targetPath);
    if (running !== undefined) return running;
    const gen = this.generation;
    const promise = fs.exists(targetPath).then((result) => {
      if (result.ok && gen === this.generation) {
        this.putBounded(this.existsCache, targetPath, result.value, this.folderExistsTtlMs);
      }
      return result;
    }).finally(() => {
      if (this.existsInFlight.get(targetPath) === promise) this.existsInFlight.delete(targetPath);
    });
    this.existsInFlight.set(targetPath, promise);
    return promise;
  }

  listDirectoryIndex(fs: FileSystemPort, dirPath: string): Promise<Result<DirectoryListingIndex, AppError>> {
    const fresh = this.getFresh(this.dirCache, dirPath);
    if (fresh !== undefined) return Promise.resolve(ok(fresh));
    const running = this.dirInFlight.get(dirPath);
    if (running !== undefined) return running;
    const gen = this.generation;
    const dirGen = this.dirGenerations.get(dirPath) ?? 0;
    const promise = fs.listDirectory(dirPath).then((result) => {
      if (!result.ok) return result;
      const indexed = indexDirectoryEntries(result.value);
      if (gen === this.generation && (this.dirGenerations.get(dirPath) ?? 0) === dirGen) {
        this.putBounded(this.dirCache, dirPath, indexed, this.dirListTtlMs);
      }
      return ok(indexed);
    }).finally(() => {
      if (this.dirInFlight.get(dirPath) === promise) this.dirInFlight.delete(dirPath);
    });
    this.dirInFlight.set(dirPath, promise);
    return promise;
  }

  discoverArtifactRoot(
    fs: FileSystemPort,
    folderPath: string,
    folderId?: string,
  ): Promise<Result<ArtifactRoot, AppError>> {
    const key = `${folderPath}\0${folderId ?? ''}`;
    const fresh = this.getFresh(this.artifactRootCache, key);
    if (fresh !== undefined) return Promise.resolve(ok(fresh));
    const running = this.artifactRootInFlight.get(key);
    if (running !== undefined) return running;
    const gen = this.generation;
    const rootGen = this.artifactRootGenerations.get(key) ?? 0;
    const promise = discoverArtifactRoot(fs, folderPath, folderId).then((result) => {
      if (result.ok && gen === this.generation && (this.artifactRootGenerations.get(key) ?? 0) === rootGen) {
        this.putBounded(this.artifactRootCache, key, result.value, this.artifactRootTtlMs);
      }
      return result;
    }).finally(() => {
      if (this.artifactRootInFlight.get(key) === promise) this.artifactRootInFlight.delete(key);
    });
    this.artifactRootInFlight.set(key, promise);
    return promise;
  }

  partialContentHash(fs: FileSystemPort, filePath: string): Promise<Result<string | null, AppError>> {
    const fresh = this.getFresh(this.hashCache, filePath);
    if (fresh !== undefined) return Promise.resolve(ok(fresh));
    const running = this.hashInFlight.get(filePath);
    if (running !== undefined) return running;
    const gen = this.generation;
    const promise = fs.partialContentHash(filePath).then((result) => {
      if (result.ok && gen === this.generation) {
        this.putBounded(this.hashCache, filePath, result.value, this.hashTtlMs);
      }
      return result;
    }).finally(() => {
      if (this.hashInFlight.get(filePath) === promise) this.hashInFlight.delete(filePath);
    });
    this.hashInFlight.set(filePath, promise);
    return promise;
  }

  async batchFoldersOnline(
    fs: FileSystemPort,
    folderPaths: readonly string[],
  ): Promise<Result<Map<string, boolean>, AppError>> {
    const gen = this.generation;
    const results = new Map<string, boolean>();
    const uncached: string[] = [];
    const seen = new Set<string>();
    for (const folderPath of folderPaths) {
      if (seen.has(folderPath)) continue;
      seen.add(folderPath);
      const fresh = this.getFresh(this.existsCache, folderPath);
      if (fresh !== undefined) {
        results.set(folderPath, fresh);
      } else {
        uncached.push(folderPath);
      }
    }
    if (uncached.length === 0) return ok(results);

    const mountRoots = new Set<string>();
    for (const folderPath of uncached) {
      const mountRoot = macMountRootOf(folderPath);
      if (mountRoot !== null) mountRoots.add(mountRoot);
    }
    const offlineMounts = new Set<string>();
    if (mountRoots.size > 0) {
      const mountChecks = await Promise.all([...mountRoots].map(async (mountRoot) => ({
        mountRoot,
        exists: await this.folderExists(fs, mountRoot),
      })));
      for (const check of mountChecks) {
        if (!check.exists.ok) return check.exists;
        if (!check.exists.value) offlineMounts.add(check.mountRoot);
      }
    }

    const byParent = new Map<string, string[]>();
    const remaining: string[] = [];
    for (const folderPath of uncached) {
      const mountRoot = macMountRootOf(folderPath);
      if (mountRoot !== null && offlineMounts.has(mountRoot)) {
        results.set(folderPath, false);
        if (gen === this.generation) this.putBounded(this.existsCache, folderPath, false, this.folderExistsTtlMs);
        continue;
      }
      const parent = fs.dirname(folderPath);
      if (parent === folderPath) {
        remaining.push(folderPath);
        continue;
      }
      const list = byParent.get(parent);
      if (list === undefined) byParent.set(parent, [folderPath]);
      else list.push(folderPath);
    }

    const directChecks: string[] = [...remaining];
    const parentBatches: { parent: string; children: string[] }[] = [];
    for (const [parent, children] of byParent) {
      if (children.length >= PARENT_BATCH_THRESHOLD) {
        parentBatches.push({ parent, children });
      } else {
        for (const child of children) directChecks.push(child);
      }
    }

    const batchOutcomes = await Promise.all(parentBatches.map(async ({ parent, children }) => ({
      parent,
      children,
      listing: await this.listDirectoryIndex(fs, parent),
    })));

    for (const { children, listing } of batchOutcomes) {
      if (!listing.ok) {
        for (const child of children) directChecks.push(child);
        continue;
      }
      for (const child of children) {
        const name = fs.basename(child);
        const exact = listing.value.exact.get(name);
        if (exact !== undefined) {
          if (exact.kind === 'directory') {
            results.set(child, true);
            if (gen === this.generation) this.putBounded(this.existsCache, child, true, this.folderExistsTtlMs);
          } else {
            directChecks.push(child);
          }
          continue;
        }
        const caseMatch = listing.value.lower.get(name.toLowerCase());
        if (caseMatch !== undefined) {
          directChecks.push(child);
          continue;
        }
        results.set(child, false);
        if (gen === this.generation) this.putBounded(this.existsCache, child, false, this.folderExistsTtlMs);
      }
    }

    if (directChecks.length > 0) {
      const checks = await Promise.all(directChecks.map(async (folderPath) => ({
        folderPath,
        exists: await this.folderExists(fs, folderPath),
      })));
      for (const check of checks) {
        if (!check.exists.ok) return check.exists;
        results.set(check.folderPath, check.exists.value);
      }
    }

    return ok(results);
  }
}

export const batchFoldersOnline = async (
  fs: FileSystemPort,
  folderPaths: readonly string[],
  cache?: FolderProbeCache | undefined,
): Promise<Result<Map<string, boolean>, AppError>> => {
  if (cache !== undefined) return cache.batchFoldersOnline(fs, folderPaths);
  const unique = [...new Set(folderPaths)];
  const checks = await Promise.all(unique.map(async (folderPath) => ({
    folderPath,
    exists: await fs.exists(folderPath),
  })));
  const results = new Map<string, boolean>();
  for (const check of checks) {
    if (!check.exists.ok) return check.exists;
    results.set(check.folderPath, check.exists.value);
  }
  return ok(results);
};
