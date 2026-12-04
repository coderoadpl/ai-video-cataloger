import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createUpdateActions } from './update-actions.js';
import { browserUpdateInstaller, type UpdateFetch } from './update-check.js';
import { loadUpdatePreferences, saveUpdatePreferences, updatePreferencesPath } from './update-preferences.js';

const releaseNotesUrl = 'https://github.com/coderoadpl/ai-video-cataloger/releases/tag/v2.0.0';
const downloadUrl = 'https://github.com/coderoadpl/ai-video-cataloger/releases/download/v2.0.0/AI-Video-Cataloger-arm64.dmg';
const release = (tag_name = 'v2.0.0') => Response.json({
  tag_name,
  html_url: releaseNotesUrl,
  draft: false,
  prerelease: false,
  assets: [{ name: 'AI-Video-Cataloger-arm64.dmg', browser_download_url: downloadUrl }],
});

let root = '';
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'avc-update-actions-'));
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { force: true, recursive: true });
});

const setup = (checkOnLaunch = false) => {
  const preferencesPath = updatePreferencesPath(root);
  if (checkOnLaunch) saveUpdatePreferences(preferencesPath, { checkOnLaunch });
  const showDialog = vi.fn().mockResolvedValue(2);
  const fetch = vi.fn<UpdateFetch>();
  const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
  const canCheckOnLaunch = vi.fn().mockReturnValue(true);
  const actions = createUpdateActions({
    preferencesPath,
    currentVersion: '1.0.0',
    showDialog,
    fetch,
    installer: browserUpdateInstaller(openExternal),
    openExternal,
    canCheckOnLaunch,
  });
  return { actions, showDialog, fetch, openExternal, preferencesPath, canCheckOnLaunch };
};

describe('desktop update actions', () => {
  it('sends nothing on launch without persisted opt-in, or when enabling it for the next launch', async () => {
    const { actions, fetch, preferencesPath } = setup();
    actions.scheduleLaunchCheck();
    expect(actions.setCheckOnLaunch(true)).toBe(true);
    expect(loadUpdatePreferences(preferencesPath)).toEqual({ checkOnLaunch: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('delays an opted-in check and suppresses it if the user opts out before it starts', async () => {
    const { actions, fetch, preferencesPath } = setup(true);
    actions.scheduleLaunchCheck();
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetch).not.toHaveBeenCalled();
    expect(actions.setCheckOnLaunch(false)).toBe(false);
    expect(loadUpdatePreferences(preferencesPath)).toEqual({ checkOnLaunch: false });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not send an opted-in request after the launch window closes', async () => {
    const { actions, fetch, canCheckOnLaunch } = setup(true);
    actions.scheduleLaunchCheck();
    canCheckOnLaunch.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not enable checks when consent could not be saved', async () => {
    const { actions, fetch, preferencesPath, showDialog } = setup();
    await mkdir(preferencesPath);
    expect(actions.setCheckOnLaunch(true)).toBe(false);
    expect(showDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Could not save the update preference.' }));
    actions.scheduleLaunchCheck();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the in-flight launch check for a manual action and shows its outcome', async () => {
    const { actions, fetch, showDialog } = setup(true);
    fetch.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(release('v1.0.0')), 100)));
    actions.scheduleLaunchCheck();
    await vi.advanceTimersByTimeAsync(3000);
    actions.checkManually();
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(showDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "You're up to date (1.0.0)." }));
  });

  it.each(['offline', 'up-to-date'])('keeps %s results silent on launch', async (scenario) => {
    const { actions, fetch, showDialog } = setup(true);
    if (scenario === 'offline') fetch.mockRejectedValue(new Error('offline'));
    else fetch.mockResolvedValue(release('v1.0.0'));
    actions.scheduleLaunchCheck();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(showDialog).not.toHaveBeenCalled();
  });

  it('shows an update on launch without downloading it when the user chooses Later', async () => {
    const { actions, fetch, showDialog, openExternal } = setup(true);
    fetch.mockResolvedValue(release());
    actions.scheduleLaunchCheck();
    await vi.advanceTimersByTimeAsync(3000);
    expect(showDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: 'AI Video Cataloger 2.0.0 is available — you have 1.0.0.',
      buttons: ['Download DMG', 'Release Notes', 'Later'],
      cancelId: 2,
    }));
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each([
    [0, downloadUrl],
    [1, releaseNotesUrl],
  ])('opens the selected update link on a manual check', async (response, url) => {
    const { actions, fetch, showDialog, openExternal } = setup();
    fetch.mockResolvedValue(release());
    showDialog.mockResolvedValue(response);
    actions.checkManually();
    await vi.advanceTimersByTimeAsync(0);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  });

  it.each([
    ['offline', 'The update check could not reach GitHub. AI Video Cataloger keeps working offline.'],
    ['http', 'Could not check for updates on GitHub. AI Video Cataloger keeps working offline.'],
    ['up-to-date', "You're up to date (1.0.0)."],
  ])('shows a dialog after a manual %s result', async (scenario, message) => {
    const { actions, fetch, showDialog } = setup();
    if (scenario === 'offline') fetch.mockRejectedValue(new Error('offline'));
    else if (scenario === 'http') fetch.mockResolvedValue(new Response(null, { status: 503 }));
    else fetch.mockResolvedValue(release('v1.0.0'));
    actions.checkManually();
    await vi.advanceTimersByTimeAsync(0);
    expect(showDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message }));
  });
});
