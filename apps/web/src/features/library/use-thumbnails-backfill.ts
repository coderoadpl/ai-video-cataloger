import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { invalidateCollectionQueries, isTerminalJobStatus } from '@core/client/index.js';

import { actions } from '../../api.js';
import { pollJobUntilTerminal, sleep } from '../../lib/poll-job.js';

export interface UseThumbnailsBackfillTriggerInput {
  active: boolean;
  folders: readonly string[];
}

const jobGeneratedAnyThumbnail = (result: unknown): boolean => {
  if (result === undefined || result === null || typeof result !== 'object') return true;
  const generated = 'generated' in result && typeof result.generated === 'number' ? result.generated : 0;
  const gridGenerated = 'gridGenerated' in result && typeof result.gridGenerated === 'number' ? result.gridGenerated : 0;
  if (!('generated' in result) && !('gridGenerated' in result)) return true;
  return generated > 0 || gridGenerated > 0;
};

export const useThumbnailsBackfillTrigger = ({ active, folders }: UseThumbnailsBackfillTriggerInput): void => {
  const queryClient = useQueryClient();
  const backfill = useMutation(actions.thumbnailsBackfill);
  const runBackfill = backfill.mutateAsync;
  const triggered = useRef<Set<string>>(new Set());
  const queue = useRef<string[]>([]);
  const running = useRef(false);
  const activeRef = useRef(active);
  const currentJob = useRef<{ controller: AbortController; jobId: string | null } | null>(null);

  activeRef.current = active;

  useEffect(() => () => {
    queue.current.length = 0;
    const job = currentJob.current;
    if (job !== null) {
      job.controller.abort();
      if (job.jobId !== null) void queryClient.cancelQueries(actions.job({ jobId: job.jobId }));
      currentJob.current = null;
    }
    running.current = false;
  }, [queryClient]);

  useEffect(() => {
    if (!active) return;
    for (const folder of folders) {
      if (triggered.current.has(folder)) continue;
      triggered.current.add(folder);
      queue.current.push(folder);
    }
    if (running.current || queue.current.length === 0) return;
    running.current = true;

    void (async () => {
      try {
        while (activeRef.current && queue.current.length > 0) {
          const folder = queue.current.shift();
          if (folder === undefined) break;
          const job: { controller: AbortController; jobId: string | null } = {
            controller: new AbortController(),
            jobId: null,
          };
          currentJob.current = job;
          let shouldInvalidate = true;
          let pollError = false;
          try {
            const accepted = await runBackfill({ root: folder, force: false });
            job.jobId = accepted.jobId;
            const snapshot = await pollJobUntilTerminal(accepted.jobId, {
              delay: sleep,
              fetchJob: (jobId) => queryClient.fetchQuery(actions.job({ jobId })),
              isTerminal: (entry) => isTerminalJobStatus(entry.status),
              signal: job.controller.signal,
            });
            shouldInvalidate = jobGeneratedAnyThumbnail(snapshot.result);
          } catch {
            pollError = job.jobId !== null;
            shouldInvalidate = pollError;
          } finally {
            if (currentJob.current === job) currentJob.current = null;
            if (!job.controller.signal.aborted && shouldInvalidate) {
              await Promise.allSettled([invalidateCollectionQueries(queryClient)]);
            }
          }
          if (job.controller.signal.aborted || pollError) break;
        }
      } finally {
        running.current = false;
      }
    })();
  }, [active, folders, queryClient, runBackfill]);
};
