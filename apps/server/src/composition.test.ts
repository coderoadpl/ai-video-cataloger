import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { appError } from '@core/domain/index.js';

import { createDeps, googleOAuthAvailable, resolveGoogleOAuthClientId, resolveGoogleOAuthClientSecret } from './composition.js';

describe('composition Google OAuth client id resolution', () => {
  it.each([
    [{}, {}, ''],
    [{}, { AVC_GOOGLE_OAUTH_CLIENT_ID: 'env-client' }, 'env-client'],
    [{ googleOAuthClientId: 'config-client' }, { AVC_GOOGLE_OAUTH_CLIENT_ID: 'env-client' }, 'config-client'],
    [{ googleOAuthClientId: '' }, { AVC_GOOGLE_OAUTH_CLIENT_ID: 'env-client' }, ''],
  ] as const)('resolves the composed OAuth client id', (config, env, expected) => {
    expect(resolveGoogleOAuthClientId(config, env)).toBe(expected);
  });
});

describe('composition Google OAuth client secret resolution', () => {
  it.each([
    [{}, {}, ''],
    [{}, { AVC_GOOGLE_OAUTH_CLIENT_SECRET: 'env-secret' }, 'env-secret'],
    [{ googleOAuthClientSecret: 'config-secret' }, { AVC_GOOGLE_OAUTH_CLIENT_SECRET: 'env-secret' }, 'config-secret'],
    [{ googleOAuthClientSecret: '' }, { AVC_GOOGLE_OAUTH_CLIENT_SECRET: 'env-secret' }, ''],
  ] as const)('resolves the composed OAuth client secret', (config, env, expected) => {
    expect(resolveGoogleOAuthClientSecret(config, env)).toBe(expected);
  });
});

describe('composition Google OAuth availability', () => {
  it.each([
    ['id', 'secret', true],
    ['id', '', false],
    ['', 'secret', false],
    [' ', 'secret', false],
    ['id', ' ', false],
  ] as const)('requires a non-empty client id and client secret', (clientId, clientSecret, expected) => {
    expect(googleOAuthAvailable(clientId, clientSecret)).toBe(expected);
  });
});

describe('composition jobs', () => {
  it('lets a caller refuse to wait for a busy resource', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'avc-composition-'));
    try {
      const { jobs } = createDeps({ homeDirectory: home, workingDirectory: home });
      const held = await jobs.acquireResource('pet-artifacts');
      if (!held.ok) throw new Error(held.error.message);

      const refused = await jobs.acquireResource('pet-artifacts', AbortSignal.timeout(1000), () =>
        Promise.resolve({ ok: false, error: appError('conflict', 'busy') }));

      expect(refused).toMatchObject({ ok: false, error: { code: 'conflict' } });
      held.value();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
