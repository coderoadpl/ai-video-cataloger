import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { z } from 'zod';

import type { scanVideoSchema } from '@core/contract/index.js';

import { useCatalogVideoRegistry } from './use-catalog-video-registry.js';

type ScanVideo = z.output<typeof scanVideoSchema>;

const makeVideo = (path: string, contentHash: string | null): ScanVideo => ({
  path,
  filename: path.split('/').pop() ?? '',
  size: 1024,
  sizeFormatted: '1.0 KB',
  duration: 60,
  durationFormatted: '1:00',
  status: 'pending',
  errorMessage: null,
  contentHash,
  artifacts: {
    framePaths: null,
    transcriptContent: null,
    transcriptPath: null,
    summary: null,
    summaryPath: null,
    thumbnailPath: null,
    thumbnailMtime: null,
    newFilename: null,
  },
});

describe('useCatalogVideoRegistry', () => {
  it('updates the reverse index when a registered path changes content or loses its hash', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());
    act(() => result.current.register([makeVideo('/videos/a.mp4', 'old')]));
    act(() => result.current.register([makeVideo('/videos/a.mp4', 'new')]));
    act(() => result.current.register([makeVideo('/videos/b.mp4', 'old')]));
    expect(result.current.lookup('/videos/a.mp4')?.contentHash).toBe('new');
    act(() => result.current.register([makeVideo('/videos/a.mp4', null)]));
    act(() => result.current.register([makeVideo('/videos/c.mp4', 'new')]));
    expect(result.current.lookup('/videos/a.mp4')?.contentHash).toBeNull();
    expect(result.current.videosByKey.size).toBe(3);
  });

  it('does not mutate a previously returned registry snapshot', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());
    const video = makeVideo('/videos/a.mp4', 'hash');
    act(() => result.current.register([video]));
    const previous = result.current.videosByKey;
    act(() => result.current.register([makeVideo('/videos/b.mp4', 'hash')]));
    expect(previous.get('/videos/a.mp4')).toBe(video);
    expect(result.current.videosByKey.has('/videos/a.mp4')).toBe(false);
  });

  it('drops a stale entry whose path disappeared once the same contentHash is registered at a new path', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());

    act(() => result.current.register([makeVideo('/videos/old.mp4', 'hash-1')]));
    expect(result.current.lookup('/videos/old.mp4')).not.toBeNull();

    act(() => result.current.register([makeVideo('/videos/renamed.mp4', 'hash-1')]));

    expect(result.current.lookup('/videos/old.mp4')).toBeNull();
    expect(result.current.lookup('/videos/renamed.mp4')).not.toBeNull();
  });

  it('keeps unrelated entries whose contentHash does not match the freshly registered video', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());

    act(() => result.current.register([makeVideo('/videos/a.mp4', 'hash-a')]));
    act(() => result.current.register([makeVideo('/videos/b.mp4', 'hash-b')]));

    expect(result.current.lookup('/videos/a.mp4')).not.toBeNull();
    expect(result.current.lookup('/videos/b.mp4')).not.toBeNull();
  });

  it('keeps both entries for a real duplicate pair registered together (same contentHash, both still on disk)', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());

    act(() => result.current.register([
      makeVideo('/videos/meduzy.mp4', 'hash-1'),
      makeVideo('/videos/meduzy-kopia.mp4', 'hash-1'),
    ]));

    expect(result.current.lookup('/videos/meduzy.mp4')).not.toBeNull();
    expect(result.current.lookup('/videos/meduzy-kopia.mp4')).not.toBeNull();
  });

  it('still drops a stale rename even when the duplicate pair is re-registered afterwards', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());

    act(() => result.current.register([makeVideo('/videos/old.mp4', 'hash-1')]));
    act(() => result.current.register([makeVideo('/videos/renamed.mp4', 'hash-1')]));

    expect(result.current.lookup('/videos/old.mp4')).toBeNull();
    expect(result.current.lookup('/videos/renamed.mp4')).not.toBeNull();
  });

  it('never drops entries when the registered video has no contentHash', () => {
    const { result } = renderHook(() => useCatalogVideoRegistry());

    act(() => result.current.register([makeVideo('/videos/a.mp4', null)]));
    act(() => result.current.register([makeVideo('/videos/b.mp4', null)]));

    expect(result.current.lookup('/videos/a.mp4')).not.toBeNull();
    expect(result.current.lookup('/videos/b.mp4')).not.toBeNull();
  });
});
