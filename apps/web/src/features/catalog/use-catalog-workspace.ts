import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AnalyzeScope } from '../../components/ui/ScopeAnalyzeToolbar.js';
import { parentDir } from '../../lib/media-url.js';
import { flattenTreeVideos, folderTrail, followRenamedKey, keyOf, type CatalogVideo } from './index.web.js';
import { useCatalog } from './use-catalog.js';
import { useCatalogTree } from './use-catalog-tree.js';
import { useCatalogVideoRegistry } from './use-catalog-video-registry.js';
import { useScopePreference } from './use-scope-preference.js';
import { useTreeScopeAvailability } from './use-tree-absent-files.js';

export const useCatalogWorkspace = (folder: string | null) => {
  const catalog = useCatalog(folder);
  const tree = useCatalogTree(folder);
  const videoRegistry = useCatalogVideoRegistry();
  const [scope, setScope] = useScopePreference(folder);
  const { selectKey, revealKey, followRename } = catalog;
  const listed = useMemo(() => {
    if (catalog.selectedVideo !== null) return catalog.selectedVideo;
    if (catalog.selectedKey === null) return null;
    const fromTree = tree.root === null
      ? null
      : flattenTreeVideos(tree.root).find((video) => keyOf(video) === catalog.selectedKey) ?? null;
    return fromTree ?? videoRegistry.lookup(catalog.selectedKey);
  }, [catalog.selectedVideo, catalog.selectedKey, tree.root, videoRegistry]);

  const [renamed, setRenamed] = useState<{ key: string; video: CatalogVideo } | null>(null);
  const selected = listed ?? (renamed !== null && renamed.key === catalog.selectedKey ? renamed.video : null);
  useEffect(() => {
    if (renamed !== null && (listed !== null || renamed.key !== catalog.selectedKey)) setRenamed(null);
  }, [catalog.selectedKey, listed, renamed]);
  const selectionRef = useRef({ key: catalog.selectedKey, video: selected });
  useEffect(() => {
    selectionRef.current = { key: catalog.selectedKey, video: selected };
  }, [catalog.selectedKey, selected]);
  const followRenamedSelection = useCallback((oldPath: string, newPath: string) => {
    const { key, video } = selectionRef.current;
    if (key === oldPath && video !== null) setRenamed({ key: newPath, video });
    followRename(oldPath, newPath);
  }, [followRename]);

  const selectedSnapshotRef = useRef<{ path: string; contentHash: string | null } | null>(null);
  useEffect(() => {
    if (selected !== null) selectedSnapshotRef.current = { path: selected.path, contentHash: selected.contentHash };
  }, [selected]);
  useEffect(() => {
    const currentKey = catalog.selectedKey;
    if (currentKey === null) return;
    const freshVideos = tree.root === null ? catalog.videos : [...catalog.videos, ...flattenTreeVideos(tree.root)];
    if (freshVideos.some((video) => video.path === currentKey)) return;
    if (videoRegistry.lookup(currentKey) !== null) return;
    if (selectedSnapshotRef.current?.path !== currentKey) return;
    const followed = followRenamedKey(selectedSnapshotRef.current, freshVideos);
    if (followed !== null && followed !== currentKey) followRename(currentKey, followed);
  }, [catalog.videos, tree.root, catalog.selectedKey, followRename, videoRegistry]);

  const subfolderVideoCount = useMemo(() => {
    const root = tree.root;
    if (root === null) return 0;
    return root.children.reduce((total, child) => total + (child.videoCount ?? child.videos.length), 0);
  }, [tree.root]);
  const treeScopeAvailable = useTreeScopeAvailability(folder, subfolderVideoCount);
  const effectiveScope: AnalyzeScope = treeScopeAvailable ? scope : 'folder';
  const showTree = effectiveScope === 'tree';
  const treePendingCount = Math.max(0, tree.videoTotal - tree.processedTotal);
  const treeCanAnalyze = tree.videoTotal > tree.processedTotal || tree.hasUnknownPending;
  const listsFolderOf = useCallback((path: string): boolean => {
    const parent = parentDir(path);
    if (parent === folder) return true;
    return showTree && tree.root !== null && folderTrail(tree.root, parent) !== null;
  }, [folder, showTree, tree.root]);
  const highlightedKey = selected === null ? catalog.selectedKey : keyOf(selected);
  return { catalog: { ...catalog, selectedKey: highlightedKey }, tree, videoRegistry, selected, selectKey, revealKey, listsFolderOf, followRenamedSelection, setScope,
    subfolderVideoCount, treeScopeAvailable, effectiveScope, showTree, treePendingCount, treeCanAnalyze };
};
