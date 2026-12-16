import { useCallback, useMemo, useState } from 'react';

import { type CatalogVideo, keyOf } from './core/index.js';

export interface CatalogVideoRegistry {
  videosByKey: ReadonlyMap<string, CatalogVideo>;
  register: (videos: readonly CatalogVideo[]) => void;
  lookup: (key: string) => CatalogVideo | null;
}

export const useCatalogVideoRegistry = (): CatalogVideoRegistry => {
  const [registry, setRegistry] = useState(() => ({
    videosByKey: new Map<string, CatalogVideo>(),
    keysByHash: new Map<string, ReadonlySet<string>>(),
  }));
  const videosByKey = registry.videosByKey;
  const register = useCallback((videos: readonly CatalogVideo[]) => {
    if (videos.length === 0) return;
    setRegistry((current) => {
      if (videos.every((video) => current.videosByKey.get(keyOf(video)) === video)) return current;
      const next = new Map(current.videosByKey);
      const keysByHash = new Map(current.keysByHash);
      const changedHashes = new Map<string, Set<string>>();
      const keysFor = (hash: string): Set<string> => {
        const changed = changedHashes.get(hash);
        if (changed !== undefined) return changed;
        const keys = new Set(keysByHash.get(hash));
        changedHashes.set(hash, keys);
        keysByHash.set(hash, keys);
        return keys;
      };
      const freshKeys = new Set(videos.map(keyOf));
      for (const video of videos) {
        const key = keyOf(video);
        const previousHash = next.get(key)?.contentHash;
        if (previousHash != null && previousHash !== video.contentHash) keysFor(previousHash).delete(key);
        next.set(key, video);
        if (video.contentHash !== null) keysFor(video.contentHash).add(key);
      }
      for (const hash of new Set(videos.flatMap((video) => video.contentHash === null ? [] : [video.contentHash]))) {
        const keys = keysFor(hash);
        for (const key of keys) {
          if (freshKeys.has(key)) continue;
          next.delete(key);
          keys.delete(key);
        }
      }
      for (const [hash, keys] of changedHashes) {
        if (keys.size === 0) keysByHash.delete(hash);
      }
      return { videosByKey: next, keysByHash };
    });
  }, []);
  const lookup = useCallback((key: string) => videosByKey.get(key) ?? null, [videosByKey]);
  return useMemo(() => ({ videosByKey, register, lookup }), [videosByKey, register, lookup]);
};
