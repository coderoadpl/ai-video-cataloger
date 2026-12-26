import { useState, type ReactElement } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { z } from 'zod';

import {
  configValueSourcesSchema,
  type localAiRequirementsOutputSchema,
  type localAiTierSchema,
  type petsStatusOutputSchema,
  type storedConfigSchema,
} from '@core/contract/index.js';

import { en, pl } from '../../i18n/dictionary.js';
import { formatUsd } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createAppTheme } from '../../theme.js';
import { SavedToastProvider } from '../../components/ui/SavedToastProvider.js';
import { SavedSnackbar } from '../../components/ui/SavedSnackbar.js';
import { credentialDeletionMessage } from './settings-model.js';
import { SettingsModal } from './SettingsModal.js';
import { SLOW_SAVE_HINT_MS } from './use-settings.js';

const theme = createAppTheme('light');
const renderThemed = (ui: ReactElement) =>
  renderWithProviders(<ThemeProvider theme={theme}><SavedToastProvider>{ui}</SavedToastProvider></ThemeProvider>);

type StoredConfig = z.output<typeof storedConfigSchema>;
type Requirements = z.output<typeof localAiRequirementsOutputSchema>;
type Tier = z.output<typeof localAiTierSchema>;

const FOLDER = '/videos';

const ReopenableSettings = () => {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open settings</button>
      <SettingsModal open={open} folder={FOLDER} onClose={() => setOpen(false)} />
    </>
  );
};

const configWriteBody = z.object({ key: z.enum(['frames_rate', 'frames_mode']), value: z.string() }).strict();

const defaults = {
  whisper_binary_path: '',
  whisper_model: 'base',
  whisper_language: 'auto',
  whisper_mode: 'local',
  whisper_api_base_url: 'https://api.openai.com/v1',
  whisper_api_model: 'whisper-1',
  frames: '3',
  frames_mode: 'fixed',
  frames_rate: '{"interval_seconds":30,"min":3,"max":24}',
  timeout: '120',
  skip_rename: 'false',
  analyzer_backend: 'claude',
  local_model: 'gemma3:12b',
  analyzer_provider: JSON.stringify({
    family: 'harness',
    providerId: 'claude-code',
    command: 'claude',
    argsTemplate: ['--add-dir', '{videoDir}', '-p', '{prompt}'],
    promptStyle: 'file-urls',
  }),
  faces_enabled: 'false',
  pets_enabled: 'false',
  faces_pair_scope: 'standard',
  gemini_batch_mode: 'false',
  gemini_monthly_budget_usd: 'null',
  output_language: 'auto',
  tag_language: 'auto',
  ui_language: 'en',
  backup_enabled: 'false',
  backup_provider: 'google_oauth',
  backup_include_optional: 'false',
  backup_keep_last: '7',
  backup_keep_weekly: '8',
  backup_folder_id: '',
  backup_shared_drive_id: '',
  backup_service_account_fingerprint: '',
  backup_account_email: '',
};

const emptyConfig: StoredConfig = {
  whisper_binary_path: null,
  gemini_batch_mode: null,
  gemini_monthly_budget_usd: null,
  whisper_model: null,
  whisper_language: null,
  whisper_mode: null,
  whisper_api_base_url: null,
  whisper_api_model: null,
  frames: null,
  frames_mode: null,
  frames_rate: null,
  timeout: null,
  skip_rename: null,
  analyzer_backend: null,
  local_model: null,
  analyzer_provider: null,
  faces_enabled: null,
  pets_enabled: null,
  faces_pair_scope: null,
  output_language: null,
  tag_language: null,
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
};

const apiProviderConfig: StoredConfig = {
  ...emptyConfig,
  analyzer_provider: JSON.stringify({
    family: 'api',
    providerId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: 'openai',
    model: 'vision-model',
    maxImageDetail: 'auto',
  }),
};

const makeTier = (overrides: Partial<Tier> & { tag: Tier['tag'] }): Tier => ({
  label: 'A tier',
  downloadGB: 8.1,
  minTotalMemGB: 16,
  supportLevel: 'ok',
  installed: false,
  recommended: false,
  ...overrides,
});

const requirements = (tiers: Tier[]): Requirements => ({
  machine: { platform: 'darwin', arch: 'arm64', totalMemGB: 16, appleSilicon: true },
  runtimeUp: false,
  runtimeVersion: '',
  tiers,
});

const indexStatus = (currentMonthSpend: { month: string; entries: number; estimatedCostUsd: number }) => ({
  databasePath: '/catalog.db',
  counts: { folders: 0, files: 0, analyses: 0 },
  folders: [],
  latestRun: null,
  currentMonthSpend: { kind: 'estimate' as const, provider: 'gemini' as const, ...currentMonthSpend },
});

