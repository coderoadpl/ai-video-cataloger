import { type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { CollectionOutput } from '@core/client/index.js';

import { actions } from '../../api.js';
import { createTestQueryClient } from '../../test/render.js';
import { server } from '../../test/server.js';
import { scaledTimeout } from '../../../../../test/helpers/gate-timeout.js';
import { useProcessing } from './use-processing.js';

type Videos = Parameters<typeof useProcessing>[0]['videos'];

const videos: Videos = [
  { path: '/v/bad.mp4', filename: 'bad.mp4', status: 'pending' },
  { path: '/v/good1.mp4', filename: 'good1.mp4', status: 'pending' },
  { path: '/v/good2.mp4', filename: 'good2.mp4', status: 'not_tracked' },
];

const processBodySchema = z.object({ videoPath: z.string() });

const jobSnapshot = (jobId: string) => {
  const failed = jobId.includes('bad');
  return {
    jobId,
    kind: 'process',
    status: failed ? 'failed' : 'completed',
    progress: null,
    progressEvents: [],
    error: failed ? { code: 'processing_error', message: 'ffmpeg exploded' } : null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
};

describe('useProcessing batch', () => {
  it('refuses a run when the immediate readiness refresh is unready', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const checked = vi.fn().mockResolvedValue(false);
    const processed = vi.fn();
    server.use(http.post('/api/process', processed));
    const { result } = renderHook(() => useProcessing({
      videos,
      addLine: vi.fn(),
      intervalMs: 0,
      checkReadiness: checked,
    }), { wrapper });
    const video = videos[0];
    if (video === undefined) throw new Error('Expected video fixture');

    act(() => {
      result.current.analyze(video);
    });
    await waitFor(() => expect(checked).toHaveBeenCalledOnce());
    await waitFor(() => expect(result.current.isBusy).toBe(false));
    expect(processed).not.toHaveBeenCalled();
  });

  it('counts errored rows apart from the pending rows a batch will attempt', () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const mixed: Videos = [
      { path: '/v/a.mp4', filename: 'a.mp4', status: 'pending' },
      { path: '/v/b.mp4', filename: 'b.mp4', status: 'not_tracked' },
      { path: '/v/c.mp4', filename: 'c.mp4', status: 'error' },
    ];
    const { result } = renderHook(() => useProcessing({ videos: mixed, addLine: vi.fn(), intervalMs: 0 }), { wrapper });

    expect(result.current.pendingCount).toBe(2);
    expect(result.current.erroredCount).toBe(1);
  });

  it('continues past a failure and reports every result', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const processed: string[] = [];
    server.use(
      http.post('/api/process', async ({ request }) => {
        const { videoPath } = processBodySchema.parse(await request.json());
        processed.push(videoPath);
        return HttpResponse.json({ ok: true, data: { jobId: `job:${videoPath}` } });
      }),
      http.get('/api/jobs/status', ({ request }) => {
        const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
        return HttpResponse.json({ ok: true, data: jobSnapshot(jobId) });
      }),
    );

    const { result } = renderHook(() => useProcessing({ videos, addLine: vi.fn(), intervalMs: 0 }), {
      wrapper,
    });

    act(() => {
      result.current.batchAnalyze();
    });

    await waitFor(() => expect(result.current.batchSummary.open).toBe(true));

    expect(processed).toEqual(['/v/bad.mp4', '/v/good1.mp4', '/v/good2.mp4']);

    const summary = result.current.batchSummary.results;
    expect(summary.map((r) => r.filename)).toEqual(['bad.mp4', 'good1.mp4', 'good2.mp4']);
    expect(summary.map((r) => r.outcome)).toEqual(['failed', 'analyzed', 'analyzed']);
    expect(summary.at(0)?.error).toBe('ffmpeg exploded');
    expect(result.current.batchProgress).toBeNull();
  });

  it('reports duplicate skips without sending those files for analysis', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const processed: string[] = [];
    server.use(
      http.post('/api/process', async ({ request }) => {
        const { videoPath } = processBodySchema.parse(await request.json());
        processed.push(videoPath);
        return HttpResponse.json({ ok: true, data: { jobId: `job:${videoPath}` } });
      }),
      http.get('/api/jobs/status', ({ request }) => {
        const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
        return HttpResponse.json({ ok: true, data: jobSnapshot(jobId) });
      }),
    );
    const batchVideos: Videos = [
      { path: '/v/original.mp4', filename: 'original.mp4', status: 'pending', duplicate: null },
      {
        path: '/v/duplicate.mp4',
        filename: 'duplicate.mp4',
        status: 'pending',
        duplicate: { canonicalPath: '/catalog/original.mp4' },
      },
    ];
    const { result } = renderHook(() => useProcessing({ videos: batchVideos, addLine: vi.fn(), intervalMs: 0 }), {
      wrapper,
    });

    act(() => {
      result.current.batchAnalyze();
    });
    await waitFor(() => expect(result.current.batchSummary.open).toBe(true));

    expect(processed).toEqual(['/v/original.mp4']);
    expect(result.current.batchSummary.results).toEqual([
      { filename: 'original.mp4', outcome: 'analyzed' },
      { filename: 'duplicate.mp4', outcome: 'duplicate-skipped' },
    ]);
  });

  it('keeps the busy guard until a cancelled job actually settles', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const processed: string[] = [];
    let terminal = false;
    server.use(
      http.post('/api/process', async ({ request }) => {
        const { videoPath } = processBodySchema.parse(await request.json());
        processed.push(videoPath);
        return HttpResponse.json({ ok: true, data: { jobId: `job:${videoPath}` } });
      }),
      http.post('/api/jobs/cancel', () => HttpResponse.json({
        ok: true,
        data: { jobId: 'job:/v/good1.mp4', cancelled: true },
      })),
      http.get('/api/jobs/status', ({ request }) => {
        const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
        return HttpResponse.json({
          ok: true,
          data: {
            ...jobSnapshot(jobId),
            status: terminal ? 'cancelled' : 'running',
            error: null,
          },
        });
      }),
    );
    const { result } = renderHook(() => useProcessing({ videos, addLine: vi.fn(), intervalMs: 1 }), { wrapper });
    const first = videos[1];
    const second = videos[2];
    if (first === undefined || second === undefined) throw new Error('Expected processing fixtures');

    act(() => {
      result.current.analyze(first);
    });
    await waitFor(() => expect(processed).toEqual(['/v/good1.mp4']));
    act(() => {
      result.current.requestCancel();
      result.current.confirmCancel();
      result.current.analyze(second);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(processed).toEqual(['/v/good1.mp4']);
    expect(result.current.isBusy).toBe(true);

    terminal = true;
    await waitFor(() => expect(result.current.isBusy).toBe(false));
    act(() => {
      result.current.analyze(second);
    });
    await waitFor(() => expect(processed).toEqual(['/v/good1.mp4', '/v/good2.mp4']));
  }, scaledTimeout(30_000));

  it('surfaces a notice instead of silently dropping an analyze click during a busy run', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const processed: string[] = [];
    server.use(
      http.post('/api/process', async ({ request }) => {
        const { videoPath } = processBodySchema.parse(await request.json());
        processed.push(videoPath);
        return HttpResponse.json({ ok: true, data: { jobId: `job:${videoPath}` } });
      }),
      http.get('/api/jobs/status', ({ request }) => {
        const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
        return HttpResponse.json({
          ok: true,
          data: { ...jobSnapshot(jobId), status: 'running', error: null },
        });
      }),
    );
    const addLine = vi.fn();
    const { result } = renderHook(() => useProcessing({ videos, addLine, intervalMs: 1 }), { wrapper });
    const first = videos[1];
    const second = videos[2];
    if (first === undefined || second === undefined) throw new Error('Expected processing fixtures');

    act(() => {
      result.current.analyze(first);
    });
    await waitFor(() => expect(processed).toEqual(['/v/good1.mp4']));
    addLine.mockClear();

    act(() => {
      result.current.analyze(second);
    });

    expect(processed).toEqual(['/v/good1.mp4']);
    expect(addLine).toHaveBeenCalledWith(expect.stringContaining('already running'), 'info');
  });

  it('reports the renamed path and invalidates cached Library pages after a single analysis', async () => {
    const queryClient = createTestQueryClient();
    const browse = actions.libraryCollection({});
    const search = actions.libraryCollection({ query: 'renamed' });
    const infinite = actions.libraryCollectionInfinite({ sort: 'captured_desc' }, 'test:0');
    const emptyPage: CollectionOutput = {
      query: null, media: 'all', limit: 200, count: 0,
      items: [], total: 0, videoTotal: 0, photoTotal: 0, mediaTotals: { all: 0, video: 0, photo: 0 }, nextCursor: null,
    };
    for (const { queryKey } of [browse, search]) {
      queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
      queryClient.setQueryData(queryKey, emptyPage);
    }
    queryClient.setQueryDefaults(infinite.queryKey, { gcTime: Infinity });
    queryClient.setQueryData(infinite.queryKey, { pages: [emptyPage], pageParams: [infinite.initialPageParam] });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const onVideoRenamed = vi.fn();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    server.use(
      http.post('/api/process', () => HttpResponse.json({ ok: true, data: { jobId: 'job:rename' } })),
      http.get('/api/jobs/status', () => HttpResponse.json({
        ok: true,
        data: {
          ...jobSnapshot('job:rename'),
          result: {
            video: '2026-01-01_renamed.mp4',
            path: '/v/2026-01-01_renamed.mp4',
            status: 'completed',
            configId: 'cfg_0123456789ab',
            selectedConfigId: 'cfg_0123456789ab',
          },
        },
      })),
    );
    const { result } = renderHook(() => useProcessing({
      videos,
      addLine: vi.fn(),
      intervalMs: 0,
      onVideoRenamed,
    }), { wrapper });
    const video = videos[1];
    if (video === undefined) throw new Error('Expected video fixture');

    act(() => {
      result.current.analyze(video, { force: true });
    });

    await waitFor(() => expect(result.current.isBusy).toBe(false));
    await waitFor(() => expect(onVideoRenamed).toHaveBeenCalledWith('/v/good1.mp4', '/v/2026-01-01_renamed.mp4'));
    expect(invalidate).toHaveBeenCalled();
    expect(onVideoRenamed.mock.invocationCallOrder[0]).toBeLessThan(invalidate.mock.invocationCallOrder[0] ?? 0);
    expect(queryClient.getQueryState(browse.queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(search.queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(infinite.queryKey)?.isInvalidated).toBe(true);
  });

  it('does not report a rename when the completed path is unchanged', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const onVideoRenamed = vi.fn();
    server.use(
      http.post('/api/process', () => HttpResponse.json({ ok: true, data: { jobId: 'job:same' } })),
      http.get('/api/jobs/status', () => HttpResponse.json({
        ok: true,
        data: {
          ...jobSnapshot('job:same'),
          result: {
            video: 'good1.mp4',
            path: '/v/good1.mp4',
            status: 'completed',
            configId: 'cfg_0123456789ab',
            selectedConfigId: 'cfg_0123456789ab',
          },
        },
      })),
    );
    const { result } = renderHook(() => useProcessing({
      videos,
      addLine: vi.fn(),
      intervalMs: 0,
      onVideoRenamed,
    }), { wrapper });
    const video = videos[1];
    if (video === undefined) throw new Error('Expected video fixture');

    act(() => {
      result.current.analyze(video);
    });

    await waitFor(() => expect(result.current.isBusy).toBe(false));
    expect(onVideoRenamed).not.toHaveBeenCalled();
  });

  it('releases the busy guard after a job poll rejects', async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const processed: string[] = [];
    let polls = 0;
    server.use(
      http.post('/api/process', async ({ request }) => {
        const { videoPath } = processBodySchema.parse(await request.json());
        processed.push(videoPath);
        return HttpResponse.json({ ok: true, data: { jobId: `job:${videoPath}` } });
      }),
      http.get('/api/jobs/status', ({ request }) => {
        polls += 1;
        if (polls === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'poll unavailable' } });
        const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
        return HttpResponse.json({ ok: true, data: jobSnapshot(jobId) });
      }),
    );
    const { result } = renderHook(() => useProcessing({ videos, addLine: vi.fn(), intervalMs: 0 }), { wrapper });
    const first = videos[1];
    const second = videos[2];
    if (first === undefined || second === undefined) throw new Error('Expected processing fixtures');

    act(() => {
      result.current.analyze(first);
    });
    await waitFor(() => expect(result.current.isBusy).toBe(false));
    act(() => {
      result.current.analyze(second);
    });

    await waitFor(() => expect(processed).toEqual(['/v/good1.mp4', '/v/good2.mp4']));
    await waitFor(() => expect(result.current.isBusy).toBe(false));
  });
});

