import { describe, expect, it } from 'vitest';
import { APP_GLOBAL_CONFIG_KEYS, CONFIG_KEYS, isAppGlobalConfigKey } from '@core/domain/index.js';

import { getConfig, setConfig, unsetConfig } from './config.js';
import { InMemoryConfig, InMemoryFileSystem } from '../../../test/server/usecases/test-fakes.js';

describe('config use-cases', () => {
  it('resolves and validates frame sampling keys independently without persisting defaults', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    const defaults = { frames_mode: 'fixed', frames_rate: '{"interval_seconds":30,"min":3,"max":24}' };
    const home = { kind: 'home' } as const;
    const scope = { kind: 'folder', folder: '/work' } as const;
    expect(await getConfig(deps, { ...scope, key: null })).toMatchObject({
      ok: true,
      value: {
        config: { frames_mode: null, frames_rate: null },
        defaults,
        effective: defaults,
        sources: { frames_mode: 'default', frames_rate: 'default' },
      },
    });
    expect(await config.getAll(home)).toEqual({ ok: true, value: {} });
    expect(await config.getAll(scope)).toEqual({ ok: true, value: {} });
    expect(await setConfig(deps, { key: 'frames_mode', value: 'rate' })).toMatchObject({ ok: true });
    expect(await setConfig(deps, { key: 'frames_rate', value: '{ "max": 24, "interval_seconds": 45, "min": 5 }' }))
      .toMatchObject({ ok: true, value: { value: '{"interval_seconds":45,"min":5,"max":24}' } });
    expect(await setConfig(deps, { ...scope, key: 'frames_rate', value: '{"interval_seconds":10,"min":1,"max":6}' }))
      .toMatchObject({ ok: true });
    expect(await getConfig(deps, { ...scope, key: null })).toMatchObject({
      ok: true,
      value: {
        effective: { frames_mode: 'rate', frames_rate: '{"interval_seconds":10,"min":1,"max":6}' },
        sources: { frames_mode: 'home', frames_rate: 'folder' },
      },
    });
    expect(await setConfig(deps, { ...scope, key: 'frames_mode', value: 'fixed' })).toMatchObject({ ok: true });
    expect(await setConfig(deps, { ...scope, key: 'frames_mode', value: 'variable' }))
      .toMatchObject({ ok: false, error: { code: 'invalid_config_value' } });
    expect(await setConfig(deps, { ...scope, key: 'frames_rate', value: '{"interval_seconds":10,"min":7,"max":6}' }))
      .toMatchObject({ ok: false, error: { code: 'invalid_config_value' } });
    expect(await getConfig(deps, { ...scope, key: 'frames_mode' })).toMatchObject({
      ok: true, value: { value: 'fixed', effectiveValue: 'fixed', source: 'folder' },
    });
    expect(await getConfig(deps, { ...scope, key: 'frames_rate' })).toMatchObject({
      ok: true, value: { value: '{"interval_seconds":10,"min":1,"max":6}', source: 'folder' },
    });
  });

  it('sets normalized folder config and reads it back with defaults', async () => {
    const deps = { config: new InMemoryConfig(), fs: new InMemoryFileSystem('/work') };

    const set = await setConfig(deps, { folder: '/work', key: 'frames', value: '4' });
    const get = await getConfig(deps, { folder: '/work', key: 'frames' });

    expect(set).toEqual({
      ok: true,
      value: { key: 'frames', value: '4', previousValue: null, scope: 'folder', ignoredFolderValue: null },
    });
    expect(get).toEqual({
      ok: true,
      value: {
        key: 'frames',
        value: '4',
        defaultValue: '3',
        description: 'Number of frames to extract for analysis',
        effectiveValue: '4',
        source: 'folder',
        ignoredFolderValue: null,
      },
    });
  });

  it('returns all stored values with nulls for unset keys', async () => {
    const deps = { config: new InMemoryConfig(), fs: new InMemoryFileSystem('/work') };
    await setConfig(deps, { key: 'skip_rename', value: 'yes' });

    const result = await getConfig(deps, { key: null });

    expect(result).toMatchObject({
      ok: true,
      value: {
        config: {
          whisper_model: null,
          whisper_mode: null,
          frames: null,
          timeout: null,
          skip_rename: 'true',
          analyzer_backend: null,
          local_model: null,
        },
      },
    });
  });

  it('rejects values outside the config schema', async () => {
    const deps = { config: new InMemoryConfig(), fs: new InMemoryFileSystem('/work') };

    const result = await setConfig(deps, { key: 'timeout', value: '2' });

    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_config_value' } });
  });

  it('stores omitted-folder writes in home scope and explicit-folder writes in folder scope', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };

    await setConfig(deps, { key: 'whisper_binary_path', value: '/opt/whisper-fast' });
    await setConfig(deps, { folder: '/work', key: 'whisper_binary_path', value: '/work/whisper-fast' });
    const home = await config.get({ kind: 'home' }, 'whisper_binary_path');
    const folder = await config.get({ kind: 'folder', folder: '/work' }, 'whisper_binary_path');
    const all = await getConfig(deps, { folder: '/work', key: null });

    expect(home).toEqual({ ok: true, value: '/opt/whisper-fast' });
    expect(folder).toEqual({ ok: true, value: '/work/whisper-fast' });
    expect(all).toMatchObject({
      ok: true,
      value: {
        config: { whisper_binary_path: '/work/whisper-fast' },
        effective: { whisper_binary_path: '/work/whisper-fast' },
        sources: { whisper_binary_path: 'folder' },
      },
    });
  });

  it('reports effective values and provenance for every key', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    const homeValues = {
      whisper_binary_path: '/home/whisper',
      whisper_model: 'small',
      whisper_language: 'en',
      whisper_mode: 'api',
      whisper_api_base_url: 'https://home.example.com/v1',
      whisper_api_model: 'home-whisper',
      frames: '4',
      frames_mode: 'rate',
      frames_rate: '{"interval_seconds":40,"min":2,"max":16}',
      timeout: '180',
      skip_rename: 'true',
      analyzer_backend: 'local',
      local_model: 'home:model',
      analyzer_provider: JSON.stringify({ family: 'local', providerId: 'local', modelTag: 'home:model' }),
      faces_enabled: 'true',
      pets_enabled: 'true',
      faces_pair_scope: 'standard',
      gemini_batch_mode: 'false',
      gemini_monthly_budget_usd: '12.5',
      output_language: 'pl',
      tag_language: 'en',
      ui_language: 'pl',
      backup_enabled: 'true',
      backup_provider: 'google_oauth',
      backup_include_optional: 'false',
      backup_keep_last: '7',
      backup_keep_weekly: '8',
      backup_folder_id: 'folder-id',
      backup_shared_drive_id: '',
      backup_service_account_fingerprint: '',
      backup_account_email: 'user@example.com',
    } as const;
    for (const key of CONFIG_KEYS) {
      await setConfig(deps, { key, value: homeValues[key] });
    }
    await setConfig(deps, { folder: '/work', key: 'frames', value: '6' });

    const result = await getConfig(deps, { folder: '/work', key: null });

    expect(result).toMatchObject({
      ok: true,
      value: {
        config: { frames: '6', whisper_model: null },
        effective: { ...homeValues, frames: '6' },
        sources: {
          whisper_binary_path: 'home',
          whisper_model: 'home',
          whisper_language: 'home',
          whisper_mode: 'home',
          whisper_api_base_url: 'home',
          whisper_api_model: 'home',
          frames: 'folder',
          timeout: 'home',
          skip_rename: 'home',
          analyzer_backend: 'home',
          local_model: 'home',
          analyzer_provider: 'home',
          faces_enabled: 'home',
          pets_enabled: 'home',
          faces_pair_scope: 'home',
          gemini_batch_mode: 'home',
          gemini_monthly_budget_usd: 'home',
          output_language: 'home',
          tag_language: 'home',
          ui_language: 'home',
          backup_enabled: 'home',
          backup_provider: 'home',
          backup_include_optional: 'home',
          backup_keep_last: 'home',
          backup_keep_weekly: 'home',
          backup_folder_id: 'home',
          backup_shared_drive_id: 'home',
          backup_service_account_fingerprint: 'home',
          backup_account_email: 'home',
        },
      },
    });
  });

  it('resolves app-global ui_language and faces_enabled home-scoped, ignoring a poisoned folder override', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    await setConfig(deps, { key: 'ui_language', value: 'en' });
    await config.set({ kind: 'folder', folder: '/work' }, 'ui_language', 'pl');

    const beforeFolder = await getConfig(deps, { folder: '/work', key: null });
    expect(beforeFolder).toMatchObject({
      ok: true,
      value: { effective: { ui_language: 'en' }, sources: { ui_language: 'home' } },
    });
    const beforeHome = await getConfig(deps, { key: null });
    expect(beforeHome).toMatchObject({ ok: true, value: { effective: { ui_language: 'en' } } });

    await setConfig(deps, { key: 'ui_language', value: 'pl' });

    const afterFolder = await getConfig(deps, { folder: '/work', key: null });
    const afterHome = await getConfig(deps, { key: null });
    expect(afterFolder).toMatchObject({
      ok: true,
      value: { effective: { ui_language: 'pl' }, sources: { ui_language: 'home' } },
    });
    expect(afterHome).toMatchObject({ ok: true, value: { effective: { ui_language: 'pl' } } });
  });

  it('resolves faces_enabled home-scoped, ignoring a folder override', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    await setConfig(deps, { key: 'faces_enabled', value: 'false' });
    await config.set({ kind: 'folder', folder: '/work' }, 'faces_enabled', 'true');

    const result = await getConfig(deps, { folder: '/work', key: null });

    expect(result).toMatchObject({
      ok: true,
      value: { effective: { faces_enabled: 'false' }, sources: { faces_enabled: 'home' } },
    });
  });

  it('lets folder values override home values for every folder-scoped key', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    const homeValues = {
      whisper_binary_path: '/home/whisper',
      whisper_model: 'small',
      whisper_language: 'en',
      whisper_mode: 'api',
      whisper_api_base_url: 'https://home.example.com/v1',
      whisper_api_model: 'home-whisper',
      frames: '4',
      frames_mode: 'rate',
      frames_rate: '{"interval_seconds":40,"min":2,"max":16}',
      timeout: '180',
      skip_rename: 'true',
      analyzer_backend: 'local',
      local_model: 'home:model',
      analyzer_provider: JSON.stringify({ family: 'local', providerId: 'local', modelTag: 'home:model' }),
      faces_enabled: 'false',
      pets_enabled: 'false',
      faces_pair_scope: 'standard',
      gemini_batch_mode: 'false',
      gemini_monthly_budget_usd: '12.5',
      output_language: 'en',
      tag_language: 'en',
      ui_language: 'en',
      backup_enabled: 'true',
      backup_provider: 'service_account',
      backup_include_optional: 'true',
      backup_keep_last: '14',
      backup_keep_weekly: '12',
      backup_folder_id: 'folder-id',
      backup_shared_drive_id: 'drive-id',
      backup_service_account_fingerprint: 'sha256:0123456789ab',
      backup_account_email: 'backup@example.com',
    } as const;
    const folderValues = {
      whisper_binary_path: '/folder/whisper',
      whisper_model: 'tiny',
      whisper_language: 'pl',
      whisper_mode: 'local',
      whisper_api_base_url: 'https://folder.example.com/v1',
      whisper_api_model: 'folder-whisper',
      frames: '6',
      frames_mode: 'fixed',
      frames_rate: '{"interval_seconds":25,"min":4,"max":24}',
      timeout: '210',
      skip_rename: 'false',
      analyzer_backend: 'claude',
      local_model: 'folder:model',
      analyzer_provider: JSON.stringify({ family: 'local', providerId: 'local', modelTag: 'folder:model' }),
      faces_enabled: 'true',
      pets_enabled: 'true',
      faces_pair_scope: 'standard',
      gemini_batch_mode: 'false',
      gemini_monthly_budget_usd: '9',
      output_language: 'pl',
      tag_language: 'pl',
      ui_language: 'pl',
      backup_enabled: 'false',
      backup_provider: 'google_oauth',
      backup_include_optional: 'false',
      backup_keep_last: '1',
      backup_keep_weekly: '0',
      backup_folder_id: 'ignored-folder-id',
      backup_shared_drive_id: 'ignored-drive-id',
      backup_service_account_fingerprint: 'ignored-fingerprint',
      backup_account_email: 'ignored@example.com',
    } as const;
    for (const key of CONFIG_KEYS) {
      expect(await setConfig(deps, { key, value: homeValues[key] })).toMatchObject({ ok: true });
      if (isAppGlobalConfigKey(key)) continue;
      expect(await setConfig(deps, { folder: '/work', key, value: folderValues[key] })).toMatchObject({ ok: true });
    }

    for (const key of APP_GLOBAL_CONFIG_KEYS) {
      expect(await setConfig(deps, { folder: '/work', key, value: homeValues[key] })).toMatchObject({
        ok: true,
        value: { scope: 'home' },
      });
    }

    const result = await getConfig(deps, { folder: '/work', key: null });

    expect(result).toMatchObject({
      ok: true,
      value: {
        config: {
          ...folderValues,
          faces_enabled: null,
          pets_enabled: null,
          faces_pair_scope: null,
          gemini_monthly_budget_usd: null,
          ui_language: null,
          backup_enabled: null,
          backup_provider: null,
          backup_include_optional: null,
          backup_keep_last: null,
          backup_keep_weekly: null,
          backup_folder_id: null,
          backup_shared_drive_id: null,
          backup_service_account_fingerprint: null,
          backup_account_email: null,
        },
        effective: {
          ...folderValues,
          ui_language: 'en',
          faces_enabled: 'false',
          pets_enabled: 'false',
          faces_pair_scope: 'standard',
          gemini_monthly_budget_usd: '12.5',
          backup_enabled: 'true',
          backup_provider: 'service_account',
          backup_include_optional: 'true',
          backup_keep_last: '14',
          backup_keep_weekly: '12',
          backup_folder_id: 'folder-id',
          backup_shared_drive_id: 'drive-id',
          backup_service_account_fingerprint: 'sha256:0123456789ab',
          backup_account_email: 'backup@example.com',
        },
        sources: {
          whisper_binary_path: 'folder',
          whisper_model: 'folder',
          whisper_language: 'folder',
          whisper_mode: 'folder',
          whisper_api_base_url: 'folder',
          whisper_api_model: 'folder',
          frames: 'folder',
          timeout: 'folder',
          skip_rename: 'folder',
          analyzer_backend: 'folder',
          local_model: 'folder',
          analyzer_provider: 'folder',
          faces_enabled: 'home',
          pets_enabled: 'home',
          faces_pair_scope: 'home',
          gemini_batch_mode: 'folder',
          gemini_monthly_budget_usd: 'home',
          output_language: 'folder',
          tag_language: 'folder',
          ui_language: 'home',
          backup_enabled: 'home',
          backup_provider: 'home',
          backup_include_optional: 'home',
          backup_keep_last: 'home',
          backup_keep_weekly: 'home',
          backup_folder_id: 'home',
          backup_shared_drive_id: 'home',
          backup_service_account_fingerprint: 'home',
          backup_account_email: 'home',
        },
      },
    });
  });

  it('unsets a folder override so the home value becomes effective again', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    await setConfig(deps, { key: 'output_language', value: 'en' });
    await setConfig(deps, { folder: '/work', key: 'output_language', value: 'pl' });

    const withOverride = await getConfig(deps, { folder: '/work', key: null });
    expect(withOverride).toMatchObject({
      ok: true,
      value: { effective: { output_language: 'pl' }, sources: { output_language: 'folder' } },
    });

    const unset = await unsetConfig(deps, { folder: '/work', key: 'output_language' });
    expect(unset).toEqual({
      ok: true,
      value: { key: 'output_language', previousValue: 'pl', scope: 'folder' },
    });

    const afterUnset = await getConfig(deps, { folder: '/work', key: null });
    expect(afterUnset).toMatchObject({
      ok: true,
      value: { effective: { output_language: 'en' }, sources: { output_language: 'home' } },
    });
  });

  it('reports a null previousValue when unsetting a key with no folder override', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };

    const unset = await unsetConfig(deps, { folder: '/work', key: 'frames' });

    expect(unset).toEqual({ ok: true, value: { key: 'frames', previousValue: null, scope: 'folder' } });
  });

  it('inherits tag_language from output_language until it is explicitly set, then tracks the folder scope', async () => {
    const config = new InMemoryConfig();
    const deps = { config, fs: new InMemoryFileSystem('/work') };
    await setConfig(deps, { key: 'output_language', value: 'pl' });

    const beforeSet = await getConfig(deps, { key: null });
    expect(beforeSet).toMatchObject({
      ok: true,
      value: {
        config: { tag_language: null },
        effective: { tag_language: 'pl' },
        sources: { tag_language: 'home' },
      },
    });

    await setConfig(deps, { key: 'tag_language', value: 'en' });
    const afterHomeSet = await getConfig(deps, { key: null });
    expect(afterHomeSet).toMatchObject({
      ok: true,
      value: {
        effective: { tag_language: 'en', output_language: 'pl' },
        sources: { tag_language: 'home' },
      },
    });

    await setConfig(deps, { folder: '/work', key: 'tag_language', value: 'auto' });
    const withFolderOverride = await getConfig(deps, { folder: '/work', key: null });
    expect(withFolderOverride).toMatchObject({
      ok: true,
      value: {
        effective: { tag_language: 'auto' },
        sources: { tag_language: 'folder' },
      },
    });
  });
});
