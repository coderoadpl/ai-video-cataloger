import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadUpdatePreferences, saveUpdatePreferences, updatePreferencesPath } from './update-preferences.js';

let root = '';
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'avc-update-preferences-')); });
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

describe('update preferences', () => {
  it('defaults to opt-out without writing a file', async () => {
    expect(loadUpdatePreferences(updatePreferencesPath(root))).toEqual({ checkOnLaunch: false });
    expect(await readdir(root)).toEqual([]);
  });

  it.each(['{invalid', '{}', '{"checkOnLaunch":"true"}'])('fails closed for corrupt preference data', async (body) => {
    const preferences = updatePreferencesPath(root);
    await writeFile(preferences, body);
    expect(loadUpdatePreferences(preferences)).toEqual({ checkOnLaunch: false });
  });

  it('persists both consent and revocation', () => {
    const preferences = updatePreferencesPath(path.join(root, 'user-data'));
    for (const checkOnLaunch of [true, false]) {
      expect(saveUpdatePreferences(preferences, { checkOnLaunch })).toEqual({ kind: 'saved' });
      expect(loadUpdatePreferences(preferences)).toEqual({ checkOnLaunch });
    }
  });

  it('returns a failure without leaving a partial preference file when the destination is blocked', async () => {
    const preferences = updatePreferencesPath(root);
    await mkdir(preferences);
    expect(saveUpdatePreferences(preferences, { checkOnLaunch: true })).toEqual({ kind: 'failed' });
    expect(await readdir(root)).toEqual(['update-preferences.json']);
  });
});
