import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { isCancelledError, keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';

import { ApiError, type CollectionInput } from '@core/client/index.js';

import { actions } from '../../api.js';
import type { LibraryItem, LibraryMedia } from './core/index.js';
import { toSearchParams, type LibraryFilterState } from './core/filter-state.js';
import type { LibrarySort } from './core/folder-groups.js';

const PAGE_LIMIT = 200;
const EMPTY_MEDIA_TOTALS = { all: 0, video: 0, photo: 0 } as const;
const SEARCH_DEBOUNCE_MS = 220;

export interface LibraryState {
  query: string;
  effectiveSort: LibrarySort;
  setQuery: (query: string) => void;
  debouncedQuery: string;
  items: LibraryItem[];
  total: number;
  videoTotal: number;
  photoTotal: number;
  mediaTotals: { all: number; video: number; photo: number };
  isLoading: boolean;
  isRefreshing: boolean;
  isLoadingMore: boolean;
  isError: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
}

const messageOf = (error: unknown): string => {
  if (error instanceof ApiError) return error.appError.message;
  if (error instanceof Error) return error.message;
  return String(error);
};

const dedupeByFingerprint = (items: readonly LibraryItem[]): LibraryItem[] => {
  const seen = new Set<string>();
  const deduped: LibraryItem[] = [];
  for (const item of items) {
    if (seen.has(item.fingerprint)) continue;
    seen.add(item.fingerprint);
    deduped.push(item);
  }
  return deduped;
};

export const useLibrary = (input: {
  active: boolean;
  filters: LibraryFilterState;
  sort: LibrarySort;
  media: LibraryMedia;
  hideUnavailable: boolean;
  hidden: 'exclude' | 'only' | 'include';
  broadSearch?: boolean | undefined;
}): LibraryState => {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const instanceId = useId();
  const searchParams = toSearchParams(input.filters);

  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [query]);

  const effectiveSort: LibrarySort = input.sort === 'relevance' && debouncedQuery.length === 0 ? 'captured_desc' : input.sort;
  const collectionInput = {
    ...(debouncedQuery.length > 0 ? { query: debouncedQuery } : {}),
    ...(input.broadSearch === true ? { broad: true } : {}),
    tags: searchParams.tags,
    people: searchParams.people,
    ...(searchParams.place === null ? {} : { place: searchParams.place }),
    ...(searchParams.from === null ? {} : { from: searchParams.from }),
    ...(searchParams.to === null ? {} : { to: searchParams.to }),
    ...(searchParams.hasGps === null ? {} : { hasGps: searchParams.hasGps }),
    ...(searchParams.folderId === null ? {} : { folderId: searchParams.folderId }),
    sort: effectiveSort,
    media: input.media,
    hideUnavailable: input.hideUnavailable,
    hidden: input.hidden,
    limit: PAGE_LIMIT,
  } satisfies CollectionInput;

  const requestKey = JSON.stringify([input.sort, collectionInput]);
  const [pageSession, setPageSession] = useState({ requestKey, revision: 0 });
  const [loadRequest, setLoadRequest] = useState<{ pageCount: number; inFlight: boolean } | null>(null);
  const currentSession = pageSession.requestKey === requestKey
    ? pageSession
    : { requestKey, revision: pageSession.revision + 1 };
  if (currentSession !== pageSession) {
    setPageSession(currentSession);
    setLoadRequest(null);
  }

  const collection = useInfiniteQuery({
    ...actions.libraryCollectionInfinite(collectionInput, `${instanceId}:${currentSession.revision}`),
    enabled: input.active,
    gcTime: 0,
    placeholderData: keepPreviousData,
  });

  const pages = collection.data?.pages;
  const latestPage = pages?.at(-1);
  const items = useMemo(() => dedupeByFingerprint(pages?.flatMap((page) => page.items) ?? []), [pages]);
  const pageCount = pages?.length ?? 0;
  const { fetchNextPage, fetchStatus, hasNextPage, isError, isPlaceholderData } = collection;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isPlaceholderData && pageCount > 0) {
      setLoadRequest((current) => current ?? { pageCount, inFlight: false });
    }
  }, [hasNextPage, isPlaceholderData, pageCount]);

  useEffect(() => {
    if (loadRequest === null) return;
    if (!input.active) {
      setLoadRequest(null);
      return;
    }
    if (loadRequest.inFlight || fetchStatus !== 'idle' || isPlaceholderData) return;
    if (isError || !hasNextPage || pageCount > loadRequest.pageCount) {
      setLoadRequest(null);
      return;
    }

    const attempt = { ...loadRequest, inFlight: true };
    setLoadRequest(attempt);
    const settle = (stillNeedsPage: boolean) => {
      setLoadRequest((current) => current === attempt ? (stillNeedsPage ? loadRequest : null) : current);
    };
    void fetchNextPage({ cancelRefetch: false, throwOnError: true }).then(
      (result) => settle(result.hasNextPage && (result.data?.pages.length ?? 0) === loadRequest.pageCount),
      (error: unknown) => settle(isCancelledError(error)),
    );
  }, [fetchNextPage, fetchStatus, hasNextPage, input.active, isError, isPlaceholderData, loadRequest, pageCount]);

  return {
    query,
    effectiveSort,
    setQuery,
    debouncedQuery,
    items,
    total: latestPage?.total ?? 0,
    videoTotal: latestPage?.videoTotal ?? 0,
    photoTotal: latestPage?.photoTotal ?? 0,
    mediaTotals: latestPage?.mediaTotals ?? EMPTY_MEDIA_TOTALS,
    isLoading: input.active && collection.isLoading,
    isRefreshing: input.active
      && !collection.isLoading
      && (collection.isRefetching || query.trim() !== debouncedQuery),
    isLoadingMore: loadRequest !== null || collection.isFetchingNextPage,
    isError: collection.isError,
    error: collection.isError ? messageOf(collection.error) : null,
    hasMore: hasNextPage,
    loadMore,
  };
};
