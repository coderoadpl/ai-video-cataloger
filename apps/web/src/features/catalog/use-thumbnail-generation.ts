import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type z } from 'zod';

import type { catalogTreeFolderOutputSchema, scanOutputSchema } from '@core/contract/index.js';
import { actions } from '../../api.js';
import { type CatalogVideo } from './core/index.js';

const EMPTY: readonly CatalogVideo[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();
const FOREGROUND_THUMBNAIL_COUNT = 12;
type ScanOutput = z.output<typeof scanOutputSchema>;
type TreeFolderOutput = z.output<typeof catalogTreeFolderOutputSchema>;

const parentFolder = (path: string): string => {
  const separator = path.lastIndexOf('/');
  return separator <= 0 ? path : path.slice(0, separator);
};

const THUMBNAIL_CONCURRENCY = 4;
const THUMBNAIL_BATCH_SIZE = 16;

const withThumbnails = (
  videos: readonly CatalogVideo[],
  thumbnails: ReadonlyMap<string, string>,
): CatalogVideo[] => videos.map((entry) => {
  const thumbnailPath = thumbnails.get(entry.path);
  return thumbnailPath === undefined ? entry
    : { ...entry, artifacts: { ...entry.artifacts, thumbnailPath, thumbnailMtime: Date.now() } };
});

// A read-only folder keeps its thumbnails in the home mirror, which the first analysis of the
// session creates: an attempt made before that has nowhere to write, so a completed analysis earns
// the file one more try instead of a placeholder that survives until the next launch.
const attemptPhase = (video: CatalogVideo): 'before-analysis' | 'after-analysis' =>
  video.status === 'completed' ? 'after-analysis' : 'before-analysis';

export interface ThumbnailGenerationState {
  isGenerating: boolean;
  failedPaths: ReadonlySet<string>;
}

export const useThumbnailGeneration = (
  folder: string | null,
  videos: readonly CatalogVideo[] = EMPTY,
  priority: 'viewport-first' | 'background' = 'viewport-first',
): ThumbnailGenerationState => {
  const queryClient = useQueryClient();
  const generate = useMutation(actions.generateThumbnail);
  const runThumbnail = generate.mutateAsync;

  const [isGenerating, setIsGenerating] = useState(false);
  const [failedPaths, setFailedPaths] = useState<ReadonlySet<string>>(EMPTY_SET);
  const attemptedRef = useRef<Map<string, string>>(new Map());
  const runIdRef = useRef(0);
  const scopeRef = useRef(0);
  const drainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    scopeRef.current += 1;
    attemptedRef.current = new Map();
    setFailedPaths(EMPTY_SET);
    return () => { scopeRef.current += 1; };
  }, [folder]);

  useEffect(() => {
    if (folder === null) return;
    const missing = videos.filter(
      (video) => video.artifacts.thumbnailPath === null
        && attemptedRef.current.get(video.path) !== attemptPhase(video),
    );
    if (missing.length === 0) {
      setIsGenerating(false);
      return;
    }

    const runId = (runIdRef.current += 1);
    let cancelled = false;
    setIsGenerating(true);

    const scope = scopeRef.current;
    drainRef.current = drainRef.current.then(async () => {
      const failures: string[] = [];
      const recoveries: string[] = [];
      const completed = new Map<string, string>();
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const flush = (): void => {
        if (flushTimer !== null) clearTimeout(flushTimer);
        flushTimer = null;
        if (completed.size === 0) return;
        const thumbnails = new Map(completed);
        completed.clear();
        for (const cached of [true, false]) {
          queryClient.setQueryData<ScanOutput>(actions.scan({ folder, cached }).queryKey, (current) => current === undefined
            ? undefined : { ...current, videos: withThumbnails(current.videos, thumbnails) });
        }
        const folders = new Set([...thumbnails.keys()].map(parentFolder));
        for (const treeFolder of folders) {
          queryClient.setQueryData<TreeFolderOutput>(actions.catalogTreeFolder({ folder: treeFolder }).queryKey,
            (current) => current === undefined ? undefined : { videos: withThumbnails(current.videos, thumbnails) });
        }
      };
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (!cancelled && runId === runIdRef.current) {
          const index = cursor;
          cursor += 1;
          const video = missing[index];
          if (video === undefined) return;
          if (attemptedRef.current.get(video.path) === attemptPhase(video)) continue;
          attemptedRef.current.set(video.path, attemptPhase(video));
          try {
            const result = await runThumbnail({
              videoPath: video.path,
              force: false,
              priority: priority === 'viewport-first' && index < FOREGROUND_THUMBNAIL_COUNT ? 'foreground' : 'background',
            });
            if (result.generated || result.skipped) {
              recoveries.push(video.path);
              completed.set(video.path, result.thumbnailPath);
              if (completed.size >= THUMBNAIL_BATCH_SIZE) flush();
              else flushTimer ??= setTimeout(flush, 50);
            } else failures.push(video.path);
          } catch {
            failures.push(video.path);
          }
        }
      };
      await Promise.all(Array.from({ length: THUMBNAIL_CONCURRENCY }, worker));
      flush();
      if (scope === scopeRef.current && (failures.length > 0 || recoveries.length > 0)) {
        setFailedPaths((current) => {
          const next = new Set(current);
          for (const path of recoveries) next.delete(path);
          for (const path of failures) next.add(path);
          return next;
        });
      }
      if (!cancelled && runId === runIdRef.current) setIsGenerating(false);
    }).catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [folder, videos, priority, runThumbnail, queryClient]);

  return { isGenerating, failedPaths };
};
