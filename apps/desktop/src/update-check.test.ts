import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserUpdateInstaller, checkForUpdates, compareVersions, type AvailableUpdate, type UpdateFetch } from './update-check.js';

const currentVersion = '1.2.3';
const releaseNotesUrl = 'https://github.com/coderoadpl/ai-video-cataloger/releases/tag/v1.3.0';
const asset = (name: string) => ({
  name,
  browser_download_url: `https://github.com/coderoadpl/ai-video-cataloger/releases/download/v1.3.0/${name}`,
});
const latestRelease = { tag_name: 'v1.3.0', html_url: releaseNotesUrl, draft: false, prerelease: false, assets: [] };
const releaseResponse = (body: unknown) => vi.fn<UpdateFetch>().mockResolvedValue(Response.json(body));

afterEach(() => vi.useRealTimers());

describe('semantic version ordering', () => {
  it.each([
    ['v1.2.3', '1.2.3', 0],
    ['V1.2.3+build.5', '1.2.3+build.9', 0],
    ['2.0.0', '1.99.99', 1],
    ['1.2.3', '1.10.0', -1],
    ['1.2.3', '1.2.10', -1],
    ['1.2.3-rc.2', '1.2.3-rc.10', -1],
    ['1.2.3-rc.1', '1.2.3-rc.1', 0],
    ['1.2.3-rc.9', '1.2.3-rc.latest', -1],
    ['1.2.3-beta', '1.2.3-rc', -1],
    ['1.2.3-rc', '1.2.3-rc.1', -1],
    ['1.2.3-rc.1', '1.2.3-rc', 1],
    ['1.2.3-alpha', '1.2.3', -1],
    ['1.2.3', '1.2.3-alpha', 1],
    ['1.2.3', '1.2', null],
    ['01.2.3', '1.2.3', null],
    ['1.2.3-rc.01', '1.2.3', null],
    ['1.2.3\n', '1.2.3', null],
  ])('compares %s with %s as %s', (left, right, order) => {
    expect(compareVersions(left, right)).toBe(order);
  });
});

describe('GitHub update check', () => {
  it('sends one anonymous release request and prefers the named arm64 DMG', async () => {
    const armDmg = asset('AI-Video-Cataloger-arm64.dmg');
    const fetch = releaseResponse({ ...latestRelease, assets: [asset('other.dmg'), armDmg] });
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toEqual({
      kind: 'available', latest: '1.3.0', current: currentVersion, releaseNotesUrl, downloadUrl: armDmg.browser_download_url,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/coderoadpl/ai-video-cataloger/releases/latest',
      {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AI-Video-Cataloger/1.2.3' },
        credentials: 'omit',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      },
    );
  });

  it('falls back to the first DMG asset, then the release page when there is no DMG', async () => {
    const otherDmg = asset('Cataloger.DMG');
    const sourceZip = asset('source.zip');
    await expect(checkForUpdates({
      fetch: releaseResponse({ ...latestRelease, assets: [sourceZip, otherDmg, asset('other.dmg')] }),
      currentVersion,
    })).resolves.toMatchObject({ kind: 'available', downloadUrl: otherDmg.browser_download_url });
    await expect(checkForUpdates({
      fetch: releaseResponse({ ...latestRelease, assets: [sourceZip] }), currentVersion,
    })).resolves.toMatchObject({ kind: 'available', downloadUrl: releaseNotesUrl });
  });

  it.each(['v1.2.3', 'v1.2.0'])('reports up to date if %s is not newer', async (tag_name) => {
    const fetch = releaseResponse({ ...latestRelease, tag_name });
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toEqual({ kind: 'up-to-date', latest: tag_name.slice(1) });
  });

  it.each([
    { ...latestRelease, draft: true },
    { ...latestRelease, prerelease: true },
    { ...latestRelease, tag_name: 'not-a-version' },
    { ...latestRelease, html_url: 'file:///update.dmg' },
    { ...latestRelease, assets: [{ name: 'other.dmg', browser_download_url: 'https://user@example.com/update.dmg' }] },
    { arbitrary: 'shape' },
  ])('rejects unusable release data', async (body) => {
    await expect(checkForUpdates({ fetch: releaseResponse(body), currentVersion }))
      .resolves.toMatchObject({ kind: 'failed', reason: 'invalid-response' });
  });

  it('rejects malformed JSON', async () => {
    const fetch = vi.fn<UpdateFetch>().mockResolvedValue(new Response('{'));
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toMatchObject({ kind: 'failed', reason: 'invalid-response' });
  });

  it('classifies a failed request and an interrupted body stream as offline', async () => {
    const fetch = vi.fn<UpdateFetch>().mockRejectedValue(new Error('offline'));
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toMatchObject({ kind: 'failed', reason: 'offline' });
    const response = new Response();
    vi.spyOn(response, 'text').mockRejectedValue(new Error('connection lost'));
    fetch.mockResolvedValue(response);
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toMatchObject({ kind: 'failed', reason: 'offline' });
  });

  it('classifies a non-2xx response without parsing its body', async () => {
    const fetch = vi.fn<UpdateFetch>().mockResolvedValue(new Response('not JSON', { status: 503 }));
    await expect(checkForUpdates({ fetch, currentVersion })).resolves.toEqual({
      kind: 'failed', reason: 'http', detail: 'GitHub returned HTTP 503.',
    });
  });

  it('aborts on timeout even when the response body stalls', async () => {
    vi.useFakeTimers();
    const response = new Response();
    vi.spyOn(response, 'text').mockImplementation(() => new Promise(() => undefined));
    const fetch = vi.fn<UpdateFetch>().mockResolvedValue(response);
    const result = checkForUpdates({ fetch, currentVersion, timeoutMs: 20 });
    await vi.advanceTimersByTimeAsync(19);
    const signal = fetch.mock.calls[0]?.[1].signal;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(result).resolves.toMatchObject({ kind: 'failed', reason: 'offline' });
  });
});

describe('browser installer', () => {
  it('opens the selected update link and reports an open failure without rejecting', async () => {
    const downloadUrl = asset('Cataloger.dmg').browser_download_url;
    const update: AvailableUpdate = { kind: 'available', latest: '1.3.0', current: currentVersion, releaseNotesUrl, downloadUrl };
    const openExternal = vi.fn<(url: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('could not open'));
    const installer = browserUpdateInstaller(openExternal);
    await expect(installer.install(update)).resolves.toEqual({ kind: 'started' });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(downloadUrl);
    await expect(installer.install(update)).resolves.toEqual({ kind: 'failed' });
  });
});
