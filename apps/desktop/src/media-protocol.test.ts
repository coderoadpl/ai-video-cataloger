import { afterEach, describe, expect, it, vi } from 'vitest';

const protocolMock = vi.hoisted((): { handler: (request: Request) => Promise<Response> } => ({
  handler: () => Promise.resolve(new Response(null, { status: 500 })),
}));
vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: (_scheme: string, handler: (request: Request) => Promise<Response>) => { protocolMock.handler = handler; },
  },
}));

import { registerMediaProtocolHandler } from './media-protocol.js';
import type { MediaRoot } from './media-scope.js';

const requestMedia = () => protocolMock.handler(new Request('media://local/%2Fmedia%2Fmissing.jpg'));

afterEach(() => vi.useRealTimers());

describe('media root caching', () => {
  it('coalesces concurrent root lookups and expires them after two seconds', async () => {
    vi.useFakeTimers();
    const getCatalogMediaRoots = vi.fn(async (): Promise<readonly MediaRoot[]> => []);
    registerMediaProtocolHandler({ getCurrentFolder: async () => null, getCatalogMediaRoots });
    await Promise.all(Array.from({ length: 200 }, requestMedia));
    expect(getCatalogMediaRoots).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_001);
    await requestMedia();
    expect(getCatalogMediaRoots).toHaveBeenCalledTimes(2);
  });

  it('invalidates roots immediately when the current folder changes', async () => {
    let folder = '/media/first';
    const getCatalogMediaRoots = vi.fn(async (): Promise<readonly MediaRoot[]> => []);
    registerMediaProtocolHandler({ getCurrentFolder: async () => folder, getCatalogMediaRoots });
    await requestMedia();
    folder = '/media/second';
    await requestMedia();
    expect(getCatalogMediaRoots.mock.calls).toEqual([['/media/first'], ['/media/second']]);
  });

  it('does not retain failed root lookups', async () => {
    let fail = true;
    const getCatalogMediaRoots = vi.fn(async (): Promise<readonly MediaRoot[]> => {
      if (fail) throw new Error('catalog unavailable');
      return [];
    });
    registerMediaProtocolHandler({ getCurrentFolder: async () => null, getCatalogMediaRoots });
    await expect(requestMedia()).rejects.toThrow('catalog unavailable');
    fail = false;
    expect((await requestMedia()).status).toBe(403);
    expect(getCatalogMediaRoots).toHaveBeenCalledTimes(2);
  });
});
