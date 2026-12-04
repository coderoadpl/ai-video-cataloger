import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

const updatePreferencesSchema = z.object({ checkOnLaunch: z.boolean() });
type UpdatePreferences = z.infer<typeof updatePreferencesSchema>;

const defaultPreferences = (): UpdatePreferences => ({ checkOnLaunch: false });

export const updatePreferencesPath = (userDataPath: string): string => path.join(userDataPath, 'update-preferences.json');

export const loadUpdatePreferences = (preferencesPath: string): UpdatePreferences => {
  try {
    const stored = updatePreferencesSchema.safeParse(JSON.parse(readFileSync(preferencesPath, 'utf8')));
    return stored.success ? stored.data : defaultPreferences();
  } catch {
    return defaultPreferences();
  }
};

export const saveUpdatePreferences = (
  preferencesPath: string,
  preferences: UpdatePreferences,
): { kind: 'saved' } | { kind: 'failed' } => {
  const pending = `${preferencesPath}.${process.pid}.pending`;
  try {
    mkdirSync(path.dirname(preferencesPath), { recursive: true });
    writeFileSync(pending, JSON.stringify(preferences), 'utf8');
    renameSync(pending, preferencesPath);
    return { kind: 'saved' };
  } catch {
    try {
      rmSync(pending, { force: true });
    } catch {
      return { kind: 'failed' };
    }
    return { kind: 'failed' };
  }
};
