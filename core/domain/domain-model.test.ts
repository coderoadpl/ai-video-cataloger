import { describe, expect, it } from 'vitest';

import {
  ANALYZER_PROVIDER_IDS,
  ANALYZER_PROVIDERS,
  CONFIG_DEFAULTS,
  ERROR_CODES,
  LOCAL_AI_HARDWARE_TIERS,
  VIDEO_STATUSES,
  WHISPER_MODEL_NAMES,
  WHISPER_MODELS,
  configSchema,
  derivedFolderId,
  isDerivedFolderId,
  getLocalAiSupportLevel,
  analyzerProviderConfigSchema,
  builtInAnalyzerProvider,
  isModelValidForHarness,
  videoStatusSchema,
} from './index.js';

describe('domain taxonomy', () => {
  it('contains the closed US-201 error code union', () => {
    expect(ERROR_CODES).toEqual([
      'validation',
      'not_found',
      'variant_not_found',
      'conflict',
      'file_not_found',
      'invalid_file_type',
      'not_a_file',
      'missing_api_key',
      'provider_auth_failed',
      'rate_limited',
      'provider_error',
      'prerequisites_failed',
      'invalid_model',
      'model_not_found',
      'confirmation_required',
      'force_required',
      'download_error',
      'delete_error',
      'video_not_found',
      'reset_failed',
      'unknown_config_key',
      'invalid_config_value',
      'folder_not_found',
      'not_a_directory',
      'read_error',
      'nested_databases_found',
      'drive_root_empty',
      'drive_run_aborted',
      'target_read_only',
      'target_offline',
      'library_trash_incomplete',
      'thumbnail_error',
      'processing_error',
      'analysis_parse_failed',
      'model_not_installed',
      'ollama_unavailable',
      'hw_requirements_not_met',
      'faces_disabled',
      'pets_disabled',
      'snapshot_incompatible',
      'catalog_locked',
      'keychain_unavailable',
      'backup_disabled',
      'backup_auth_required',
      'backup_destination_error',
      'backup_quota_exceeded',
      'backup_encryption_failed',
      'backup_integrity_failed',
      'restore_incomplete',
      'restore_refused',
      'recovery_key_required',
      'recovery_key_mismatch',
      'recovery_key_conflict',
      'unavailable',
      'internal',
    ]);
  });

  it('keeps not_tracked out of domain video statuses', () => {
    expect(VIDEO_STATUSES).toEqual([
      'pending',
      'frames_extracted',
      'audio_extracted',
      'transcribed',
      'analyzed',
      'completed',
      'error',
    ]);
    expect(videoStatusSchema.safeParse('not_tracked').success).toBe(false);
  });
});

