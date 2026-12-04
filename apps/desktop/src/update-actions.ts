import type { MessageBoxOptions } from 'electron';

import { checkForUpdates, type AvailableUpdate, type UpdateFetch, type UpdateInstaller } from './update-check.js';
import { loadUpdatePreferences, saveUpdatePreferences } from './update-preferences.js';

const LAUNCH_CHECK_DELAY_MS = 3000;

interface UpdateActionsDeps {
  currentVersion: string;
  preferencesPath: string;
  fetch: UpdateFetch;
  installer: UpdateInstaller;
  openExternal(url: string): Promise<void>;
  showDialog(options: MessageBoxOptions): Promise<number>;
  canCheckOnLaunch(): boolean;
}

export interface UpdateMenuActions {
  checkManually(): void;
  getCheckOnLaunch(): boolean;
  setCheckOnLaunch(enabled: boolean): boolean;
}

const showAvailable = async (deps: UpdateActionsDeps, update: AvailableUpdate): Promise<void> => {
  const response = await deps.showDialog({
    type: 'info',
    message: `AI Video Cataloger ${update.latest} is available — you have ${update.current}.`,
    buttons: ['Download DMG', 'Release Notes', 'Later'],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 0) {
    const result = await deps.installer.install(update);
    if (result.kind === 'failed') {
      await deps.showDialog({ type: 'info', message: 'Could not open the download link.' });
    }
  }
  if (response === 1) {
    try {
      await deps.openExternal(update.releaseNotesUrl);
    } catch {
      await deps.showDialog({ type: 'info', message: 'Could not open the release notes.' });
    }
  }
};

export const createUpdateActions = (deps: UpdateActionsDeps): UpdateMenuActions & { scheduleLaunchCheck(): void } => {
  let { checkOnLaunch } = loadUpdatePreferences(deps.preferencesPath);
  let active: { manual: boolean } | null = null;

  const runCheck = async (request: { manual: boolean }): Promise<void> => {
    const result = await checkForUpdates({ fetch: deps.fetch, currentVersion: deps.currentVersion });
    if (result.kind === 'available' && (request.manual || (checkOnLaunch && deps.canCheckOnLaunch()))) {
      await showAvailable(deps, result);
    } else if (request.manual && result.kind === 'up-to-date') {
      await deps.showDialog({ type: 'info', message: `You're up to date (${deps.currentVersion}).` });
    } else if (request.manual && result.kind === 'failed') {
      const message = result.reason === 'offline'
        ? 'The update check could not reach GitHub. AI Video Cataloger keeps working offline.'
        : 'Could not check for updates on GitHub. AI Video Cataloger keeps working offline.';
      await deps.showDialog({ type: 'info', message });
    }
  };

  const start = (manual: boolean): void => {
    if (active !== null) {
      active.manual = active.manual || manual;
      return;
    }
    const request = { manual };
    active = request;
    void runCheck(request).catch(() => undefined).finally(() => { active = null; });
  };

  return {
    checkManually: () => start(true),
    getCheckOnLaunch: () => checkOnLaunch,
    setCheckOnLaunch(enabled) {
      if (saveUpdatePreferences(deps.preferencesPath, { checkOnLaunch: enabled }).kind === 'saved') {
        checkOnLaunch = enabled;
      } else {
        if (!enabled) checkOnLaunch = false;
        void deps.showDialog({ type: 'info', message: 'Could not save the update preference.' }).catch(() => undefined);
      }
      return checkOnLaunch;
    },
    scheduleLaunchCheck() {
      if (!checkOnLaunch) return;
      setTimeout(() => {
        if (checkOnLaunch && deps.canCheckOnLaunch()) start(false);
      }, LAUNCH_CHECK_DELAY_MS).unref();
    },
  };
};