const stubEndpoints = (
  config: StoredConfig,
  tiers: Tier[] = [],
  inherited?: { effective: typeof defaults; sources: Record<keyof StoredConfig, 'folder' | 'home' | 'default'> } | undefined,
  spend: { month: string; entries: number; estimatedCostUsd: number } = { month: '2026-08', entries: 0, estimatedCostUsd: 0 },
) => {
  const effective = inherited?.effective ?? {
    whisper_binary_path: config.whisper_binary_path ?? defaults.whisper_binary_path,
    whisper_model: config.whisper_model ?? defaults.whisper_model,
    whisper_language: config.whisper_language ?? defaults.whisper_language,
    whisper_mode: config.whisper_mode ?? defaults.whisper_mode,
    whisper_api_base_url: config.whisper_api_base_url ?? defaults.whisper_api_base_url,
    whisper_api_model: config.whisper_api_model ?? defaults.whisper_api_model,
    frames: config.frames ?? defaults.frames,
    frames_mode: config.frames_mode ?? defaults.frames_mode,
    frames_rate: config.frames_rate ?? defaults.frames_rate,
    timeout: config.timeout ?? defaults.timeout,
    skip_rename: config.skip_rename ?? defaults.skip_rename,
    analyzer_backend: config.analyzer_backend ?? defaults.analyzer_backend,
    local_model: config.local_model ?? defaults.local_model,
    analyzer_provider: config.analyzer_provider ?? defaults.analyzer_provider,
    faces_enabled: config.faces_enabled ?? defaults.faces_enabled,
    pets_enabled: config.pets_enabled ?? defaults.pets_enabled,
    faces_pair_scope: config.faces_pair_scope ?? defaults.faces_pair_scope,
    gemini_batch_mode: config.gemini_batch_mode ?? defaults.gemini_batch_mode,
    gemini_monthly_budget_usd: config.gemini_monthly_budget_usd ?? defaults.gemini_monthly_budget_usd,
    output_language: config.output_language ?? defaults.output_language,
    tag_language: config.tag_language ?? defaults.tag_language,
    ui_language: config.ui_language ?? defaults.ui_language,
    backup_enabled: config.backup_enabled ?? defaults.backup_enabled,
    backup_provider: config.backup_provider ?? defaults.backup_provider,
    backup_include_optional: config.backup_include_optional ?? defaults.backup_include_optional,
    backup_keep_last: config.backup_keep_last ?? defaults.backup_keep_last,
    backup_keep_weekly: config.backup_keep_weekly ?? defaults.backup_keep_weekly,
    backup_folder_id: config.backup_folder_id ?? defaults.backup_folder_id,
    backup_shared_drive_id: config.backup_shared_drive_id ?? defaults.backup_shared_drive_id,
    backup_service_account_fingerprint: config.backup_service_account_fingerprint ?? defaults.backup_service_account_fingerprint,
    backup_account_email: config.backup_account_email ?? defaults.backup_account_email,
  };
  const sources = inherited?.sources ?? {
    whisper_binary_path: config.whisper_binary_path === null ? 'default' : 'folder',
    whisper_model: config.whisper_model === null ? 'default' : 'folder',
    whisper_language: config.whisper_language === null ? 'default' : 'folder',
    whisper_mode: config.whisper_mode === null ? 'default' : 'folder',
    whisper_api_base_url: config.whisper_api_base_url === null ? 'default' : 'folder',
    whisper_api_model: config.whisper_api_model === null ? 'default' : 'folder',
    frames: config.frames === null ? 'default' : 'folder',
    frames_mode: config.frames_mode === null ? 'default' : 'folder',
    frames_rate: config.frames_rate === null ? 'default' : 'folder',
    timeout: config.timeout === null ? 'default' : 'folder',
    skip_rename: config.skip_rename === null ? 'default' : 'folder',
    analyzer_backend: config.analyzer_backend === null ? 'default' : 'folder',
    local_model: config.local_model === null ? 'default' : 'folder',
    analyzer_provider: config.analyzer_provider === null ? 'default' : 'folder',
    faces_enabled: config.faces_enabled === null ? 'default' : 'folder',
    pets_enabled: config.pets_enabled === null ? 'default' : 'folder',
    faces_pair_scope: config.faces_pair_scope === null ? 'default' : 'folder',
    output_language: config.output_language === null ? 'default' : 'folder',
    tag_language: config.tag_language === null ? 'default' : 'folder',
    ui_language: config.ui_language === null ? 'default' : 'folder',
    gemini_batch_mode: config.gemini_batch_mode === null ? 'default' : 'folder',
    gemini_monthly_budget_usd: config.gemini_monthly_budget_usd === null ? 'default' : 'home',
    backup_enabled: config.backup_enabled === null ? 'default' : 'home',
    backup_provider: config.backup_provider === null ? 'default' : 'home',
    backup_include_optional: config.backup_include_optional === null ? 'default' : 'home',
    backup_keep_last: config.backup_keep_last === null ? 'default' : 'home',
    backup_keep_weekly: config.backup_keep_weekly === null ? 'default' : 'home',
    backup_folder_id: config.backup_folder_id === null ? 'default' : 'home',
    backup_shared_drive_id: config.backup_shared_drive_id === null ? 'default' : 'home',
    backup_service_account_fingerprint: config.backup_service_account_fingerprint === null ? 'default' : 'home',
    backup_account_email: config.backup_account_email === null ? 'default' : 'home',
  } as const;
  server.use(
    http.get('/api/config', ({ request }) => {
      const requestedFolder = new URL(request.url).searchParams.get('folder');
      if (requestedFolder !== null) expect(requestedFolder).toBe(FOLDER);
      return HttpResponse.json({ ok: true, data: { config, defaults, effective, sources } });
    }),
    http.get('/api/models/local-ai/requirements', () =>
      HttpResponse.json({ ok: true, data: requirements(tiers) }),
    ),
    http.get('/api/index/status', () => HttpResponse.json({ ok: true, data: indexStatus(spend) })),
    http.get('/api/pets/status', () => HttpResponse.json({ ok: true, data: petsStatus({}) })),
  );
};

const petsStatus = (overrides: Partial<z.output<typeof petsStatusOutputSchema>>): z.output<typeof petsStatusOutputSchema> => ({
  enabled: false,
  artifactsInstalled: false,
  videosIndexed: 0,
  videosProcessed: 0,
  photosWithPets: 0,
  photosProcessed: 0,
  staleVideoFiles: 0,
  stalePhotoFiles: 0,
  petCount: 0,
  observationCount: 0,
  ...overrides,
});