describe('config schema', () => {
  it('applies INV defaults', () => {
    expect(CONFIG_DEFAULTS).toEqual({
      whisper_binary_path: '',
      whisper_model: 'base',
      whisper_language: 'auto',
      whisper_mode: 'local',
      whisper_api_base_url: 'https://api.openai.com/v1',
      whisper_api_model: 'whisper-1',
      frames: 3,
      frames_mode: 'fixed',
      frames_rate: { interval_seconds: 30, min: 3, max: 24 },
      timeout: 120,
      skip_rename: false,
      analyzer_backend: 'claude',
      local_model: 'gemma3:12b',
      analyzer_provider: {
        family: 'harness',
        providerId: 'claude-code',
        command: 'claude',
        argsTemplate: ['--add-dir', '{videoDir}', '-p', '{prompt}'],
        promptStyle: 'file-urls',
      },
      faces_enabled: false,
      pets_enabled: false,
      faces_pair_scope: 'standard',
      gemini_batch_mode: false,
      gemini_monthly_budget_usd: null,
      output_language: 'auto',
      tag_language: 'auto',
      ui_language: 'en',
      backup_enabled: false,
      backup_provider: 'google_oauth',
      backup_include_optional: false,
      backup_keep_last: 7,
      backup_keep_weekly: 8,
      backup_folder_id: '',
      backup_shared_drive_id: '',
      backup_service_account_fingerprint: '',
      backup_account_email: '',
    });
  });

  it('normalizes persisted number and boolean strings', () => {
    expect(configSchema.parse({ frames: '10', timeout: '30', skip_rename: 'yes' })).toMatchObject({
      frames: 10,
      timeout: 30,
      skip_rename: true,
    });
    expect(configSchema.parse({ skip_rename: '0' }).skip_rename).toBe(false);
  });

  it('rejects config validation edges outside INV ranges and values', () => {
    expect(configSchema.safeParse({ frames: 0 }).success).toBe(false);
    expect(configSchema.safeParse({ frames: 11 }).success).toBe(false);
    expect(configSchema.safeParse({ timeout: 29 }).success).toBe(false);
    expect(configSchema.safeParse({ timeout: 601 }).success).toBe(false);
    expect(configSchema.safeParse({ whisper_model: 'large' }).success).toBe(false);
    expect(configSchema.safeParse({ whisper_mode: 'none' }).success).toBe(false);
    expect(configSchema.safeParse({ analyzer_backend: 'remote' }).success).toBe(false);
    expect(configSchema.safeParse({ skip_rename: 'maybe' }).success).toBe(false);
  });

  it('accepts auto, known, and BCP-47-like output languages', () => {
    expect(configSchema.parse({}).output_language).toBe('auto');
    for (const value of ['auto', 'en', 'pl', 'pt-BR', 'zh-Hant']) {
      expect(configSchema.parse({ output_language: value }).output_language).toBe(value);
    }
  });

  it('accepts auto, known, and BCP-47-like whisper languages', () => {
    expect(configSchema.parse({}).whisper_language).toBe('auto');
    for (const value of ['auto', 'en', 'pl', 'pt-BR', 'zh-Hant']) {
      expect(configSchema.parse({ whisper_language: value }).whisper_language).toBe(value);
    }
  });

  it('rejects malformed output languages', () => {
    for (const value of ['english', '', 'e', 'EN', 'pl_PL', 'p-l', '123']) {
      expect(configSchema.safeParse({ output_language: value }).success).toBe(false);
    }
  });

  it('accepts the output-language value domain for tag_language and inherits when unset', () => {
    expect(configSchema.parse({ output_language: 'pl' }).tag_language).toBe('pl');
    for (const value of ['auto', 'en', 'pl', 'pt-BR', 'zh-Hant']) {
      expect(configSchema.parse({ tag_language: value }).tag_language).toBe(value);
    }
    for (const value of ['english', '', 'EN', 'pl_PL']) {
      expect(configSchema.safeParse({ tag_language: value }).success).toBe(false);
    }
  });
});

describe('analyzer provider schema', () => {
  it.each([
    {
      family: 'api',
      providerId: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKeyRef: 'openrouter-main',
      model: 'openai/gpt-4.1-mini',
      maxImageDetail: 'high',
      pricePerMTokensInput: 2.5,
      pricePerMTokensOutput: 10,
    },
    {
      family: 'harness',
      providerId: 'custom-agent',
      command: '/opt/bin/custom-agent',
      argsTemplate: ['run', '{prompt}', '--directory', '{videoDir}'],
      promptStyle: 'dir-access',
      model: 'custom-model',
      reasoningEffort: 'medium',
    },
    {
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
    },
  ])('round-trips a closed $family provider config', (provider) => {
    expect(analyzerProviderConfigSchema.parse(provider)).toEqual(provider);
  });

  it('rejects fields from another family and unsupported harness placeholders', () => {
    expect(analyzerProviderConfigSchema.safeParse({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:12b',
      apiKeyRef: 'must-not-cross-families',
    }).success).toBe(false);
    expect(analyzerProviderConfigSchema.safeParse({
      family: 'harness',
      providerId: 'custom',
      command: 'agent',
      argsTemplate: ['{query}'],
      promptStyle: 'file-urls',
    }).success).toBe(false);
  });

  it('defaults API providers to the OpenAI-compatible v1 base URL', () => {
    const provider = analyzerProviderConfigSchema.parse({
      family: 'api',
      providerId: 'openai',
      apiKeyRef: 'openai',
      model: 'vision-model',
      maxImageDetail: 'auto',
    });

    expect(provider).toMatchObject({ baseUrl: 'https://api.openai.com/v1' });
  });

  it('maps legacy analyzer aliases to canonical provider configs', () => {
    expect(configSchema.parse({ analyzer_backend: 'claude' }).analyzer_provider).toMatchObject({
      family: 'harness',
      providerId: 'claude-code',
    });
    expect(configSchema.parse({ analyzer_backend: 'local', local_model: 'gemma3:27b' }).analyzer_provider).toEqual({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:27b',
    });
  });
});

