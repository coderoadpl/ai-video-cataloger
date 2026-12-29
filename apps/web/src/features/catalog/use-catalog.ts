import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { type ListRevealRequest } from '../../components/ui/use-list-reveal.js';
import { type CatalogVideo, keyOf } from './core/index.js';
import { useThumbnailGeneration } from './use-thumbnail-generation.js';

const EMPTY: readonly CatalogVideo[] = [];

// The disabled query still validates its input, so it needs a non-empty folder sentinel.
const SCAN_DISABLED_FOLDER = '\u0000';

export interface CatalogState {
  videos: readonly CatalogVideo[];
  selectedVideo: CatalogVideo | null;
  selectedKey: string | null;
  revealRequest: ListRevealRequest | null;
  select: (video: CatalogVideo) => void;
  selectKey: (key: string) => void;
  revealKey: (key: string) => void;
  settleReveal: (token: number) => void;
  followRename: (oldKey: string, newKey: string) => void;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isGeneratingThumbnails: boolean;
  thumbnailFailedPaths: ReadonlySet<string>;
}

export const useCatalog = (folder: string | null): CatalogState => {
  const cached = useQuery({
    ...actions.scan({ folder: folder ?? SCAN_DISABLED_FOLDER, cached: true }),
    enabled: folder !== null,
  });
  const scan = useQuery({
    ...actions.scan({ folder: folder ?? SCAN_DISABLED_FOLDER, cached: false }),
    enabled: folder !== null,
  });
  const videos = scan.data?.videos ?? cached.data?.videos ?? EMPTY;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [revealRequest, setRevealRequest] = useState<ListRevealRequest | null>(null);
  const revealTokenRef = useRef(0);

  useEffect(() => {
    setSelectedKey(null);
    setRevealRequest(null);
  }, [folder]);

  const selectedVideo = useMemo(
    () => videos.find((video) => keyOf(video) === selectedKey) ?? null,
    [videos, selectedKey],
  );

  const select = useCallback((video: CatalogVideo) => {
    setSelectedKey(keyOf(video));
    setRevealRequest(null);
  }, []);

  const selectKey = useCallback((key: string) => {
    setSelectedKey(key);
    setRevealRequest(null);
  }, []);

  const revealKey = useCallback((key: string) => {
    revealTokenRef.current += 1;
    setSelectedKey(key);
    setRevealRequest({ key, token: revealTokenRef.current });
  }, []);

  const settleReveal = useCallback((token: number) => {
    setRevealRequest((current) => (current?.token === token ? null : current));
  }, []);

  const followRename = useCallback((oldKey: string, newKey: string) => {
    setSelectedKey((current) => (current === oldKey ? newKey : current));
    setRevealRequest((current) =>
      current !== null && current.key === oldKey ? { ...current, key: newKey } : current,
    );
  }, []);

  const { isGenerating, failedPaths } = useThumbnailGeneration(folder, videos);

  return {
    videos,
    selectedVideo,
    selectedKey,
    revealRequest,
    select,
    selectKey,
    revealKey,
    settleReveal,
    followRename,
    isLoading: videos.length === 0 && (cached.isLoading || scan.isLoading),
    isError: videos.length === 0 && scan.isError,
    error: scan.error ?? cached.error,
    isGeneratingThumbnails: isGenerating,
    thumbnailFailedPaths: failedPaths,
  };
};
