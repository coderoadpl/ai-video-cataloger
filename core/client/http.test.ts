import { describe, expect, it } from 'vitest';

import { CONFIG_DEFAULTS, CONFIG_KEYS, type AppError, type Result } from '@core/domain/index.js';

import { ApiError, createApiClient, unwrap } from './http.js';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('createApiClient health query', () => {
  it('parses a successful envelope through the route output schema', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/health');
      expect(init).toMatchObject({ method: 'GET' });
      return jsonResponse({ ok: true, data: { status: 'ok', version: '0.1.0' } });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.health()).resolves.toEqual({
      ok: true,
      value: { status: 'ok', version: '0.1.0' },
    });
  });

  it('returns the contract AppError from a non-2xx envelope', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ ok: false, error: { code: 'not_found', message: 'gone' } }, 404);
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toEqual({
      ok: false,
      error: { code: 'not_found', message: 'gone' },
    });
  });

  it('turns invalid response data into an internal failure', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ ok: true, data: { status: 'degraded', version: '0.1.0' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('turns malformed envelopes into an internal failure', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status: 'ok' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});

describe('createApiClient route calls', () => {
  it('passes folder scope through query strings and command bodies', async () => {
    const seen: Array<{ url: string; body: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : null });
      if (String(input).startsWith('/api/status')) {
        return jsonResponse({
          ok: true,
          data: {
            videos: [],
            summary: { total: 0, completed: 0, inProgress: 0, pending: 0, error: 0 },
          },
        });
      }
      if (init?.method === 'GET') {
        const defaults = Object.fromEntries(CONFIG_KEYS.map((key) => {
          const value = CONFIG_DEFAULTS[key];
          return [key, typeof value === 'object' ? JSON.stringify(value) : String(value)];
        }));
        return jsonResponse({
          ok: true,
          data: {
            config: Object.fromEntries(CONFIG_KEYS.map((key) => [key, null])),
            defaults,
            effective: { ...defaults, frames_mode: 'rate' },
            sources: { ...Object.fromEntries(CONFIG_KEYS.map((key) => [key, 'default'])), frames_mode: 'home' },
          },
        });
      }
      return jsonResponse({ ok: true, data: { cleared: 0, message: 'No video records in database' } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await client.status({ folder: '/videos/A B' });
    await expect(client.config({ folder: '/videos/A B', key: null })).resolves.toMatchObject({
      ok: true,
      value: { effective: { frames_mode: 'rate', frames_rate: '{"interval_seconds":30,"min":3,"max":24}' } },
    });
    await client.resetAll({ folder: '/videos/A B', force: true });

    expect(seen).toEqual([
      { url: '/api/status?folder=%2Fvideos%2FA+B', body: null },
      { url: '/api/config?folder=%2Fvideos%2FA+B', body: null },
      { url: '/api/reset/all', body: JSON.stringify({ force: true, folder: '/videos/A B' }) },
    ]);
  });

  it('interpolates GET route params into the request URL', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/scan?folder=%2Fvideos%2FA+B&cached=false');
      expect(init).toMatchObject({ method: 'GET' });
      return jsonResponse({
        ok: true,
        data: {
          folder: '/videos/A B',
          databasePath: null,
          videos: [],
          summary: {
            total: 0,
            tracked: 0,
            pending: 0,
            inProgress: 0,
            completed: 0,
            error: 0,
            notTracked: 0,
          },
        },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.scan({ folder: '/videos/A B' })).resolves.toMatchObject({ ok: true });
  });

  it('sends search input as GET query params', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/search?query=drone+clip&hidden=exclude&thumbnails=ensure&limit=25&offset=5');
      expect(init).toMatchObject({ method: 'GET' });
      return jsonResponse({
        ok: true,
        data: {
          query: 'drone clip',
          limit: 25,
          offset: 5,
          count: 0,
          total: 0,
          results: [],
        },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.search({ query: 'drone clip', limit: 25, offset: 5 })).resolves.toMatchObject({ ok: true });
  });

  it('zod-parses command input before sending JSON bodies', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/process');
      expect(init).toMatchObject({
        method: 'POST',
        body: JSON.stringify({
          videoPath: '/videos/clip.mp4',
          frames: 3,
          framesExplicit: false,
          skipRename: false,
          skipRenameExplicit: false,
          verbose: false,
          timeout: 120,
          timeoutExplicit: false,
          whisper: 'local',
          whisperExplicit: false,
          whisperModel: 'base',
          whisperModelExplicit: false,
          whisperLanguage: 'auto',
          whisperLanguageExplicit: false,
        }),
      });
      return jsonResponse({ ok: true, data: { jobId: 'job-1' } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.processVideo({ videoPath: '/videos/clip.mp4' })).resolves.toEqual({
      ok: true,
      value: { jobId: 'job-1' },
    });
  });

  it('returns taxonomy errors for invalid client input', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ ok: true, data: { jobId: 'unused' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.processVideo({ videoPath: '', frames: 99 })).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });
});

describe('unwrap', () => {
  it('throws ApiError carrying the AppError', () => {
    const appError: AppError = { code: 'conflict', message: 'Already exists' };
    const result: Result<string, AppError> = { ok: false, error: appError };

    expect(() => unwrap(result)).toThrow(ApiError);

    try {
      unwrap(result);
      throw new Error('Expected unwrap to throw');
    } catch (error) {
      if (error instanceof ApiError) {
        expect(error.appError).toBe(appError);
        return;
      }
      throw error;
    }
  });
});