describe('settings modal', () => {
  it('asks for a folder when none is selected', () => {
    renderThemed(<SettingsModal open folder={null} onClose={vi.fn()} />);
    expect(screen.getByTestId('settings-no-folder')).toBeDefined();
  });

  it('keeps the app-global backup section reachable with no folder selected', () => {
    renderThemed(<SettingsModal open folder={null} onClose={vi.fn()} />);
    expect(screen.getByTestId('settings-backup')).toBeDefined();
  });

  it('keeps the backup section reachable while the folder settings are still loading', async () => {
    server.use(http.get('/api/config', () => new Promise(() => {})));

    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByTestId('settings-loading')).toBeDefined();
    expect(screen.getByTestId('settings-backup')).toBeDefined();
  });

  it('keeps the backup section reachable when the folder settings fail to load', async () => {
    server.use(
      http.get('/api/config', () =>
        HttpResponse.json({ ok: false, error: { code: 'internal', message: 'config unreadable' } }, { status: 500 }),
      ),
    );

    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByTestId('settings-load-error')).toBeDefined();
    expect(screen.getByTestId('settings-backup')).toBeDefined();
  });

  it('reports a failed initial config load with a retry instead of spinning forever', async () => {
    let attempts = 0;
    server.use(
      http.get('/api/config', () => {
        attempts += 1;
        if (attempts === 1) {
          return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'config unreadable' } }, { status: 500 });
        }
        return HttpResponse.json({ ok: true, data: { config: emptyConfig, effective: defaults, sources: {} } });
      }),
    );

    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByTestId('settings-load-error')).toBeDefined();
    expect(screen.queryByTestId('settings-loading')).toBeNull();

    stubEndpoints(emptyConfig);
    fireEvent.click(screen.getByTestId('settings-load-retry'));
    expect(await screen.findByTestId('whisper-mode-select')).toBeDefined();
  });

  it('gives the analyzer group and the rename switch the section title every sibling has', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.getByText(en.settingsModal.analyzerSectionTitle)).toBeDefined();
    expect(screen.getByText(en.settingsModal.renameSectionTitle)).toBeDefined();
    expect(screen.getByText(en.settingsModal.renameHelper)).toBeDefined();
  });

  it('loads config and shows the whisper model control only in local mode', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.getByTestId('whisper-model-control')).toBeDefined();
    expect(screen.getByText('3 frames')).toBeDefined();
  });

  it('opens the setup wizard from a re-entry affordance without closing on save', async () => {
    stubEndpoints(emptyConfig);
    const onRunWizard = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} onRunWizard={onRunWizard} />);

    const button = await screen.findByTestId('settings-run-wizard');
    fireEvent.click(button);
    expect(onRunWizard).toHaveBeenCalledTimes(1);
  });

  it('hides the wizard affordance when no re-entry handler is provided', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.queryByTestId('settings-run-wizard')).toBeNull();
  });

  it('shows one flat set of effective values with no inheritance vocabulary', async () => {
    const effective = { ...defaults, frames: '7', whisper_model: 'small', whisper_language: 'pl', timeout: '90' };
    const sources = {
      whisper_binary_path: 'default',
      whisper_model: 'home',
      whisper_language: 'home',
      whisper_mode: 'default',
      whisper_api_base_url: 'default',
      whisper_api_model: 'default',
      frames: 'home',
      frames_mode: 'default',
      frames_rate: 'default',
      timeout: 'home',
      skip_rename: 'default',
      analyzer_backend: 'default',
      local_model: 'default',
      analyzer_provider: 'default',
      faces_enabled: 'default',
      pets_enabled: 'default',
      faces_pair_scope: 'default',
      gemini_batch_mode: 'default',
      gemini_monthly_budget_usd: 'default',
      output_language: 'default',
      tag_language: 'default',
      ui_language: 'default',
      backup_enabled: 'default',
      backup_provider: 'default',
      backup_include_optional: 'default',
      backup_keep_last: 'default',
      backup_keep_weekly: 'default',
      backup_folder_id: 'default',
      backup_shared_drive_id: 'default',
      backup_service_account_fingerprint: 'default',
      backup_account_email: 'default',
    } as const;
    stubEndpoints(emptyConfig, [], { effective, sources });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByText('7 frames')).toBeDefined();
    expect(screen.queryByTestId('settings-inherited-panel')).toBeNull();
    expect(screen.queryByTestId('settings-other-values')).toBeNull();

    const whisperLanguageSelect = await screen.findByTestId('whisper-language-select');
    expect(within(whisperLanguageSelect).getByText(en.language.optionPolish)).toBeDefined();
    expect(await screen.findByText('90 seconds')).toBeDefined();

    const provider = screen.getByTestId('settings-harness-model');
    expect(provider.textContent).not.toContain('{');
    expect(screen.getByTestId('settings-save').getAttribute('disabled')).not.toBeNull();
  });

  it('edits and persists the transcription language', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const whisperLanguageSelect = await screen.findByTestId('whisper-language-select');
    fireEvent.mouseDown(within(whisperLanguageSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Polish' }));
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'whisper_language')).toBe(true));
    expect(bodies).toEqual([{ key: 'whisper_language', value: 'pl' }]);
  });

  it('shows a BCP-47 transcription language the config already holds', async () => {
    stubEndpoints({ ...emptyConfig, whisper_language: 'pt-BR' });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const whisperLanguageSelect = await screen.findByTestId('whisper-language-select');
    expect(within(whisperLanguageSelect).getByText('pt-BR')).toBeDefined();
  });

  it('disables the transcription language select when the analyzer transcribes natively', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    const whisperLanguageSelect = await screen.findByTestId('whisper-language-select');
    expect(within(whisperLanguageSelect).getByRole('combobox').getAttribute('aria-disabled')).toBe('true');
  });

  it.each([
    {
      language: 'en', group: 'Frame sampling', fixed: 'Fixed count', rate: 'By video duration', count: 'Frame Count',
      interval: 'Seconds per frame', min: 'Minimum frames', max: 'Maximum frames', error: 'Enter a whole number from 1 to 3600.',
      helper: 'Frames are spread evenly across the video.',
    },
    {
      language: 'pl', group: 'Dobór klatek', fixed: 'Stała liczba', rate: 'Według długości filmu', count: 'Liczba klatek',
      interval: 'Sekundy na klatkę', min: 'Minimalna liczba klatek', max: 'Maksymalna liczba klatek',
      error: 'Wpisz liczbę całkowitą od 1 do 3600.',
      helper: 'Klatki są pobierane z całego filmu w równych odstępach.',
    },
  ])('keeps the fixed slider and validates the rate controls in $language', async (copy) => {
    stubEndpoints({ ...emptyConfig, frames: '7', ui_language: copy.language });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const group = await screen.findByRole('group', { name: copy.group });
    const fixed = within(group).getByRole('button', { name: copy.fixed });
    const rate = within(group).getByRole('button', { name: copy.rate });
    expect(fixed.getAttribute('aria-pressed')).toBe('true');
    const slider = within(screen.getByTestId('frames-slider')).getByRole('slider', { name: copy.count });
    expect(slider.getAttribute('aria-valuenow')).toBe('7');
    expect(slider.getAttribute('aria-valuemax')).toBe('10');
    expect(screen.queryByRole('textbox', { name: copy.interval })).toBeNull();
    fireEvent.click(rate);
    fireEvent.click(rate);
    expect(rate.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('frames-slider')).toBeNull();
    const interval = screen.getByRole('textbox', { name: copy.interval });
    expect(interval.getAttribute('value')).toBe('30');
    expect(screen.getByText(copy.helper)).toBeDefined();
    const min = screen.getByRole('slider', { name: copy.min });
    const max = screen.getByRole('slider', { name: copy.max });
    expect(min.getAttribute('aria-valuemin')).toBe('1');
    expect(min.getAttribute('aria-valuemax')).toBe('24');
    expect(max.getAttribute('aria-valuemin')).toBe('3');
    expect(max.getAttribute('aria-valuemax')).toBe('24');
    fireEvent.change(max, { target: { value: '12' } });
    expect(min.getAttribute('aria-valuemax')).toBe('12');
    fireEvent.change(min, { target: { value: '9' } });
    expect(max.getAttribute('aria-valuemin')).toBe('9');

    for (const invalid of ['', '0', '3601', '1.5', '1e2']) {
      fireEvent.change(interval, { target: { value: invalid } });
      expect(screen.getByText(copy.error)).toBeDefined();
      expect(interval.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByTestId('settings-save').hasAttribute('disabled')).toBe(true);
    }
    fireEvent.change(interval, { target: { value: '3600' } });
    expect(screen.queryByText(copy.error)).toBeNull();
    expect(screen.getByTestId('settings-save').hasAttribute('disabled')).toBe(false);
  });

  it('saves one profile before activating rate, and does not rewrite it when returning to fixed', async () => {
    let mode = 'fixed';
    let profile = defaults.frames_rate;
    const bodies: unknown[] = [];
    const unlockProfileWrite = vi.fn<() => void>();
    const profileWrite = new Promise<void>((resolve) => unlockProfileWrite.mockImplementation(resolve));
    stubEndpoints({ ...emptyConfig, frames: '7' });
    server.use(http.post('/api/config', async ({ request }) => {
      const body = configWriteBody.parse(await request.json());
      bodies.push(body);
      if (body.key === 'frames_rate') {
        await profileWrite;
        profile = body.value;
      } else {
        mode = body.value;
      }
      stubEndpoints({ ...emptyConfig }, [], {
        effective: { ...defaults, frames: '7', frames_mode: mode, frames_rate: profile },
        sources: configValueSourcesSchema.parse(Object.fromEntries(Object.keys(defaults).map((key) => [key, 'home']))),
      });
      return HttpResponse.json({ ok: true, data: { ...body, scope: 'home', previousValue: null, ignoredFolderValue: null } });
    }));
    renderThemed(<ReopenableSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'By video duration' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Seconds per frame' }), { target: { value: '60' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Maximum frames' }), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    const savedProfile = { key: 'frames_rate', value: '{"interval_seconds":60,"min":3,"max":15}' };
    await waitFor(() => expect(bodies).toEqual([savedProfile]));
    unlockProfileWrite();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodies).toEqual([savedProfile, { key: 'frames_mode', value: 'rate' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect((await screen.findByRole('textbox', { name: 'Seconds per frame' })).getAttribute('value')).toBe('60');
    fireEvent.change(screen.getByRole('textbox', { name: 'Seconds per frame' }), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fixed count' }));
    expect(screen.getByRole('slider', { name: 'Frame Count' }).getAttribute('aria-valuenow')).toBe('7');
    fireEvent.click(screen.getByTestId('settings-save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodies).toEqual([savedProfile, { key: 'frames_mode', value: 'rate' }, { key: 'frames_mode', value: 'fixed' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'By video duration' }));
    expect(screen.getByRole('textbox', { name: 'Seconds per frame' }).getAttribute('value')).toBe('60');
    expect(screen.getByRole('slider', { name: 'Maximum frames' }).getAttribute('aria-valuenow')).toBe('15');
  });

  it('does not activate rate when the profile write fails, and discards the draft on cancel', async () => {
    stubEndpoints({ ...emptyConfig });
    const bodies: unknown[] = [];
    server.use(http.post('/api/config', async ({ request }) => {
      bodies.push(configWriteBody.parse(await request.json()));
      return HttpResponse.json({ ok: false, error: { code: 'invalid_config_value', message: 'Rejected profile' } }, { status: 400 });
    }));
    renderThemed(<ReopenableSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'By video duration' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Seconds per frame' }), { target: { value: '120' } });
    fireEvent.click(screen.getByTestId('settings-save'));
    await screen.findByText(/Rejected profile/u);
    expect(bodies).toEqual([{ key: 'frames_rate', value: '{"interval_seconds":120,"min":3,"max":24}' }]);
    fireEvent.click(screen.getByTestId('settings-cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect((await screen.findByRole('button', { name: 'Fixed count' })).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'By video duration' }));
    expect(screen.getByRole('textbox', { name: 'Seconds per frame' }).getAttribute('value')).toBe('30');
  });

  it.each([en, pl])('uses the maximum, not the fixed count or minimum, in the $locale API cost estimate', async (dictionary) => {
    stubEndpoints({
      ...emptyConfig,
      ui_language: dictionary.locale,
      frames: '2',
      frames_rate: '{"interval_seconds":60,"min":3,"max":20}',
      analyzer_provider: JSON.stringify({
        family: 'api', providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyRef: 'openai', model: 'vision-model',
        maxImageDetail: 'auto', pricePerMTokensInput: 100, pricePerMTokensOutput: 0,
      }),
    });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);
    const toggle = await screen.findByRole('button', { name: dictionary.settingsModal.frameSamplingRate });
    expect(screen.getByTestId('api-cost-signal').textContent).toBe(dictionary.settingsModal.apiCostEstimate(formatUsd(0.153, dictionary.locale)));
    fireEvent.click(toggle);
    expect(screen.getByTestId('api-cost-signal').textContent).toBe(dictionary.settingsModal.apiCostRateEstimate(formatUsd(1.53, dictionary.locale), 20));
    fireEvent.change(screen.getByRole('slider', { name: dictionary.settingsModal.frameRateMax }), { target: { value: '10' } });
    expect(screen.getByTestId('api-cost-signal').textContent).toBe(dictionary.settingsModal.apiCostRateEstimate(formatUsd(0.765, dictionary.locale), 10));
  });

  it('edits and persists the analyzer timeout', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const timeoutSlider = await screen.findByTestId('analyzer-timeout-slider');
    const slider = within(timeoutSlider).getByRole('slider');
    fireEvent.change(slider, { target: { value: '200' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'timeout')).toBe(true));
    expect(bodies).toEqual([{ key: 'timeout', value: '200' }]);
  });

  it('edits and persists the Whisper API base URL and model only in API mode', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints({ ...emptyConfig, whisper_mode: 'api' });
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const baseUrl = await screen.findByTestId('whisper-api-base-url');
    const model = screen.getByTestId('whisper-api-model');
    fireEvent.change(baseUrl, { target: { value: 'https://custom.example.com/v1' } });
    fireEvent.change(model, { target: { value: 'whisper-large' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.length).toBe(2));
    expect(bodies).toEqual(expect.arrayContaining([
      { key: 'whisper_api_base_url', value: 'https://custom.example.com/v1' },
      { key: 'whisper_api_model', value: 'whisper-large' },
    ]));
  });

  it('hides the Whisper API base URL and model fields outside API mode', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.queryByTestId('whisper-api-base-url')).toBeNull();
    expect(screen.queryByTestId('whisper-api-model')).toBeNull();
  });

  it('hides the whisper model control when transcription is skipped', async () => {
    stubEndpoints({ ...emptyConfig, whisper_mode: 'skip' });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.queryByTestId('whisper-model-control')).toBeNull();
  });

  it('forces transcription to skip and locks the control when Gemini native video is selected', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    expect(screen.queryByTestId('gemini-provider-settings')).toBeNull();
    expect(screen.queryByTestId('gemini-privacy-copy')).toBeNull();
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    await waitFor(() => {
      expect(screen.getByTestId('whisper-mode-native-notice')).toBeDefined();
    });
    expect(screen.queryByTestId('whisper-model-control')).toBeNull();
    expect(within(screen.getByTestId('whisper-mode-select')).getByRole('combobox').getAttribute('aria-disabled')).toBe('true');

    const privacy = screen.getByTestId('gemini-privacy-copy').textContent ?? '';
    expect(privacy).toContain('exception to local-first processing');
    expect(privacy).toContain('entire video file, including audio');
    expect(privacy).toContain('under about 20 MB');
    expect(privacy).toContain('Files API');
    expect(privacy).toContain('Google\'s side for about 48 hours');
    expect(privacy).toContain('model produces the transcript');
    expect(privacy).toContain('tokens per second, independent of resolution');
    expect(privacy).toContain('a few cents per minute');
  });

  it('hides the Gemini privacy warning for local and API-compatible analyzer selections', async () => {
    stubEndpoints({ ...emptyConfig, analyzer_backend: 'local', local_model: 'gemma3:27b' }, [
      makeTier({ tag: 'gemma3:27b', recommended: true }),
    ]);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('whisper-mode-select');
    expect(screen.queryByTestId('gemini-privacy-copy')).toBeNull();
  });

  it('hides the Gemini privacy warning for an OpenAI-compatible API analyzer selection', async () => {
    stubEndpoints(apiProviderConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('api-provider-settings');
    expect(screen.queryByTestId('gemini-privacy-copy')).toBeNull();
  });

  it('offers batch mode only for Gemini and saves the opt-in with honest waiting copy', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    expect(screen.queryByTestId('gemini-batch-switch')).toBeNull();
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    const toggle = await screen.findByTestId('gemini-batch-switch');
    expect(screen.getByText(/up to 24 hours/u)).toBeDefined();
    expect(screen.getByText(/Analyzing a single video is never batched/u)).toBeDefined();

    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'gemini_batch_mode')).toBe(true));
    expect(bodies.find((body) => body.key === 'gemini_batch_mode')?.value).toBe('true');
  });

  it('saves a changed tag language as its own config write', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const tagLanguageSelect = await screen.findByTestId('tag-language-select');
    fireEvent.mouseDown(within(tagLanguageSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Polish' }));
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'tag_language')).toBe(true));
    expect(bodies).toEqual([{ key: 'tag_language', value: 'pl' }]);
  });

  it('writes only output_language when the tag language is left inherited', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push({ key: body.key, value: body.value });
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'folder' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const outputLanguageSelect = await screen.findByTestId('output-language-select');
    fireEvent.mouseDown(within(outputLanguageSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Polish' }));
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'output_language')).toBe(true));
    expect(bodies).toEqual([{ key: 'output_language', value: 'pl' }]);
  });

  it('shows the monthly Gemini budget with this month\'s estimated spend and saves the cap globally', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { folder?: string | undefined; key: string; value: string }[] = [];
    stubEndpoints(emptyConfig, [], undefined, { month: '2026-08', entries: 4, estimatedCostUsd: 1.2345 });
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    expect(screen.queryByTestId('gemini-budget-input')).toBeNull();
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    const budget = await screen.findByTestId('gemini-budget-input');
    expect(screen.getByTestId('settings-analyzer-section').parentElement?.nextElementSibling)
      .toBe(screen.getByTestId('gemini-budget-section'));
    await waitFor(() =>
      expect(screen.getByTestId('gemini-spend-readout').textContent)
        .toBe(en.settingsModal.geminiSpendReadout('2026-08', '$1.2345', 4)));

    fireEvent.change(budget, { target: { value: '25.5' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(bodies.some((body) => body.key === 'gemini_monthly_budget_usd')).toBe(true));
    const saved = bodies.find((body) => body.key === 'gemini_monthly_budget_usd');
    expect(saved?.value).toBe('25.5');
    expect(saved?.folder).toBeUndefined();
  });

  it('hides the empty Gemini spend readout', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    await screen.findByTestId('gemini-budget-input');
    expect(screen.queryByTestId('gemini-spend-readout')).toBeNull();
  });

  it('blocks saving a budget that is not a positive amount', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const backendSelect = await screen.findByTestId('analyzer-backend-select');
    fireEvent.mouseDown(within(backendSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini (native video)' }));

    const budget = await screen.findByTestId('gemini-budget-input');
    fireEvent.change(budget, { target: { value: '0' } });

    await waitFor(() => expect(screen.getByText(en.settingsModal.geminiBudgetInvalid)).toBeDefined());
    expect(screen.getByTestId('settings-save').getAttribute('disabled')).not.toBeNull();

    fireEvent.change(budget, { target: { value: '' } });
    await waitFor(() => expect(screen.getByTestId('settings-save').getAttribute('disabled')).toBeNull());
  });

  it('saves only the changed keys home-scoped and closes on success', async () => {
    const configSetBody = z.object({ key: z.string(), value: z.string() }).strict();
    const bodies: { key: string; value: string }[] = [];
    const unsetCalls: unknown[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
      http.delete('/api/config', async ({ request }) => {
        unsetCalls.push(await request.json());
        return HttpResponse.json({ ok: true, data: { key: 'skip_rename', previousValue: null, scope: 'folder' as const } });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    const toggle = await screen.findByTestId('skip-rename-switch');
    const save = screen.getByTestId('settings-save');
    expect(save.getAttribute('disabled')).not.toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(save.getAttribute('disabled')).toBeNull());

    fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'skip_rename', value: 'true' }]);
    expect(unsetCalls).toEqual([]);
  });

  it('clears a stale folder override for a key it just saved home-scoped', async () => {
    const configSetBody = z.object({ key: z.string(), value: z.string() }).strict();
    const bodies: { key: string; value: string }[] = [];
    const unsetCalls: { folder: string; key: string }[] = [];
    const unsetBody = z.object({ folder: z.string(), key: z.string() });
    stubEndpoints({ ...emptyConfig, output_language: 'auto' });
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
      http.delete('/api/config', async ({ request }) => {
        const body = unsetBody.parse(await request.json());
        unsetCalls.push(body);
        return HttpResponse.json({ ok: true, data: { key: body.key, previousValue: 'auto', scope: 'folder' as const } });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    const outputLanguageSelect = await screen.findByTestId('output-language-select');
    fireEvent.mouseDown(within(outputLanguageSelect).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Polish' }));
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'output_language', value: 'pl' }]);
    expect(unsetCalls).toEqual([{ folder: FOLDER, key: 'output_language' }]);
  });

  it('shows local face grouping copy and saves the opt-in globally', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { folder?: string | undefined; key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    expect(await screen.findByText('Local face grouping (experimental)')).toBeDefined();
    expect(screen.getByText(/face grouping is opt-in/u).textContent).toContain('grouping');
    expect(screen.queryByText(/face recognition/iu)).toBeNull();
    expect(screen.getByTestId('faces-disable-helper').textContent).toBe(en.settingsModal.facesDisableHelper);

    fireEvent.click(screen.getByTestId('faces-enabled-switch'));
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'faces_enabled', value: 'true' }]);
  });

  it('keeps the pair review scope a draft until the modal is saved', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { folder?: string | undefined; key: string; value: string }[] = [];
    stubEndpoints({ ...emptyConfig, faces_enabled: 'true' });
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    expect(await screen.findByText(en.settingsModal.facesPairScopeLabel)).toBeDefined();
    fireEvent.click(screen.getByTestId('settings-faces-pair-scope-wide'));
    expect(bodies).toEqual([]);

    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'faces_pair_scope', value: 'wide' }]);
  });

  it('writes nothing when a picked pair review scope is cancelled', async () => {
    const bodies: unknown[] = [];
    stubEndpoints({ ...emptyConfig, faces_enabled: 'true' });
    server.use(
      http.post('/api/config', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unexpected write' } }, { status: 500 });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByTestId('settings-faces-pair-scope-wide'));
    fireEvent.click(screen.getByTestId('settings-cancel'));

    expect(bodies).toEqual([]);
  });

  it('reflects the persisted pair review scope on mount', async () => {
    stubEndpoints({ ...emptyConfig, faces_enabled: 'true', faces_pair_scope: 'careful' });
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const careful = await screen.findByTestId('settings-faces-pair-scope-careful');
    expect(careful.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('settings-faces-pair-scope-standard').getAttribute('aria-pressed')).toBe('false');
  });

  it('labels the pair review scope group and locks it while face grouping is off', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const group = await screen.findByTestId('settings-faces-pair-scope');
    const labelId = group.getAttribute('aria-labelledby');
    expect(labelId).not.toBeNull();
    expect(document.getElementById(labelId ?? '')?.textContent).toBe(en.settingsModal.facesPairScopeLabel);
    expect(screen.getByTestId('settings-faces-pair-scope-wide').getAttribute('disabled')).not.toBeNull();

    fireEvent.click(screen.getByTestId('faces-enabled-switch'));

    await waitFor(() =>
      expect(screen.getByTestId('settings-faces-pair-scope-wide').getAttribute('disabled')).toBeNull());
  });

  it('offers pet recognition right after the face controls, off by default, and saves it', async () => {
    const bodies: unknown[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: { key: 'pets_enabled', value: 'true', previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
    );
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    const petsSwitch = await screen.findByRole('switch', { name: en.settingsModal.petsEnableLabel });
    expect(petsSwitch.matches(':checked')).toBe(false);
    const section = screen.getByTestId('settings-pets');
    expect(screen.getByTestId('settings-faces').nextElementSibling).toBe(section);
    expect(section.textContent).toContain(en.settingsModal.petsSectionTitle);
    expect(section.textContent).toContain(en.settingsModal.petsHelper);
    expect(screen.getByTestId('pets-disable-helper').textContent).toBe(en.settingsModal.petsDisableHelper);

    petsSwitch.focus();
    await user.keyboard(' ');
    expect(petsSwitch.matches(':checked')).toBe(true);
    expect(bodies).toEqual([]);
    await user.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'pets_enabled', value: 'true' }]);
  });

  it('tells the pack slot whether pets are wanted, as soon as the switch moves', async () => {
    stubEndpoints(emptyConfig);
    renderThemed(
      <SettingsModal
        open
        folder={FOLDER}
        onClose={vi.fn()}
        renderPetModelPack={(petsEnabled) => <p data-testid="pack-slot">{petsEnabled ? 'wanted' : 'not wanted'}</p>}
      />,
    );

    expect((await screen.findByTestId('pack-slot')).textContent).toBe('not wanted');
    fireEvent.click(screen.getByRole('switch', { name: en.settingsModal.petsEnableLabel }));
    expect(screen.getByTestId('pack-slot').textContent).toBe('wanted');
    expect(screen.getByTestId('settings-pets').contains(screen.getByTestId('pack-slot'))).toBe(true);
  });

  it('hides the pet purge while there is no pet data', async () => {
    stubEndpoints({ ...emptyConfig, pets_enabled: 'true' });
    const { queryClient } = renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    await screen.findByTestId('settings-pets');
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole('button', { name: en.settingsModal.petsPurge })).toBeNull();
  });

  it('purges pets with the switch off, only after a confirmation that people stay', async () => {
    stubEndpoints(emptyConfig);
    let observations = 4;
    const purges: unknown[] = [];
    server.use(
      http.get('/api/pets/status', () => HttpResponse.json({ ok: true, data: petsStatus({ observationCount: observations }) })),
      http.post('/api/pets/purge', async ({ request }) => {
        purges.push(await request.json());
        observations = 0;
        return HttpResponse.json({ ok: true, data: { petsDeleted: 0, observationsDeleted: 4, cropPathsDeleted: 4 } });
      }),
    );
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderThemed(<><SettingsModal open folder={FOLDER} onClose={onClose} /><SavedSnackbar /></>);

    const section = await screen.findByTestId('settings-pets');
    const purge = await within(section).findByTestId('pets-purge');
    expect(purge.textContent).toBe(en.settingsModal.petsPurge);
    await user.click(purge);
    const dialog = await screen.findByTestId('pets-purge-confirm-dialog');
    expect(dialog.textContent).toContain(en.settingsModal.petsPurgeBody);
    expect(en.settingsModal.petsPurgeBody).toContain('People are not affected');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('pets-purge-confirm-dialog')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(purges).toEqual([]);

    await user.click(screen.getByTestId('pets-purge'));
    await user.click(await screen.findByTestId('pets-purge-confirm'));

    await waitFor(() => expect(screen.queryByTestId('pets-purge')).toBeNull());
    expect(purges).toEqual([{ force: true }]);
    expect(await screen.findByText(en.settingsModal.petsPurged)).toBeDefined();
    expect(screen.getByTestId('settings-modal')).toBeDefined();
  });

  it('keeps the purge dialog open with the reason when it fails', async () => {
    stubEndpoints(emptyConfig);
    server.use(
      http.get('/api/pets/status', () => HttpResponse.json({ ok: true, data: petsStatus({ petCount: 1, observationCount: 4 }) })),
      http.post('/api/pets/purge', () => HttpResponse.json(
        { ok: false, error: { code: 'internal', message: 'disk full' } },
        { status: 500 },
      )),
    );
    const user = userEvent.setup();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const section = await screen.findByTestId('settings-pets');
    const purge = await within(section).findByTestId('pets-purge');
    expect(purge.textContent).toBe(en.settingsModal.petsPurge);
    await user.click(purge);
    await user.click(await screen.findByTestId('pets-purge-confirm'));

    expect((await screen.findByTestId('pets-purge-confirm-error')).textContent).toBe(`${en.settingsModal.petsPurgeFailed}: disk full`);
  });

  it('names the pet controls in natural Polish', () => {
    expect(pl.settingsModal.petsSectionTitle).toBe('Rozpoznawanie zwierząt');
    expect(pl.settingsModal.petsPurge).toBe('Usuń wszystkie dane o zwierzętach');
  });

  it('saves the UI language globally so the switch applies and persists', async () => {
    const configSetBody = z.object({ folder: z.string().optional(), key: z.string(), value: z.string() });
    const bodies: { folder?: string | undefined; key: string; value: string }[] = [];
    stubEndpoints(emptyConfig);
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = configSetBody.parse(await request.json());
        bodies.push(body);
        return HttpResponse.json({
          ok: true,
          data: { key: body.key, value: body.value, previousValue: null, scope: 'home' as const, ignoredFolderValue: null },
        });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    const uiSelect = await screen.findByTestId('ui-language-select');
    fireEvent.mouseDown(within(uiSelect).getByRole('combobox'));
    const listbox = await screen.findByRole('listbox');
    fireEvent.click(within(listbox).getByText('Polish'));

    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(bodies).toEqual([{ key: 'ui_language', value: 'pl' }]);
  });

  it('warns when the selected local model is unsupported', async () => {
    stubEndpoints({ ...emptyConfig, analyzer_backend: 'local', local_model: 'gemma3:27b' }, [
      makeTier({ tag: 'gemma3:27b', supportLevel: 'insufficient-ram', installed: false }),
    ]);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByTestId('local-model-unsupported-hint')).toBeDefined();
  });

  it('hints when a supported local model is not yet installed', async () => {
    stubEndpoints({ ...emptyConfig, analyzer_backend: 'local', local_model: 'gemma3:12b' }, [
      makeTier({ tag: 'gemma3:12b', supportLevel: 'ok', installed: false }),
    ]);
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    expect(await screen.findByTestId('local-model-missing-hint')).toBeDefined();
  });

  it('shows the mandatory API charge notice and stores password input separately', async () => {
    const credentialBodies: unknown[] = [];
    stubEndpoints({
      ...emptyConfig,
      analyzer_provider: JSON.stringify({
        family: 'api',
        providerId: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKeyRef: 'openrouter',
        model: 'vision-model',
        maxImageDetail: 'auto',
      }),
    });
    server.use(
      http.post('/api/credentials', async ({ request }) => {
        const body = await request.json();
        credentialBodies.push(body);
        return HttpResponse.json({ ok: true, data: { providerId: 'openrouter', stored: true, backend: { backend: 'keychain', reason: 'ok' } } });
      }),
    );
    const onClose = vi.fn();
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    expect(await screen.findByText('Usage will be charged by your API provider.')).toBeDefined();
    const credential = screen.getByLabelText('API credential');
    expect(credential.getAttribute('type')).toBe('password');
    fireEvent.change(credential, { target: { value: 'secret-from-ui' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(credentialBodies).toEqual([{ providerId: 'openrouter', credential: 'secret-from-ui' }]);
  });

  it('keeps the credential storage location visible after settings refresh', async () => {
    stubEndpoints(apiProviderConfig);
    server.use(
      http.post('/api/credentials', () => HttpResponse.json({
        ok: true,
        data: {
          providerId: 'openai',
          stored: true,
          backend: { backend: 'file', reason: 'unsupported' },
        },
      })),
    );
    renderThemed(
      <>
        <SettingsModal open folder={FOLDER} onClose={vi.fn()} />
        <SavedSnackbar />
      </>,
    );

    fireEvent.change(await screen.findByLabelText('API credential'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    expect(await screen.findByText(en.credentials.savedFile)).toBeDefined();
    expect(screen.getByTestId('saved-snackbar').textContent).toContain(en.credentials.savedFile);
  });

  it('derives the API credential slot when the endpoint changes', async () => {
    const credentialBodies: unknown[] = [];
    stubEndpoints({
      ...emptyConfig,
      analyzer_provider: JSON.stringify({
        family: 'api',
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKeyRef: 'openai',
        model: 'vision-model',
        maxImageDetail: 'auto',
      }),
    });
    server.use(
      http.post('/api/config', async ({ request }) => {
        const body = z.object({ key: z.string(), value: z.string() }).parse(await request.json());
        return HttpResponse.json({ ok: true, data: { ...body, previousValue: null, scope: 'home', ignoredFolderValue: null } });
      }),
      http.delete('/api/config', async ({ request }) => {
        const body = z.object({ folder: z.string(), key: z.string() }).parse(await request.json());
        return HttpResponse.json({ ok: true, data: { key: body.key, previousValue: null, scope: 'folder' } });
      }),
      http.post('/api/credentials', async ({ request }) => {
        const body = await request.json();
        credentialBodies.push(body);
        return HttpResponse.json({ ok: true, data: { providerId: 'openrouter.ai', stored: true, backend: { backend: 'keychain', reason: 'ok' } } });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    fireEvent.change(await screen.findByLabelText('Base URL'), {
      target: { value: 'https://openrouter.ai/api/v1' },
    });
    fireEvent.change(screen.getByLabelText('API credential'), { target: { value: 'router-secret' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(credentialBodies).toEqual([
      { providerId: 'openrouter.ai', credential: 'router-secret' },
    ]));
  });

  it('forgets the analyzer credential and reports the backends that were cleared', async () => {
    const deleteBodies: unknown[] = [];
    stubEndpoints(apiProviderConfig);
    server.use(
      http.delete('/api/credentials', async ({ request }) => {
        deleteBodies.push(await request.json());
        return HttpResponse.json({
          ok: true,
          data: { providerId: 'openai', cleared: ['file'], retained: ['keychain'] },
        });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByTestId('forget-credential-button'));

    await waitFor(() => expect(deleteBodies).toEqual([{ providerId: 'openai' }]));
    expect((await screen.findByTestId('forget-credential-result')).textContent).toBe(
      `${en.credentials.clearedFile} ${en.credentials.keychainRetained}`,
    );
  });

  it('keeps the modal open on a partial forget so the retained keychain is readable', async () => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    stubEndpoints(apiProviderConfig);
    server.use(
      http.delete('/api/credentials', () =>
        HttpResponse.json({ ok: true, data: { providerId: 'openai', cleared: [], retained: ['keychain'] } })),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} onSaved={onSaved} />);

    fireEvent.click(await screen.findByTestId('forget-credential-button'));

    const result = await screen.findByTestId('forget-credential-result');
    expect(result.textContent).toBe(en.credentials.keychainRetained);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(result.getAttribute('data-severity')).toBe('warning');
  });

  it('confirms a complete forget in place instead of closing the modal', async () => {
    const onClose = vi.fn();
    stubEndpoints(apiProviderConfig);
    server.use(
      http.delete('/api/credentials', () =>
        HttpResponse.json({
          ok: true,
          data: { providerId: 'openai', cleared: ['keychain', 'file'], retained: [] },
        })),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={onClose} />);

    fireEvent.click(await screen.findByTestId('forget-credential-button'));

    const result = await screen.findByTestId('forget-credential-result');
    expect(result.textContent).toBe(en.credentials.clearedBoth);
    expect(onClose).not.toHaveBeenCalled();
    expect(result.getAttribute('data-severity')).toBe('success');
  });

  it('says what a stalled save is waiting for instead of freezing on Saving…', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubEndpoints(apiProviderConfig);
    server.use(http.post('/api/credentials', () => new Promise(() => undefined)));
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    fireEvent.change(await screen.findByLabelText('API credential'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(screen.getByTestId('settings-save').textContent).toBe(en.settingsModal.saving));
    expect(screen.queryByTestId('settings-saving-hint')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_SAVE_HINT_MS);
    });
    expect(screen.getByTestId('settings-saving-hint').textContent).toBe(en.settingsModal.savingKeychainHint);
    vi.useRealTimers();
  });

  it('stores an OpenAI credential for API transcription', async () => {
    const credentialBodies: unknown[] = [];
    stubEndpoints({ ...emptyConfig, whisper_mode: 'api' });
    server.use(
      http.post('/api/credentials', async ({ request }) => {
        const body = await request.json();
        credentialBodies.push(body);
        return HttpResponse.json({ ok: true, data: { providerId: 'openai', stored: true, backend: { backend: 'keychain', reason: 'ok' } } });
      }),
    );
    renderThemed(<SettingsModal open folder={FOLDER} onClose={vi.fn()} />);

    const credential = await screen.findByLabelText('OpenAI Whisper API key');
    expect(credential.getAttribute('type')).toBe('password');
    fireEvent.change(credential, { target: { value: 'whisper-secret' } });
    fireEvent.click(screen.getByTestId('settings-save'));

    await waitFor(() => expect(credentialBodies).toEqual([
      { providerId: 'openai', credential: 'whisper-secret' },
    ]));
  });
});

describe('credentialDeletionMessage', () => {
  it('says only that the keychain kept the key when nothing was cleared', () => {
    expect(credentialDeletionMessage(en, { cleared: [], retained: ['keychain'] })).toBe(
      en.credentials.keychainRetained,
    );
  });

  it('says nothing was stored when both lists are empty', () => {
    expect(credentialDeletionMessage(en, { cleared: [], retained: [] })).toBe(en.credentials.notStored);
  });

  it('names both backends when both were cleared', () => {
    expect(credentialDeletionMessage(en, { cleared: ['keychain', 'file'], retained: [] })).toBe(
      en.credentials.clearedBoth,
    );
  });

  it('names the keychain alone when only it was cleared', () => {
    expect(credentialDeletionMessage(en, { cleared: ['keychain'], retained: [] })).toBe(
      en.credentials.clearedKeychain,
    );
  });

  it('says nothing was removed when an unreadable entry was all there was', () => {
    expect(credentialDeletionMessage(en, {
      cleared: [],
      retained: ['file'],
      unreadableEntry: '/home/u/.ai-video-cataloger/credentials.json',
    })).toBe(en.credentials.entryUnreadable);
  });

  it('still names the keychain when an unreadable entry was all that could be read', () => {
    expect(credentialDeletionMessage(en, {
      cleared: [],
      retained: ['keychain'],
      unreadableEntry: '/home/u/.ai-video-cataloger/credentials.json',
    })).toBe(`${en.credentials.entryUnreadable} ${en.credentials.keychainRetained}`);
  });

  it('names the backend it did clear alongside the entry it had to leave', () => {
    expect(credentialDeletionMessage(en, {
      cleared: ['keychain'],
      retained: ['file'],
      unreadableEntry: '/home/u/.ai-video-cataloger/credentials.json',
    })).toBe(`${en.credentials.clearedKeychain} ${en.credentials.entryUnreadableRetained}`);
  });

  it('still warns about the keychain when an unreadable entry joins a retained keychain', () => {
    expect(credentialDeletionMessage(en, {
      cleared: ['file'],
      retained: ['keychain'],
      unreadableEntry: '/home/u/.ai-video-cataloger/credentials.json',
    })).toBe(
      `${en.credentials.clearedFile} ${en.credentials.keychainRetained} ${en.credentials.entryUnreadableRetained}`,
    );
  });
});