describe('built-in analyzer providers', () => {
  it('keeps the selectable provider id union in step with the descriptor catalog', () => {
    expect([...ANALYZER_PROVIDER_IDS]).toEqual(ANALYZER_PROVIDERS.map((provider) => provider.providerId));
  });

  it('builds a valid provider config for every selectable id', () => {
    for (const providerId of ANALYZER_PROVIDER_IDS) {
      const provider = builtInAnalyzerProvider(providerId);
      expect(analyzerProviderConfigSchema.safeParse(provider).success).toBe(true);
      expect(provider?.providerId).toBe(providerId);
    }
  });

  it('carries the harness command contract and the requested local model tag', () => {
    expect(builtInAnalyzerProvider('codex')).toEqual({
      family: 'harness',
      providerId: 'codex',
      command: 'codex',
      argsTemplate: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--cd', '{videoDir}', '{prompt}'],
      promptStyle: 'dir-access',
    });
    expect(builtInAnalyzerProvider('local', 'gemma3:4b')).toEqual({
      family: 'local',
      providerId: 'local',
      modelTag: 'gemma3:4b',
    });
    expect(builtInAnalyzerProvider('not-a-provider')).toBeNull();
  });
});

describe('derivedFolderId', () => {
  it('is form-independent between NFC and NFD of the same folder name', () => {
    const nfc = '/Volumes/video_lib/Å-ring';
    const nfd = '/Volumes/video_lib/Å-ring';
    expect(nfc).not.toBe(nfd);
    expect(derivedFolderId(nfd)).toBe(derivedFolderId(nfc));
  });
});

describe('isDerivedFolderId', () => {
  it('tells a path-derived id from a marker UUID', () => {
    expect(isDerivedFolderId(derivedFolderId('/Volumes/test-drive/a'))).toBe(true);
    expect(isDerivedFolderId('8d3f2c1e-5b6a-4c7d-9e8f-0a1b2c3d4e5f')).toBe(false);
    expect(isDerivedFolderId('path-xyz')).toBe(false);
  });
});

describe('model catalogs', () => {
  it('contains the INV whisper model catalog', () => {
    expect(WHISPER_MODEL_NAMES).toEqual(['tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo']);
    expect(WHISPER_MODELS).toEqual({
      tiny: { name: 'tiny', size: '75MB', sizeMb: 75 },
      base: { name: 'base', size: '142MB', sizeMb: 142 },
      small: { name: 'small', size: '466MB', sizeMb: 466 },
      medium: { name: 'medium', size: '1.5GB', sizeMb: 1536 },
      'large-v3': { name: 'large-v3', size: '3.1GB', sizeMb: 3174 },
      'large-v3-turbo': { name: 'large-v3-turbo', size: '1.6GB', sizeMb: 1549 },
    });
  });

  it('accepts curated and genuinely custom harness models but rejects cross-provider ids', () => {
    expect(isModelValidForHarness('codex', 'gpt-5.5')).toBe(true);
    expect(isModelValidForHarness('claude-code', 'claude-fable-5')).toBe(true);
    expect(isModelValidForHarness('codex', 'gpt-5-codex')).toBe(true);
    expect(isModelValidForHarness('cursor-agent', 'cursor-large-high')).toBe(true);
    expect(isModelValidForHarness('codex', 'claude-fable-5')).toBe(false);
    expect(isModelValidForHarness('claude-code', 'gpt-5.6-sol')).toBe(false);
  });

  it('evaluates local AI support as Apple-Silicon-only with RAM thresholds', () => {
    const standardTier = LOCAL_AI_HARDWARE_TIERS['gemma3:12b'];
    expect(getLocalAiSupportLevel(standardTier, { platform: 'darwin', arch: 'arm64', ramGb: 16 })).toBe(
      'ok',
    );
    expect(getLocalAiSupportLevel(standardTier, { platform: 'darwin', arch: 'arm64', ramGb: 8 })).toBe(
      'insufficient-ram',
    );
    expect(getLocalAiSupportLevel(standardTier, { platform: 'darwin', arch: 'x64', ramGb: 64 })).toBe(
      'unsupported-platform',
    );
    expect(getLocalAiSupportLevel(standardTier, { platform: 'linux', arch: 'arm64', ramGb: 64 })).toBe(
      'unsupported-platform',
    );
  });
});