describe('useProcessing teardown', () => {
  const wrapperFor = (queryClient: ReturnType<typeof createTestQueryClient>) =>
    ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

  it('writes nothing to the terminal log once the hook has unmounted', async () => {
    const queryClient = createTestQueryClient();
    let polls = 0;
    let secondPollAnswered = false;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    server.use(
      http.post('/api/process', () => HttpResponse.json({ ok: true, data: { jobId: 'job:teardown' } })),
      http.get('/api/jobs/status', async () => {
        polls += 1;
        if (polls === 1) {
          return HttpResponse.json({
            ok: true,
            data: { ...jobSnapshot('job:teardown'), status: 'running', error: null },
          });
        }
        await gate;
        secondPollAnswered = true;
        return HttpResponse.json({
          ok: true,
          data: { ...jobSnapshot('job:teardown'), status: 'completed', error: null },
        });
      }),
    );
    const addLine = vi.fn();
    const { result, unmount } = renderHook(
      () => useProcessing({ videos, addLine, intervalMs: 1 }),
      { wrapper: wrapperFor(queryClient) },
    );
    const video = videos[1];
    if (video === undefined) throw new Error('Expected video fixture');

    act(() => {
      result.current.analyze(video);
    });
    await waitFor(() => expect(polls).toBe(2));

    unmount();
    addLine.mockClear();
    openGate();

    await waitFor(() => expect(secondPollAnswered).toBe(true));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(addLine).not.toHaveBeenCalled();
  });

  it('cancels the pending poll timer on unmount instead of firing another request', async () => {
    const queryClient = createTestQueryClient();
    let polls = 0;
    server.use(
      http.post('/api/process', () => HttpResponse.json({ ok: true, data: { jobId: 'job:timer' } })),
      http.get('/api/jobs/status', () => {
        polls += 1;
        return HttpResponse.json({
          ok: true,
          data: { ...jobSnapshot('job:timer'), status: 'running', error: null },
        });
      }),
    );
    const { result, unmount } = renderHook(
      () => useProcessing({ videos, addLine: vi.fn(), intervalMs: 200 }),
      { wrapper: wrapperFor(queryClient) },
    );
    const video = videos[1];
    if (video === undefined) throw new Error('Expected video fixture');

    act(() => {
      result.current.analyze(video);
    });
    await waitFor(() => expect(polls).toBe(1));

    unmount();
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });

    expect(polls).toBe(1);
  });
});
