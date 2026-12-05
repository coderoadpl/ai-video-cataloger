import { describe, expect, it } from 'vitest';

import { resolveMacSigning } from './mac-signing.mjs';

const appleId = {
  APPLE_ID: 'notary-account',
  APPLE_APP_SPECIFIC_PASSWORD: 'notary-password',
  APPLE_TEAM_ID: 'notary-team',
};
const appleApi = {
  APPLE_API_KEY: 'notary-key-file',
  APPLE_API_KEY_ID: 'notary-key-id',
  APPLE_API_ISSUER: 'notary-key-issuer',
};
const certificateLink = { CSC_LINK: 'certificate-file' };

describe('macOS packaging configuration', () => {
  it('keeps the existing ad-hoc configuration when no credentials are set', () => {
    expect(resolveMacSigning({})).toEqual({
      mac: { identity: '-', hardenedRuntime: true },
      warnings: [],
      ignorePartialAppleId: false,
    });
  });

  it.each([appleId, appleApi, { APPLE_KEYCHAIN_PROFILE: 'notary-profile' }])(
    'blocks notarization without signing credentials even when notarization credentials are available',
    (env) => {
      expect(resolveMacSigning(env).mac).toEqual({ identity: '-', hardenedRuntime: true, notarize: false });
    },
  );

  it('lets electron-builder resolve an imported Developer ID certificate', () => {
    expect(resolveMacSigning(certificateLink).mac).toEqual({
      hardenedRuntime: true,
      type: 'distribution',
      forceCodeSigning: true,
      notarize: false,
    });
  });

  it('uses the explicit certificate name when set, with or without a certificate link', () => {
    const named = { CSC_NAME: 'Cataloger Certificate' };
    expect(resolveMacSigning(named).mac).toMatchObject({ identity: named.CSC_NAME, notarize: false });
    expect(resolveMacSigning({ ...certificateLink, ...named }).mac.identity).toBe(named.CSC_NAME);
  });

  it.each([appleId, appleApi, { ...appleApi, ...appleId }])('enables notarization with a complete Apple credential set', (env) => {
    expect(resolveMacSigning({ ...certificateLink, ...env })).toMatchObject({
      mac: { notarize: true },
      warnings: [],
      ignorePartialAppleId: false,
    });
  });

  it('keeps notarization off with partial credentials and names missing variables without values', () => {
    expect(resolveMacSigning({
      ...certificateLink,
      APPLE_API_KEY: appleApi.APPLE_API_KEY,
      APPLE_TEAM_ID: appleId.APPLE_TEAM_ID,
    })).toMatchObject({
      mac: { notarize: false },
      warnings: ['Skipping macOS notarization: missing APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_API_KEY_ID, APPLE_API_ISSUER.'],
      ignorePartialAppleId: false,
    });
  });

  it('uses complete API credentials even when an incomplete Apple ID set would take precedence', () => {
    const env = Object.freeze({ ...certificateLink, ...appleApi, APPLE_ID: appleId.APPLE_ID });
    expect(resolveMacSigning(env)).toMatchObject({
      mac: { notarize: true },
      warnings: [],
      ignorePartialAppleId: true,
    });
    expect(env.APPLE_ID).toBe(appleId.APPLE_ID);
  });
});
