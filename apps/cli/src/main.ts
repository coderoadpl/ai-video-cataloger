import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';

import { Command, InvalidArgumentError } from 'commander';

import { createApiClient, type ApiClient } from '@core/client/index.js';
import {
  EXIT_CODE_BY_ERROR_CODE,
  SEARCH_SORTS,
  backupRestoreOutputSchema,
  facesPairsDecideInputSchema,
  facesPairsInputSchema,
  gpsBackfillSummarySchema,
  libraryTrashSummaryOfDetails,
  libraryTrashSummarySchema,
  thumbnailsSummarySchema,
} from '@core/contract/index.js';
import {
  ANALYZER_PROVIDER_IDS,
  CONFIG_KEYS,
  DEFAULT_FRAME_RATE,
  HARNESS_REASONING_EFFORTS,
  WHISPER_MODEL_NAMES,
  apiCostSignal,
  analyzerProviderConfigSchema,
  builtInAnalyzerProvider,
  estimateApiTokens,
  appError,
  configKeySchema,
  configValueSchema,
  CREDENTIALS_BACKEND_LABELS,
  err,
  frameRateSchema,
  frameSamplingModeSchema,
  ok,
  remoteBackupSchema,
  whisperLanguageSchema,
  type AnalyzerProviderConfig,
  type AnalyzerProviderId,
  type AppError,
  type BackupTier,
  type FrameRate,
  type FrameSamplingMode,
  type LibrarySelectionScope,
  type Result,
  type WhisperLanguage,
  type WhisperModelName,
} from '@core/domain/index.js';
import { createApp } from '@server/src/create-app.js';
import { inMemoryDbRequested } from '@server/src/composition.js';
import packageJson from '../../../package.json' with { type: 'json' };

import {
  emitCompleted,
  emitError,
  emitProgress,
  emitRaw,
  emitFacesBenchmark,
  emitStarted,
  emitWarning,
  isJsonMode,
} from './output.js';
import { credentialDeleteHuman } from './credential-delete-human.js';
import { driveEventLine, isDriveEventStep, type DriveEventStep } from './drive-events.js';
import { driveFacesSummaryLine, drivePetsSummaryLine } from './drive-subject-summary.js';
import { doctorHuman } from './doctor-human.js';
import { readLabelledPairs, runFromOptions } from './faces-benchmark.js';
import {
  photosForgetHuman,
  photosGpsBackfillHuman,
  photosImportLibraHuman,
  photosProcessHuman,
  photosGridThumbsHuman,
  photosProxiesHuman,
  photosSearchHuman,
  photosStatusHuman,
  photosVariantNdjsonRow,
  photosVariantsListHuman,
} from './photos-human.js';
import { waitForJob } from './job-wait.js';
import { createMaskedPrompter, isInteractiveInput, promptMaskedSecret, promptStreams } from './masked-prompt.js';
import { RECOVERY_KEY_ENV, resolveRecoveryKey } from './recovery-key.js';
import { relocateRootHuman, relocateRootIncomplete } from './relocate-root-human.js';
import { timeoutOption, toleranceMinutesOption, maxVisitHoursOption } from './numeric-option.js';
import { runProgram } from './run-program.js';
import {
  artifactsStatusHuman,
  facesIndexHuman,
  facesPeopleHuman,
  facesReclusterHuman,
  facesStatusHuman,
  petArtifactsRemoveHuman,
  petsIndexHuman,
  petsListHuman,
  petsReclusterHuman,
  petsStatusHuman,
} from './subject-human.js';
import {
  executeSetup,
  type SetupAnalyzer,
  type SetupOptions,
  type SetupPrompter,
  type SetupTranscription,
} from './setup.js';

interface JsonOption {
  json?: boolean | undefined;
}

interface ForceJsonOption extends JsonOption {
  force?: boolean | undefined;
}

interface ProcessOptions extends JsonOption {
  frames: number;
  framesMode?: string | undefined;
  framesIntervalSeconds?: string | undefined;
  framesMin?: string | undefined;
  framesMax?: string | undefined;
  skipRename?: boolean | undefined;
  verbose?: boolean | undefined;
  timeout: number;
  whisper: 'local' | 'api' | 'skip';
  whisperModel: string;
  whisperLanguage: WhisperLanguage;
  analyzer?: 'claude' | 'local' | 'api' | undefined;
  provider?: AnalyzerProviderId | undefined;
  localModel?: string | undefined;
  force?: boolean | undefined;
}

interface ProcessDriveOptions extends ProcessOptions {
  keepAwake?: boolean | undefined;
  geminiBatch?: boolean | undefined;
  skipFaces?: boolean | undefined;
  skipPets?: boolean | undefined;
}

interface MaterializeOptions extends JsonOption {
  dryRun?: boolean | undefined;
  keepAwake?: boolean | undefined;
}

interface RelocateRootOptions extends JsonOption {
  from: string;
  to: string;
  media: 'all' | 'video' | 'photo';
  apply?: boolean | undefined;
}

interface FacesReclusterOptions extends JsonOption {
  dryRun?: boolean | undefined;
  reference?: string | undefined;
  labelledPairs?: string | undefined;
  thresholds?: string | undefined;
  strongFractions?: string | undefined;
}

interface AnalyzerSelection {
  analyzer: ProcessOptions['analyzer'];
  provider: ProcessOptions['provider'];
}

interface CliJobProgress {
  step: string;
  percentage?: number | undefined;
  current?: number | undefined;
  total?: number | undefined;
  data?: unknown;
}

interface CredentialOptions extends JsonOption {
  env?: string | undefined;
}

interface SearchOptions extends JsonOption {
  broad?: boolean | undefined;
  limit: number;
  offset: number;
  tag: string[];
  person: string[];
  place?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  hasGps?: boolean | undefined;
  folder?: string | undefined;
  hidden: 'exclude' | 'only' | 'include';
  sort?: 'relevance' | 'captured_desc' | 'captured_asc' | 'name_asc' | undefined;
}

interface LibraryCommandOptions extends JsonOption {
  fingerprint: string[];
  broad?: boolean | undefined;
  tag: string[];
  person: string[];
  place?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  hasGps?: boolean | undefined;
  folder?: string | undefined;
  media: 'all' | 'video' | 'photo';
  hidden: 'exclude' | 'only' | 'include';
  ofPerson?: string | undefined;
  skipShared?: boolean | undefined;
}

interface LibraryTrashOptions extends LibraryCommandOptions {
  dryRun?: boolean | undefined;
  yes?: boolean | undefined;
}

interface VariantConfigOptions extends JsonOption {
  config: string;
}

interface VariantDefaultOptions extends JsonOption {
  config?: string | undefined;
  clear?: boolean | undefined;
}

interface TranslationImportOptions extends JsonOption {
  dryRun?: boolean | undefined;
  select: boolean;
}

interface BackupListOptions extends JsonOption {
  tier?: BackupTier | undefined;
}

interface BackupStatusOptions extends JsonOption {
  testConnection?: boolean | undefined;
}

interface BackupRestoreOptions extends JsonOption {
  recoveryKey?: boolean | undefined;
  yes?: boolean | undefined;
}

type VariantsListOutput = Awaited<ReturnType<ApiClient['listVariants']>> extends Result<infer T, AppError> ? T : never;
type VariantListItem = VariantsListOutput['variants'][number];

const cliWorkingDirectory = process.env.AVC_WORKING_DIRECTORY ?? process.cwd();
const cliHomeDirectory = process.env.AVC_HOME_DIRECTORY ?? homedir();
const cliConfigFolder = path.resolve(cliWorkingDirectory) === path.resolve(cliHomeDirectory)
  ? undefined
  : cliWorkingDirectory;
const inMemoryDepsFactory = inMemoryDbRequested()
  ? (await import('@server/src/test-support/in-memory-deps.js')).createInMemoryDeps
  : undefined;
const app = createApp(
  { workingDirectory: cliWorkingDirectory, homeDirectory: cliHomeDirectory, processName: 'cli' },
  inMemoryDepsFactory,
);
const api = createApiClient({
  baseUrl: '',
  fetchImpl: async (input, init) => app.honoApp.request(input, init),
});

const program = new Command('ai-video-cataloger')
  .description('CLI for video analysis, local Whisper transcription, Claude/local analysis, content-based renaming')
  .version(packageJson.version);

const numberOption = (value: string): number => Number.parseInt(value, 10);
const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.avi', '.mkv', '.webm'] as const;
const whisperOption = (value: string): ProcessOptions['whisper'] => {
  if (value === 'local' || value === 'api' || value === 'skip') return value;
  throw new InvalidArgumentError(`Invalid whisper mode: ${value}. Valid modes: local, api, skip`);
};
const parseWhisperModel = (modelName: string): Result<WhisperModelName, AppError> => {
  for (const model of WHISPER_MODEL_NAMES) {
    if (modelName === model) return { ok: true, value: model };
  }
  return err(appError('invalid_model', `Invalid model: ${modelName}`));
};
const whisperLanguageOption = (value: string): WhisperLanguage => {
  const parsed = whisperLanguageSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new InvalidArgumentError(`Invalid whisper language: ${value}`);
};

const backupTierOption = (value: string): BackupTier => {
  if (value === 'critical' || value === 'optional') return value;
  throw new InvalidArgumentError(`Invalid backup tier: ${value}. Valid tiers: critical, optional`);
};

const analyzerSelection = (options: ProcessOptions): AnalyzerSelection => ({
  analyzer: options.analyzer,
  provider: options.provider,
});

const optionWasPassed = (command: Command, name: string): boolean =>
  command.getOptionValueSource(name) === 'cli';

interface FrameSamplingOverrides {
  framesMode?: FrameSamplingMode;
  framesRate?: FrameRate;
}

const samplingFlags = (name: string, argument: string): Command => program.command(name)
  .argument(argument)
  .option('-f, --frames <number>', 'number of frames', numberOption, 3)
  .option('--frames-mode <fixed|rate>', 'choose a fixed count or sample by video duration')
  .option('--frames-interval-seconds <integer>', 'seconds per frame in rate mode')
  .option('--frames-min <integer>', 'minimum frames in rate mode')
  .option('--frames-max <integer>', 'maximum frames in rate mode');

const decimalInteger = (value: string | undefined): number | undefined =>
  value !== undefined && value.length > 0 && !/[^0-9]/u.test(value) ? Number(value) : undefined;

const frameSamplingOverrides = (
  options: ProcessOptions,
  explicitFrames: boolean,
): Result<FrameSamplingOverrides, AppError> => {
  const mode = frameSamplingModeSchema.optional().safeParse(options.framesMode);
  if (!mode.success) return err(appError('validation', '--frames-mode must be fixed or rate'));
  if (mode.data === 'rate' && explicitFrames) {
    return err(appError('validation', '--frames cannot be combined with --frames-mode rate'));
  }
  const overrides = mode.data === undefined ? {} : { framesMode: mode.data };
  const { framesIntervalSeconds, framesMin, framesMax } = options;
  if (framesIntervalSeconds === undefined && framesMin === undefined && framesMax === undefined) return ok(overrides);
  if (mode.data !== 'rate' || framesIntervalSeconds === undefined || framesMin === undefined || framesMax === undefined) {
    return err(appError('validation', 'Use --frames-interval-seconds, --frames-min and --frames-max together with --frames-mode rate'));
  }
  const profile = frameRateSchema.safeParse({
    interval_seconds: decimalInteger(framesIntervalSeconds),
    min: decimalInteger(framesMin),
    max: decimalInteger(framesMax),
  });
  if (!profile.success) {
    return err(appError('validation', `Invalid rate profile: ${profile.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`));
  }
  return ok({ ...overrides, framesRate: profile.data });
};

const conflictingAnalyzerSelection = (options: ProcessOptions): AppError | null =>
  options.analyzer === undefined || options.provider === undefined
    ? null
    : appError('validation', 'Use either --analyzer or --provider, not both');

const analyzerProviderOption = (value: string): AnalyzerProviderId => {
  for (const providerId of ANALYZER_PROVIDER_IDS) {
    if (value === providerId) return providerId;
  }
  throw new InvalidArgumentError(`Invalid analyzer provider: ${value}. Valid providers: ${ANALYZER_PROVIDER_IDS.join(', ')}`);
};

const analyzerBackendOption = (value: string): NonNullable<ProcessOptions['analyzer']> => {
  if (value === 'claude' || value === 'local' || value === 'api') return value;
  throw new InvalidArgumentError(`Invalid analyzer backend: ${value}. Valid backends: claude, local, api`);
};

const setupAnalyzerOption = (value: string): SetupAnalyzer => {
  if (value === 'local' || value === 'api' || value === 'harness') return value;
  throw new InvalidArgumentError(`Invalid analyzer family: ${value}. Valid families: local, api, harness`);
};

const setupTranscriptionOption = (value: string): SetupTranscription => {
  if (value === 'managed' || value === 'own' || value === 'api' || value === 'skip') return value;
  throw new InvalidArgumentError(`Invalid transcription source: ${value}. Valid sources: managed, own, api, skip`);
};

const setupWhisperModelOption = (value: string): WhisperModelName => {
  const parsed = parseWhisperModel(value);
  if (parsed.ok) return parsed.value;
  throw new InvalidArgumentError(parsed.error.message);
};

const setupHarnessEffortOption = (value: string): SetupOptions['harnessEffort'] => {
  for (const effort of HARNESS_REASONING_EFFORTS) {
    if (value === effort) return effort;
  }
  throw new InvalidArgumentError(`Invalid harness effort: ${value}. Valid efforts: ${HARNESS_REASONING_EFFORTS.join(', ')}`);
};

const nonNegativeNumberOption = (value: string): number => {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  throw new InvalidArgumentError(`Expected a non-negative number: ${value}`);
};

const runSimple = async <T>(
  json: boolean,
  command: string,
  action: () => Promise<Result<T, AppError>>,
  human: (data: T) => string,
  options: {
    raw?: boolean | undefined;
    exitOnData?: ((data: T) => number | null) | undefined;
    startData?: unknown;
  } = {},
): Promise<void> => {
  emitStarted(json, command, options.startData);
  const result = await action();
  if (!result.ok) {
    emitError(json, result.error);
    return;
  }
  if (options.raw === true) emitRaw(json, result.value, '');
  emitCompleted(json, result.value, human(result.value));
  const exitCode = options.exitOnData?.(result.value) ?? null;
  if (exitCode !== null) process.exitCode = exitCode;
};

const waitForJobAndEmit = async (
  json: boolean,
  jobId: string,
  completedHuman: (data: unknown) => string,
  raw = false,
  failedHuman?: ((error: AppError) => string | null) | undefined,
): Promise<void> => {
  await waitForJob(jobId, {
    fetchJob: (id) => api.job({ jobId: id }),
    onProgress: (progress) => emitProgress(json, progressEvent(progress)),
    onCompleted: (data) => {
      if (raw) emitRaw(json, data, '');
      emitCompleted(json, data, completedHuman(data));
    },
    onError: (error) => {
      const human = failedHuman?.(error) ?? null;
      if (!json && human !== null) process.stderr.write(`${human}\n`);
      emitError(json, error, error.details);
    },
  });
};

const waitForDriveJobAndEmit = async (
  json: boolean,
  jobId: string,
  completedHuman: (data: unknown) => string = processDriveHuman,
): Promise<void> => {
  await waitForJob(jobId, {
    fetchJob: (id) => api.job({ jobId: id }),
    onProgress: (progress) => {
      if (isDriveEventStep(progress.step)) {
        emitDriveEvent(json, progress.step, progress.data);
        return;
      }
      emitProgress(json, progressEvent(progress));
    },
    onCompleted: (data) => emitCompleted(json, data, completedHuman(data)),
    onError: (error) => emitError(json, error),
  });
};

program
  .command('setup')
  .description('Configure an analyzer, transcription, and optional managed downloads')
  .option('--analyzer <family>', 'analyzer family: local, api, or harness', setupAnalyzerOption)
  .option('--local-model <tag>', 'local Ollama model tag')
  .option('--api-base-url <url>', 'OpenAI-compatible API base URL')
  .option('--api-model <model>', 'OpenAI-compatible API model')
  .option('--api-key-env <name>', 'environment variable containing the API key')
  .option('--api-input-price <amount>', 'price per 1M input tokens', nonNegativeNumberOption)
  .option('--api-output-price <amount>', 'price per 1M output tokens', nonNegativeNumberOption)
  .option('--harness <providerId>', 'built-in harness: claude-code, codex, or cursor-agent')
  .option('--harness-model <model>', 'model passed to built-in harnesses that support it')
  .option('--harness-effort <effort>', 'reasoning effort: low, medium, high, or xhigh', setupHarnessEffortOption)
  .option('--transcription <source>', 'managed, own, api, or skip', setupTranscriptionOption)
  .option('--whisper-path <path>', 'path to an existing whisper.cpp executable')
  .option('--whisper-model <model>', 'managed Whisper model', setupWhisperModelOption)
  .option('--whisper-api-base-url <url>', 'OpenAI-compatible Whisper API base URL')
  .option('--whisper-api-model <model>', 'OpenAI-compatible Whisper API model')
  .option('--yes', 'accept downloads and run without prompts', false)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (options: SetupOptions) => {
    const json = isJsonMode(options);
    const prompter = options.yes === true || !isInteractiveInput(process.stdin) ? undefined : createSetupPrompter();
    await executeSetup({
      api,
      folder: cliWorkingDirectory,
      options,
      ...(prompter === undefined ? {} : { prompter }),
      environment: process.env,
      output: {
        started: (data) => emitStarted(json, 'setup', data),
        progress: (data) => emitProgress(json, data),
        completed: (data, human) => emitCompleted(json, data, human),
        error: (error) => emitError(json, error),
        write: (message) => {
          if (!json) process.stdout.write(`${message}\n`);
        },
      },
    });
  });

const progressEvent = (progress: CliJobProgress): {
  step: string;
  percentage?: number | undefined;
  current?: number | undefined;
  total?: number | undefined;
  data?: unknown;
} => ({
  step: progress.step,
  ...(progress.percentage === undefined ? {} : { percentage: progress.percentage }),
  ...(progress.current === undefined ? {} : { current: progress.current }),
  ...(progress.total === undefined ? {} : { total: progress.total }),
  ...(progress.data === undefined ? {} : { data: progress.data }),
});

program
  .command('health')
  .option('--json', 'machine-readable JSON output', false)
  .description('App and version status')
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'health', () => api.health(), (data) => `status=${data.status} v${data.version}`);
  });

const models = program.command('models').description('Manage Whisper and local AI models');
const whisperRuntime = models.command('whisper-runtime').description('Manage the whisper.cpp runtime');

whisperRuntime
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'models_whisper_runtime_status',
      () => api.whisperRuntimeStatus(),
      whisperRuntimeStatusHuman,
    );
  });

whisperRuntime
  .command('install')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_whisper_runtime_install');
    const result = await api.installWhisperRuntime();
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, whisperRuntimeInstallHuman);
  });

models
  .command('list')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_list');
    const whisper = await api.modelsWhisper();
    if (!whisper.ok) {
      emitError(json, whisper.error);
      return;
    }
    emitRaw(json, whisper.value, '');
    if (json) {
      emitCompleted(json, whisper.value);
      return;
    }
    const localAi = await api.localAiRequirements();
    if (!localAi.ok) {
      emitError(json, localAi.error);
      return;
    }
    emitCompleted(json, whisper.value, modelsListHuman(whisper.value, localAi.value));
  });

models
  .command('requirements')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'models_requirements', () => api.localAiRequirements(), requirementsHuman, { startData: {} });
  });

models
  .command('pull')
  .argument('<tag>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (tag: string, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_pull', { tag });
    const result = await api.pullLocalAiModel({ tag });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, (data) => installedHuman(data, tag));
  });

models
  .command('rm')
  .argument('<tag>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (tag: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'models_rm', () => api.removeLocalAiModel({ tag }), (data) => `Removed ${data.tag}`);
  });

models
  .command('daemon-stop')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    const result = await api.stopLocalAiDaemon();
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitCompleted(json, result.value, result.value.stopped ? 'Stopped managed Ollama daemon' : 'No managed Ollama daemon running');
  });

models
  .command('use')
  .argument('<model-name>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (modelName: string, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_use', { modelName });
    const model = parseWhisperModel(modelName);
    if (!model.ok) {
      emitError(json, model.error);
      return;
    }
    const result = await api.useWhisperModel({ modelName: model.value });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitRaw(json, result.value, '');
    emitCompleted(json, result.value, `Using Whisper model: ${result.value.model}`);
  });

models
  .command('download')
  .argument('<model-name>')
  .option('--force', 'download even if already present', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (modelName: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_download', { modelName, force: options.force === true });
    const model = parseWhisperModel(modelName);
    if (!model.ok) {
      emitError(json, model.error);
      return;
    }
    const result = await api.downloadWhisperModel({ modelName: model.value, force: options.force === true });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, (data) => downloadedHuman(data, model.value), true);
  });

models
  .command('delete')
  .argument('<model-name>')
  .option('--force', 'delete without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (modelName: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_delete', { modelName, force: options.force === true });
    const model = parseWhisperModel(modelName);
    if (!model.ok) {
      emitError(json, model.error);
      return;
    }
    if (!json && options.force !== true) {
      emitCompleted(json, { model: model.value, deleted: false }, 'Deletion requires --force flag');
      return;
    }
    const result = await api.deleteWhisperModel({ modelName: model.value, force: options.force === true });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitCompleted(json, result.value, result.value.deleted ? `Deleted ${result.value.model}` : `Skipped ${result.value.model}`);
  });

const modelsFaces = models.command('faces').description('Manage the face detection and recognition models');

modelsFaces
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'models_faces_status', () => api.faceArtifactsStatus(), (data) => artifactsStatusHuman('Face models', data), { raw: true });
  });

modelsFaces
  .command('install')
  .option('--force', 'download even if already present', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_faces_install', { force: options.force === true });
    const result = await api.installFaceArtifacts({ force: options.force === true });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, () => 'Face models installed', true);
  });

const modelsPets = models.command('pets').description('Manage the pet detection and recognition models');

modelsPets
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'models_pets_status', () => api.petArtifactsStatus(), (data) => artifactsStatusHuman('Pet models', data), { raw: true });
  });

modelsPets
  .command('install')
  .option('--force', 'download even if already present', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'models_pets_install', { force: options.force === true });
    const result = await api.installPetArtifacts({ force: options.force === true });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, () => 'Pet models installed', true);
  });

modelsPets
  .command('remove')
  .option('--force', 'delete the downloaded models without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    const force = options.force === true;
    await runSimple(
      isJsonMode(options),
      'models_pets_remove',
      () => api.removePetArtifacts({ force }),
      petArtifactsRemoveHuman,
      { raw: true, startData: { force } },
    );
  });

program
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'status', () => api.status({ folder: cliWorkingDirectory }), statusHuman, { raw: true });
  });

const backup = program
  .command('backup')
  .description('Encrypted catalog backup commands');

backup
  .command('list')
  .description('List remote backups')
  .option('--tier <tier>', 'backup tier: critical or optional', backupTierOption)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (options: BackupListOptions) => {
    const json = isJsonMode(options);
    emitStarted(json, 'backup_list', { tier: options.tier ?? null });
    const result = await api.backupList({ tier: options.tier ?? null });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitCompleted(json, result.value.backups, backupListHuman(result.value.backups));
  });

backup
  .command('now')
  .description('Run a backup immediately')
  .option('--tier <tier>', 'backup tier: critical or optional', backupTierOption)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (options: BackupListOptions) => {
    const json = isJsonMode(options);
    emitStarted(json, 'backup_now', { tier: options.tier ?? 'critical' });
    const result = await api.backupRun({ tier: options.tier ?? 'critical' });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, backupRunHuman);
  });

backup
  .command('status')
  .description('Show backup status, retention and the connected destination')
  .option('--test-connection', 'also run a destination connection test', false)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (options: BackupStatusOptions) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'backup_status',
      () => api.backupStatus({ testConnection: options.testConnection === true }),
      backupStatusHuman,
    );
  });

backup
  .command('restore')
  .description('Restore a remote backup')
  .argument('<remoteId>', 'remote backup id from backup list')
  .option('--recovery-key', `read the recovery key from ${RECOVERY_KEY_ENV} or a terminal prompt`, false)
  .option('--yes', 'confirm overwrite and run restore', false)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (remoteId: string, options: BackupRestoreOptions) => {
    const json = isJsonMode(options);
    emitStarted(json, 'backup_restore', { remoteId });
    if (options.yes !== true) {
      const listed = await api.backupList({});
      if (!listed.ok) {
        emitError(json, listed.error);
        return;
      }
      const remote = listed.value.backups.find((backupItem) => backupItem.remoteId === remoteId);
      if (remote === undefined) {
        emitError(json, appError('not_found', 'Remote backup not found'));
        return;
      }
      if (!json) process.stdout.write(backupRestoreConfirmationHuman(remote));
      emitError(json, appError('confirmation_required', 'Restore requires --yes'), {
        tier: remote.tier,
        date: remote.createdAt,
        size: remote.sizeBytes,
      });
      return;
    }
    const recoveryKey = await resolveRecoveryKey({
      requested: options.recoveryKey === true,
      env: process.env[RECOVERY_KEY_ENV],
      interactive: isInteractiveInput(promptStreams().input),
      prompt: () => promptMaskedSecret(promptStreams(), 'Backup recovery key: '),
    });
    if (!recoveryKey.ok) {
      emitError(json, recoveryKey.error);
      return;
    }
    const result = await api.backupRestore({
      remoteId,
      ...(recoveryKey.value === undefined ? {} : { recoveryKey: recoveryKey.value }),
    });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, backupRestoreHuman);
  });

program
  .command('reset')
  .argument('[filename]')
  .option('--force', 'reset without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (filename: string | undefined, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    const force = options.force === true;
    if (filename === undefined) {
      emitStarted(json, 'reset_all');
      let result = await api.resetAll({ folder: cliWorkingDirectory, force });
      if (!json && !force && !result.ok && result.error.code === 'force_required') {
        const confirmed = await confirmReset('Are you sure you want to clear all video records?');
        if (!confirmed) {
          emitCompleted(false, undefined, 'Reset cancelled.');
          return;
        }
        result = await api.resetAll({ folder: cliWorkingDirectory, force: true });
      }
      if (!result.ok) {
        emitError(json, result.error);
        return;
      }
      emitRaw(json, result.value, '');
      emitCompleted(json, result.value, resetHuman(result.value));
      return;
    }
    emitStarted(json, 'reset_single', { filename });
    let result = await api.resetSingle({ folder: cliWorkingDirectory, filename, force });
    if (!json && !force && !result.ok && result.error.code === 'force_required') {
      const confirmed = await confirmReset(`Reset "${filename}" to pending status?`);
      if (!confirmed) {
        emitCompleted(false, undefined, 'Reset cancelled.');
        return;
      }
      result = await api.resetSingle({ folder: cliWorkingDirectory, filename, force: true });
    }
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitRaw(json, result.value, '');
    emitCompleted(json, result.value, `Reset ${filename}`);
  });

samplingFlags('process', '<path>')
  .option('-s, --skip-rename', 'skip renaming', false)
  .option('-v, --verbose', 'verbose output', false)
  .option('-t, --timeout <seconds>', 'analysis timeout', timeoutOption, 120)
  .option('-w, --whisper <mode>', 'whisper mode', whisperOption, 'local')
  .option('--whisper-model <model>', 'whisper model', 'base')
  .option('--whisper-language <language>', 'whisper transcription language', whisperLanguageOption, 'auto')
  .option('--analyzer <backend>', 'analyzer backend: claude, local, or api', analyzerBackendOption)
  .option(
    '--provider <id>',
    `analyzer provider id: ${ANALYZER_PROVIDER_IDS.join(', ')}`,
    analyzerProviderOption,
  )
  .option('--local-model <tag>', 'local AI model')
  .option(
    '--force',
    'bypass only the global-index skip; does not re-analyze completed folder-catalog files (use reset or reset-single)',
    false,
  )
  .option('--json', 'machine-readable JSON output', false)
  .action(async (videoPath: string, options: ProcessOptions, command: Command) => {
    const json = isJsonMode(options);
    const conflict = conflictingAnalyzerSelection(options);
    if (conflict !== null) {
      emitError(json, conflict);
      return;
    }
    const validatedPath = await validateProcessPath(videoPath);
    if (!validatedPath.ok) {
      emitError(json, validatedPath.error, validatedPath.data);
      return;
    }
    const explicitFrames = optionWasPassed(command, 'frames');
    const sampling = frameSamplingOverrides(options, explicitFrames);
    if (!sampling.ok) {
      emitError(json, sampling.error);
      return;
    }
    const commandOptions = {
      frames: options.frames,
      ...sampling.value,
      skipRename: options.skipRename === true,
      timeout: options.timeout,
      whisper: options.whisper,
      whisperModel: options.whisperModel,
      whisperLanguage: options.whisperLanguage,
    };
    emitStarted(json, 'process_single', { videoPath: validatedPath.value, options: commandOptions });
    await emitApiCostNotice(json, analyzerSelection(options), path.dirname(validatedPath.value), options.frames, explicitFrames, sampling.value);
    let whisperModel: WhisperModelName | undefined;
    if (options.whisper === 'local') {
      const model = parseWhisperModel(options.whisperModel);
      if (!model.ok) {
        emitError(json, model.error);
        return;
      }
      whisperModel = model.value;
    }
    const result = await api.processVideo({
      videoPath: validatedPath.value,
      ...(explicitFrames ? { frames: options.frames } : {}),
      ...sampling.value,
      ...(optionWasPassed(command, 'skipRename') ? { skipRename: options.skipRename === true } : {}),
      verbose: options.verbose === true,
      ...(optionWasPassed(command, 'timeout') ? { timeout: options.timeout } : {}),
      ...(optionWasPassed(command, 'whisper') ? { whisper: options.whisper } : {}),
      ...(optionWasPassed(command, 'whisperModel') && whisperModel !== undefined ? { whisperModel } : {}),
      ...(optionWasPassed(command, 'whisperLanguage') ? { whisperLanguage: options.whisperLanguage } : {}),
      ...(options.analyzer === undefined ? {} : { analyzer: options.analyzer }),
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      ...(options.localModel === undefined ? {} : { localModel: options.localModel }),
      ...(options.force === true ? { force: true } : {}),
    });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, (data) => processHuman(data));
  });

samplingFlags('process-drive', '<root>')
  .option('-s, --skip-rename', 'skip renaming', false)
  .option('-v, --verbose', 'verbose output', false)
  .option('-t, --timeout <seconds>', 'analysis timeout', timeoutOption, 120)
  .option('-w, --whisper <mode>', 'whisper mode', whisperOption, 'local')
  .option('--whisper-model <model>', 'whisper model', 'base')
  .option('--whisper-language <language>', 'whisper transcription language', whisperLanguageOption, 'auto')
  .option('--analyzer <backend>', 'analyzer backend: claude, local, or api', analyzerBackendOption)
  .option(
    '--provider <id>',
    `analyzer provider id: ${ANALYZER_PROVIDER_IDS.join(', ')}`,
    analyzerProviderOption,
  )
  .option('--local-model <tag>', 'local AI model')
  .option(
    '--force',
    'bypass only the global-index skip; does not re-analyze completed folder-catalog files (use reset or reset-single)',
    false,
  )
  .option(
    '--gemini-batch',
    'submit the run to the Gemini Batch API (half price; results usually minutes, up to 24h)',
    false,
  )
  .option('--keep-awake', 'keep macOS awake while the drive run is active', false)
  .option('--skip-faces', 'skip the face-indexing pass that runs at the end of the run', false)
  .option('--skip-pets', 'skip the pet-indexing pass that runs at the end of the run', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: ProcessDriveOptions, command: Command) => {
    const json = isJsonMode(options);
    const conflict = conflictingAnalyzerSelection(options);
    if (conflict !== null) {
      emitError(json, conflict);
      return;
    }
    const validatedRoot = await validateProcessRoot(root);
    if (!validatedRoot.ok) {
      emitError(json, validatedRoot.error, validatedRoot.data);
      return;
    }
    const explicitFrames = optionWasPassed(command, 'frames');
    const sampling = frameSamplingOverrides(options, explicitFrames);
    if (!sampling.ok) {
      emitError(json, sampling.error);
      return;
    }
    const commandOptions = {
      frames: options.frames,
      ...sampling.value,
      skipRename: options.skipRename === true,
      timeout: options.timeout,
      whisper: options.whisper,
      whisperModel: options.whisperModel,
      whisperLanguage: options.whisperLanguage,
      force: options.force === true,
    };
    emitStarted(json, 'process_drive', { root: validatedRoot.value, options: commandOptions });
    await emitApiCostNotice(json, analyzerSelection(options), validatedRoot.value, options.frames, explicitFrames, sampling.value);
    let whisperModel: WhisperModelName | undefined;
    if (options.whisper === 'local') {
      const model = parseWhisperModel(options.whisperModel);
      if (!model.ok) {
        emitError(json, model.error);
        return;
      }
      whisperModel = model.value;
    }
    const keepAwake = startKeepAwake(options.keepAwake === true);
    try {
      const result = await api.processDrive({
        root: validatedRoot.value,
        ...(explicitFrames ? { frames: options.frames } : {}),
        ...sampling.value,
        ...(optionWasPassed(command, 'skipRename') ? { skipRename: options.skipRename === true } : {}),
        verbose: options.verbose === true,
        ...(optionWasPassed(command, 'timeout') ? { timeout: options.timeout } : {}),
        ...(optionWasPassed(command, 'whisper') ? { whisper: options.whisper } : {}),
        ...(optionWasPassed(command, 'whisperModel') && whisperModel !== undefined ? { whisperModel } : {}),
        ...(optionWasPassed(command, 'whisperLanguage') ? { whisperLanguage: options.whisperLanguage } : {}),
        ...(options.analyzer === undefined ? {} : { analyzer: options.analyzer }),
        ...(options.provider === undefined ? {} : { provider: options.provider }),
        ...(options.localModel === undefined ? {} : { localModel: options.localModel }),
        ...(options.force === true ? { force: true } : {}),
        ...(optionWasPassed(command, 'geminiBatch') ? { geminiBatch: options.geminiBatch === true } : {}),
        ...(optionWasPassed(command, 'skipFaces') ? { skipFaces: options.skipFaces === true } : {}),
        ...(optionWasPassed(command, 'skipPets') ? { skipPets: options.skipPets === true } : {}),
      });
      if (!result.ok) {
        emitError(json, result.error);
        return;
      }
      await waitForDriveJobAndEmit(json, result.value.jobId);
    } finally {
      keepAwake?.kill();
    }
  });

program
  .command('materialize')
  .argument('<root>')
  .description('Apply an existing catalog to a now-writable drive, without re-analysis')
  .option('--dry-run', 'list every planned operation without touching disk', false)
  .option('--keep-awake', 'keep macOS awake while the run is active', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: MaterializeOptions) => {
    const json = isJsonMode(options);
    const validatedRoot = await validateProcessRoot(root);
    if (!validatedRoot.ok) {
      emitError(json, validatedRoot.error, validatedRoot.data);
      return;
    }
    const dryRun = options.dryRun === true;
    emitStarted(json, 'materialize', { root: validatedRoot.value, dryRun });
    const keepAwake = startKeepAwake(options.keepAwake === true);
    try {
      const result = await api.materialize({ root: validatedRoot.value, dryRun });
      if (!result.ok) {
        emitError(json, result.error);
        return;
      }
      await waitForDriveJobAndEmit(json, result.value.jobId, materializeHuman);
    } finally {
      keepAwake?.kill();
    }
  });

program
  .command('thumbnail')
  .argument('<video-path>')
  .option('--force', 'regenerate thumbnail', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (videoPath: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    const resolvedVideoPath = path.resolve(cliWorkingDirectory, videoPath);
    emitStarted(json, 'thumbnail', { videoPath: resolvedVideoPath, force: options.force === true });
    const result = await api.generateThumbnail({ videoPath: resolvedVideoPath, force: options.force === true });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    const human = result.value.skipped
      ? `Thumbnail already exists: ${result.value.thumbnailPath}`
      : `Generated thumbnail: ${result.value.thumbnailPath}`;
    emitCompleted(json, result.value, human);
  });

program
  .command('thumbnails')
  .argument('<root>')
  .description('Generate every missing catalog thumbnail under a folder tree')
  .option('--force', 'regenerate thumbnails that already exist', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    const force = options.force === true;
    emitStarted(json, 'thumbnails', { root: resolvedRoot, force });
    const result = await api.thumbnails({ root: resolvedRoot, force });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, thumbnailsHuman);
  });

const gps = program.command('gps');

gps
  .command('backfill')
  .argument('<timeline-path>')
  .description('Fill empty catalog coordinates from a Google Timeline export')
  .option('--root <path>', 'restrict the backfill to files under this folder')
  .option('--dry-run', 'report matches without writing', false)
  .option('--tolerance-minutes <minutes>', 'match tolerance in minutes', toleranceMinutesOption, 30)
  .option('--max-visit-hours <hours>', 'visits longer than this are treated as low-accuracy', maxVisitHoursOption, 36)
  .option('--reresolve-places', 're-resolve place names even where one is already stored', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (
    timelinePath: string,
    options: { root?: string; dryRun?: boolean; toleranceMinutes: number; maxVisitHours: number; reresolvePlaces?: boolean; json?: boolean },
  ) => {
    const json = isJsonMode(options);
    const resolvedTimelinePath = path.resolve(cliWorkingDirectory, timelinePath);
    const input = {
      timelinePath: resolvedTimelinePath,
      root: options.root === undefined ? undefined : path.resolve(cliWorkingDirectory, options.root),
      dryRun: options.dryRun === true,
      toleranceMinutes: options.toleranceMinutes,
      maxVisitHours: options.maxVisitHours,
      reresolvePlaces: options.reresolvePlaces === true,
    };
    emitStarted(json, 'gps_backfill', input);
    const result = await api.gpsBackfill(input);
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, gpsBackfillHuman, true);
  });

const config = program.command('config');

config
  .command('get')
  .argument('[key]')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (key: string | undefined, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'config_get', { key: key ?? null });
    const parsedKey = configKey(key);
    if (key !== undefined && parsedKey === null) {
      emitError(json, appError('unknown_config_key', `Unknown config key: ${key}`));
      return;
    }
    const result = await api.config({
      ...(cliConfigFolder === undefined ? {} : { folder: cliConfigFolder }),
      key: parsedKey,
    });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    if ('key' in result.value) warnIgnoredFolderConfig(result.value.key, result.value.ignoredFolderValue);
    emitRaw(json, result.value, '');
    emitCompleted(json, result.value, configGetHuman(result.value));
  });

config
  .command('set')
  .argument('<key>')
  .argument('<value>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (key: string, value: string, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'config_set', { key, value });
    const parsedKey = configKey(key);
    if (parsedKey === null) {
      emitError(json, appError('unknown_config_key', `Unknown config key: ${key}`));
      return;
    }
    const result = await api.setConfig({
      ...(cliConfigFolder === undefined ? {} : { folder: cliConfigFolder }),
      key: parsedKey,
      value,
    });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    warnIgnoredFolderConfig(result.value.key, result.value.ignoredFolderValue);
    const scopeNote = result.value.scope === 'home' && cliConfigFolder !== undefined ? ' (app-wide)' : '';
    emitCompleted(json, result.value, `Set ${result.value.key}=${result.value.value}${scopeNote}`);
  });

config
  .command('set-credential')
  .argument('<providerId>')
  .option('--env <name>', 'read the credential from an environment variable')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (providerId: string, options: CredentialOptions) => {
    const json = isJsonMode(options);
    emitStarted(json, 'config_set_credential', { providerId });
    const credential = credentialFromEnvironment(providerId, options.env) ?? await promptHiddenCredential();
    if (credential === null || credential.length === 0) {
      emitError(json, appError('missing_api_key', 'No API credential was provided'));
      return;
    }
    const result = await api.setCredential({ providerId, credential });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitCompleted(
      json,
      result.value,
      `Stored credential for ${providerId} in the ${CREDENTIALS_BACKEND_LABELS[result.value.backend.backend]}`,
    );
  });

config
  .command('delete-credential')
  .argument('<providerId>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (providerId: string, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'config_delete_credential', { providerId });
    const result = await api.deleteCredential({ providerId });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitCompleted(json, result.value, credentialDeleteHuman(result.value));
  });

program
  .command('check')
  .argument('[folder]')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (folder: string | undefined, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'check',
      () => api.check({ folder: folder ?? cliWorkingDirectory }),
      checkHuman,
      {
        exitOnData: (data) => data.hasNestedDatabases ? EXIT_CODE_BY_ERROR_CODE.nested_databases_found : null,
      },
    );
  });

program
  .command('scan')
  .argument('<folder>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (folder: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'scan', () => api.scan({ folder }), scanHuman, { raw: true });
  });

const collectRepeatable = (value: string, previous: string[]): string[] => [...previous, value];

const searchSortOption = (value: string): NonNullable<SearchOptions['sort']> => {
  for (const sort of SEARCH_SORTS) if (value === sort) return sort;
  throw new InvalidArgumentError(`Invalid sort: ${value}. Valid values: ${SEARCH_SORTS.join(', ')}`);
};

const hiddenOption = (value: string): 'exclude' | 'only' | 'include' => {
  if (value === 'exclude' || value === 'only' || value === 'include') return value;
  throw new InvalidArgumentError(`Invalid hidden scope: ${value}. Valid values: exclude, only, include`);
};

const libraryMediaOption = (value: string): 'all' | 'video' | 'photo' => {
  if (value === 'all' || value === 'video' || value === 'photo') return value;
  throw new InvalidArgumentError(`Invalid media: ${value}. Valid values: all, video, photo`);
};

const resolveSearchPersonIds = async (people: readonly string[]): Promise<Result<string[], AppError>> => {
  if (people.length === 0) return { ok: true, value: [] };
  const listed = await api.facesPeople({ kind: 'face' });
  if (!listed.ok) return { ok: false, error: appError('validation', `Could not resolve --person filters: ${listed.error.message}`) };
  const ids: string[] = [];
  for (const entry of people) {
    if (entry.startsWith('person-')) {
      ids.push(entry);
      continue;
    }
    const matches = listed.value.people.filter(
      (person) => person.displayName !== null && person.displayName.toLocaleLowerCase() === entry.toLocaleLowerCase(),
    );
    const [onlyMatch] = matches;
    if (matches.length === 0) return { ok: false, error: appError('validation', `No person found matching "${entry}"`) };
    if (matches.length > 1 || onlyMatch === undefined) {
      return {
        ok: false,
        error: appError('validation', `Multiple people match "${entry}": ${matches.map((match) => match.personId).join(', ')}`),
      };
    }
    ids.push(onlyMatch.personId);
  }
  return { ok: true, value: ids };
};

const resolveSearchFolderId = async (folder: string | undefined): Promise<Result<string | undefined, AppError>> => {
  if (folder === undefined) return { ok: true, value: undefined };
  const resolvedPath = path.resolve(cliWorkingDirectory, folder);
  const status = await api.indexStatus();
  if (!status.ok) return status;
  const match = status.value.folders.find((entry) => entry.currentPath === resolvedPath);
  if (match === undefined) return { ok: false, error: appError('validation', `Unknown catalog folder: ${resolvedPath}`) };
  return { ok: true, value: match.folderId };
};

program
  .command('search')
  .argument('[query]')
  .option('--broad', 'match word prefixes as well as whole tokens', false)
  .option('--tag <name>', 'filter by tag (repeatable, AND semantics, aliases auto-expand)', collectRepeatable, [])
  .option('--person <nameOrId>', 'filter by person name or id (repeatable, OR semantics)', collectRepeatable, [])
  .option('--place <text>', 'case-insensitive substring match over place name/region/country')
  .option('--from <iso>', 'captured-at lower bound (ISO date or datetime)')
  .option('--to <iso>', 'captured-at upper bound (ISO date or datetime)')
  .option('--has-gps', 'only items with GPS coordinates')
  .option('--no-has-gps', 'only items without GPS coordinates')
  .option('--folder <path>', 'restrict results to a known catalog folder')
  .option('--hidden <scope>', 'hidden scope: exclude, only, or include', hiddenOption, 'exclude')
  .option('--sort <sort>', `${SEARCH_SORTS.join('|')}`, searchSortOption)
  .option('--limit <number>', 'maximum result count', numberOption, 50)
  .option('--offset <number>', 'result offset', numberOption, 0)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (query: string | undefined, options: SearchOptions) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'search',
      async () => {
        const personIds = await resolveSearchPersonIds(options.person);
        if (!personIds.ok) return personIds;
        const folderId = await resolveSearchFolderId(options.folder);
        if (!folderId.ok) return folderId;
        return api.search({
          query,
          broad: options.broad === true ? true : undefined,
          tags: options.tag,
          people: personIds.value,
          place: options.place,
          from: options.from,
          to: options.to,
          hasGps: options.hasGps,
          folderId: folderId.value,
          hidden: options.hidden,
          sort: options.sort,
          limit: options.limit,
          offset: options.offset,
        });
      },
      searchHuman,
      { raw: true },
    );
  });

const libraryScopeFrom = async (
  query: string | undefined,
  options: LibraryCommandOptions,
  command: Command,
): Promise<Result<LibrarySelectionScope, AppError>> => {
  const fingerprintScope = options.fingerprint.length > 0;
  const personScope = options.ofPerson !== undefined;
  const filterScope = query !== undefined
    || options.tag.length > 0
    || options.person.length > 0
    || options.place !== undefined
    || options.from !== undefined
    || options.to !== undefined
    || options.hasGps !== undefined
    || options.folder !== undefined
    || optionWasPassed(command, 'media')
    || optionWasPassed(command, 'hidden');
  const scopes = [fingerprintScope, personScope, filterScope].filter(Boolean).length;
  if (scopes !== 1) return { ok: false, error: appError('validation', 'Choose exactly one library selection scope') };
  if (fingerprintScope) return { ok: true, value: { kind: 'fingerprints', fingerprints: options.fingerprint } };
  if (personScope) {
    return {
      ok: true,
      value: {
        kind: 'person',
        personId: options.ofPerson ?? '',
        skipSharedWithOtherPeople: options.skipShared === true,
      },
    };
  }
  const people = await resolveSearchPersonIds(options.person);
  if (!people.ok) return people;
  const folderId = await resolveSearchFolderId(options.folder);
  if (!folderId.ok) return folderId;
  return {
    ok: true,
    value: {
      kind: 'filter',
      filter: {
        query,
        broad: options.broad === true,
        tags: options.tag,
        people: people.value,
        place: options.place,
        from: options.from,
        to: options.to,
        hasGps: options.hasGps ?? null,
        folderId: folderId.value,
        media: options.media,
        hideUnavailable: false,
        hidden: options.hidden,
      },
    },
  };
};

const addLibraryScopeOptions = <T extends Command>(command: T): T =>
  command
    .argument('[query]')
    .option('--broad', 'match word prefixes as well as whole tokens', false)
    .option('--fingerprint <fp>', 'select a fingerprint (repeatable)', collectRepeatable, [])
    .option('--tag <name>', 'filter by tag (repeatable, AND semantics, aliases auto-expand)', collectRepeatable, [])
    .option('--person <nameOrId>', 'filter by person name or id (repeatable, OR semantics)', collectRepeatable, [])
    .option('--place <text>', 'case-insensitive substring match over place name/region/country')
    .option('--from <iso>', 'captured-at lower bound (ISO date or datetime)')
    .option('--to <iso>', 'captured-at upper bound (ISO date or datetime)')
    .option('--has-gps', 'only items with GPS coordinates')
    .option('--no-has-gps', 'only items without GPS coordinates')
    .option('--folder <path>', 'restrict results to a known catalog folder')
    .option('--media <scope>', 'media scope: all, video, or photo', libraryMediaOption, 'all')
    .option('--hidden <scope>', 'hidden scope: exclude, only, or include', hiddenOption, 'exclude')
    .option('--of-person <personId>', 'select every file for a person id')
    .option('--skip-shared', 'skip files that also contain another recognized person', false)
    .option('--json', 'machine-readable NDJSON output', false);

const library = program.command('library').description('Manage catalog library entries');

addLibraryScopeOptions(library.command('hide').description('Hide selected library entries'))
  .action(async (query: string | undefined, options: LibraryCommandOptions, command: Command) => {
    const json = isJsonMode(options);
    emitStarted(json, 'library_hide');
    const scope = await libraryScopeFrom(query, options, command);
    if (!scope.ok) {
      emitError(json, scope.error);
      return;
    }
    const result = await api.libraryHide({ scope: scope.value });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitRaw(json, result.value, '');
    emitCompleted(json, result.value, libraryHideHuman('Hidden', result.value));
  });

addLibraryScopeOptions(library.command('unhide').description('Restore hidden library entries'))
  .action(async (query: string | undefined, options: LibraryCommandOptions, command: Command) => {
    const json = isJsonMode(options);
    emitStarted(json, 'library_unhide');
    const scope = await libraryScopeFrom(query, options, command);
    if (!scope.ok) {
      emitError(json, scope.error);
      return;
    }
    const result = await api.libraryUnhide({ scope: scope.value });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    emitRaw(json, result.value, '');
    emitCompleted(json, result.value, libraryHideHuman('Restored', result.value));
  });

addLibraryScopeOptions(library.command('trash').description('Move selected library entries to the macOS Trash'))
  .option('--dry-run', 'show the plan without moving files or deleting records', false)
  .option('--yes', 'confirm moving selected files to Trash', false)
  .action(async (query: string | undefined, options: LibraryTrashOptions, command: Command) => {
    const json = isJsonMode(options);
    const scope = await libraryScopeFrom(query, options, command);
    emitStarted(json, 'library_trash');
    if (!scope.ok) {
      emitError(json, scope.error);
      return;
    }
    if (options.dryRun === true) {
      const planned = await api.libraryTrash({ scope: scope.value, confirm: false, dryRun: true });
      if (!planned.ok) {
        emitError(json, planned.error, planned.error.details);
        return;
      }
      if (planned.value.kind !== 'plan') {
        emitError(json, appError('internal', 'Trash dry-run did not return a plan'));
        return;
      }
      emitRaw(json, planned.value, libraryTrashPlanHuman(planned.value));
      emitCompleted(json, planned.value, libraryTrashPlanHuman(planned.value));
      return;
    }
    if (options.yes !== true) {
      const planned = await api.libraryTrash({ scope: scope.value, confirm: false, dryRun: true });
      if (!planned.ok) {
        emitError(json, planned.error, planned.error.details);
        return;
      }
      if (planned.value.kind !== 'plan') {
        emitError(json, appError('internal', 'Trash dry-run did not return a plan'));
        return;
      }
      emitRaw(json, planned.value, libraryTrashPlanHuman(planned.value));
      emitError(json, appError('confirmation_required', 'Run again with --yes to move files to Trash'));
      return;
    }
    const result = await api.libraryTrash({ scope: scope.value, confirm: true, dryRun: false });
    if (!result.ok) {
      emitError(json, result.error, result.error.details);
      return;
    }
    if (result.value.kind === 'plan') {
      emitCompleted(json, result.value, libraryTrashPlanHuman(result.value));
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, libraryTrashSummaryHuman, true, libraryTrashErrorHuman);
  });

const variants = program.command('variants').description('Inspect and manage analysis variants');

variants
  .command('list')
  .description('List every analysis variant for a video')
  .argument('<path>', 'video path')
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (videoPath: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedVideoPath = path.resolve(cliWorkingDirectory, videoPath);
    emitStarted(json, 'variants_list', { videoPath: resolvedVideoPath });
    const result = await api.listVariants({ videoPath: resolvedVideoPath });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    if (json) {
      for (const variant of result.value.variants) emitRaw(true, variantNdjsonRow(variant), '');
      emitCompleted(true, {
        fingerprint: result.value.fingerprint,
        videoPath: result.value.videoPath,
        folderDefaultConfigId: result.value.folderDefaultConfigId,
        count: result.value.variants.length,
      });
      return;
    }
    emitCompleted(false, result.value, variantsListHuman(result.value));
  });

variants
  .command('import-translation')
  .description('Bulk-create Polish translation variants from NDJSON')
  .argument('<ndjson>', 'translation interchange NDJSON file')
  .option('--dry-run', 'validate and report without writing', false)
  .option('--no-select', 'leave each file\'s selected variant unchanged')
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (ndjsonPath: string, options: TranslationImportOptions) => {
    const json = isJsonMode(options);
    const input = {
      ndjsonPath: path.resolve(cliWorkingDirectory, ndjsonPath),
      dryRun: options.dryRun === true,
      select: options.select,
    };
    emitStarted(json, 'variants_import_translation', input);
    const result = await api.importTranslationVariants(input);
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    for (const [index, row] of result.value.rows.entries()) {
      emitProgress(json, {
        step: `translation_${row.outcome}`,
        current: index + 1,
        total: result.value.total,
        data: row,
      });
    }
    emitCompleted(
      json,
      result.value,
      `Translation import: ${String(result.value.created)} created, ${String(result.value.updated)} updated, ${String(result.value.skipped)} skipped`,
    );
  });

variants
  .command('select')
  .description('Select the analysis variant used by search and projected artifacts')
  .argument('<path>', 'video path')
  .requiredOption('--config <configId>', 'configuration id to select')
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (videoPath: string, options: VariantConfigOptions) => {
    const json = isJsonMode(options);
    const resolvedVideoPath = path.resolve(cliWorkingDirectory, videoPath);
    await runSimple(
      json,
      'variants_select',
      () => api.selectVariant({ videoPath: resolvedVideoPath, configId: options.config }),
      (data) => `Selected ${data.configId} for ${resolvedVideoPath}`,
      { startData: { videoPath: resolvedVideoPath, configId: options.config } },
    );
  });

variants
  .command('delete')
  .description('Delete one analysis variant while preserving other variants')
  .argument('<path>', 'video path')
  .requiredOption('--config <configId>', 'configuration id to delete')
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (videoPath: string, options: VariantConfigOptions) => {
    const json = isJsonMode(options);
    const resolvedVideoPath = path.resolve(cliWorkingDirectory, videoPath);
    await runSimple(
      json,
      'variants_delete',
      () => api.deleteVariant({ videoPath: resolvedVideoPath, configId: options.config }),
      (data) => `Deleted ${data.configId}; selected variant is ${data.selectedConfigId}`,
      { startData: { videoPath: resolvedVideoPath, configId: options.config } },
    );
  });

variants
  .command('default')
  .description('Set or clear the default analysis configuration for a folder')
  .argument('<folder>', 'folder path')
  .option('--config <configId>', 'configuration id to use by default')
  .option('--clear', 'clear the explicit folder default', false)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (folderPath: string, options: VariantDefaultOptions) => {
    const json = isJsonMode(options);
    const resolvedFolderPath = path.resolve(cliWorkingDirectory, folderPath);
    const clear = options.clear === true;
    const invalid = (clear && options.config !== undefined) || (!clear && options.config === undefined);
    if (invalid) {
      emitStarted(json, 'variants_default', { folderPath: resolvedFolderPath });
      emitError(json, appError('validation', 'Use exactly one of --config <configId> or --clear'));
      return;
    }
    const selectedConfigId = clear ? null : options.config ?? null;
    await runSimple(
      json,
      'variants_default',
      () => api.setFolderDefaultVariant({ folderPath: resolvedFolderPath, configId: selectedConfigId }),
      (data) => data.defaultConfigId === null
        ? `Cleared the folder default; resolved configuration is ${data.resolvedConfigId}`
        : `Set the folder default to ${data.defaultConfigId}`,
      { startData: { folderPath: resolvedFolderPath, configId: selectedConfigId } },
    );
  });

program
  .command('doctor')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'doctor');
    const result = await api.doctor();
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    const live = await api.healthLive();
    const ready = await api.healthReady();
    emitCompleted(json, result.value, doctorHuman(result.value, live, ready));
    if (!result.value.allAvailable) process.exitCode = EXIT_CODE_BY_ERROR_CODE.prerequisites_failed;
  });

const index = program.command('index').description('Inspect and rebuild the global catalog index');

index
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'index_status', () => api.indexStatus(), indexStatusHuman, { raw: true });
  });

index
  .command('rebuild')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'index_rebuild', () => api.indexRebuild(), indexRebuildHuman, { raw: true });
  });

index
  .command('forget')
  .argument('<fingerprint>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (fingerprint: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'index_forget',
      () => api.indexForget({ fingerprint }),
      (data) => data.deleted
        ? `Forgot ${data.fingerprint}${data.snapshotSkipped ? ' (folder snapshot not updated: the folder is not writable)' : ''}`
        : `No catalog entry for ${data.fingerprint}`,
      { raw: true },
    );
  });

program
  .command('relocate-root')
  .description('Rewrite a moved library root in the video and photo catalogs (dry run unless --apply)')
  .requiredOption('--from <oldRoot>', 'library root as currently recorded in the catalogs')
  .requiredOption('--to <newRoot>', 'new location of the same library root')
  .option('--media <scope>', 'catalogs to rewrite: all, video, or photo', libraryMediaOption, 'all')
  .option('--apply', 'back up both databases and apply the rewrite', false)
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (options: RelocateRootOptions) => {
    const json = isJsonMode(options);
    const input = { from: options.from, to: options.to, media: options.media, apply: options.apply === true };
    emitStarted(json, 'relocate_root', input);
    const result = await api.indexRelocateRoot(input);
    if (!result.ok) {
      emitError(json, result.error, result.error.details);
      return;
    }
    for (const database of result.value.databases) emitProgress(json, { step: 'relocate-root-database', data: database });
    emitCompleted(json, result.value, relocateRootHuman(result.value));
    if (relocateRootIncomplete(result.value)) {
      process.exitCode = result.value.collisions.length > 0 ? EXIT_CODE_BY_ERROR_CODE.conflict : EXIT_CODE_BY_ERROR_CODE.internal;
    }
  });

const tags = program.command('tags').description('Inspect and manage catalog tags');

tags
  .command('list')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'tags_list', () => api.listTags(), tagsListHuman, { raw: true });
  });

tags
  .command('alias')
  .argument('<from>')
  .argument('<to>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (from: string, to: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'tags_alias', () => api.aliasTag({ from, to }), tagsAliasHuman, { raw: true });
  });

tags
  .command('suggest-aliases')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'tags_suggest_aliases', () => api.suggestTagAliases(), tagsSuggestAliasesHuman, { raw: true });
  });

const faces = program.command('faces').description('Index and manage people detected across the catalog');

const facesPairs = faces.command('pairs').description('Review potentially duplicate people');

facesPairs.command('list')
  .option('--limit <n>', 'maximum number of pairs to return')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption & { limit?: string }) => {
    const json = isJsonMode(options);
    await runSimple(json, 'faces_pairs_list', async () => {
      const input = facesPairsInputSchema.safeParse({ limit: options.limit });
      return input.success ? api.facesPairs(input.data) : err(appError('validation', 'Invalid pair limit'));
    }, (data) => {
      const lines = data.candidates.map((pair, index) => {
        const a = pair.a.displayName ?? `Person ${pair.a.fallbackIndex + 1}`;
        const b = pair.b.displayName ?? `Person ${pair.b.fallbackIndex + 1}`;
        return `${index + 1}. ${a} (${pair.a.observationCount}) / ${b} (${pair.b.observationCount}) — ${pair.similarity.toFixed(3)}${pair.aboveClusterCut ? ' [above cluster cut]' : ''}`;
      });
      return [...lines, `${data.pending} pending${data.truncated ? `; showing ${data.candidates.length}` : ''}`].join('\n');
    });
  });

facesPairs.command('decide')
  .argument('<personAId>')
  .argument('<personBId>')
  .argument('<decision>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (personAId: string, personBId: string, decision: string, options: JsonOption) => {
    await runSimple(isJsonMode(options), 'faces_pairs_decide', async () => {
      const input = facesPairsDecideInputSchema.safeParse({ personAId, personBId, decision });
      return input.success ? api.facesPairsDecide(input.data) : err(appError('validation', 'Decision must be same, different or skip'));
    }, (data) => `${data.decision}: ${data.personAId} / ${data.personBId}`
      + (data.merge === null ? '' : `; survivor ${data.survivingPersonId ?? 'unassigned'}, ${data.merge.movedObservations} observations moved, ${data.merge.decisionsInvalidated} decisions invalidated`)
      + `; ${data.pending} pending`);
  });

facesPairs.command('import')
  .argument('<path>')
  .option('--apply-merges', 'merge same pairs immediately', false)
  .option('--dry-run', 'report without writing decisions or merging', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (filePath: string, options: JsonOption & { applyMerges?: boolean; dryRun?: boolean }) => {
    await runSimple(isJsonMode(options), 'faces_pairs_import', async () => {
      try {
        const pairs = await readLabelledPairs(path.resolve(cliWorkingDirectory, filePath));
        return await api.facesPairsImport({ pairs, applyMerges: options.applyMerges === true, dryRun: options.dryRun === true });
      } catch {
        return err(appError('validation', 'Invalid labelled-pairs corpus; expected native observation ids with same, different, unsure or not_face verdicts'));
      }
    }, (data) => `${data.imported} imported, ${data.skipped} skipped, ${data.unresolved} unresolved, ${data.alreadyTogether} already together, ${data.merges} merges, ${data.decisionsInvalidated} decisions invalidated`
      + `\n${data.conflicting} conflicting pairs${data.dryRun ? '\nDry run; nothing written' : ''}`);
  });

faces
  .command('index')
  .argument('<root>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    emitStarted(json, 'faces_index', { root: resolvedRoot });
    const result = await api.facesIndex({ root: resolvedRoot });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, facesIndexHuman, true);
  });

faces
  .command('people')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'faces_people', () => api.facesPeople({ kind: 'face' }), facesPeopleHuman, { raw: true });
  });

faces
  .command('name')
  .argument('<personId>')
  .argument('<displayName>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (personId: string, displayName: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'faces_name',
      () => api.facesName({ personId, displayName, kind: 'face' }),
      (data) => `Named ${data.personId} "${data.displayName}" (${data.affectedFingerprints.length} files re-synced)`,
      { raw: true },
    );
  });

faces
  .command('merge')
  .argument('<fromPersonId>')
  .argument('<toPersonId>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (fromPersonId: string, toPersonId: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'faces_merge',
      () => api.facesMerge({ fromPersonId, toPersonId, kind: 'face' }),
      (data) => `Merged ${data.fromPersonId} into ${data.toPersonId} (${data.movedObservations} observations moved; ${data.decisionsInvalidated} decisions invalidated)`,
      { raw: true },
    );
  });

faces
  .command('forget')
  .argument('<personId>')
  .option('--force', 'delete the person without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (personId: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'faces_forget',
      () => api.facesForget({ personId, force: options.force === true, kind: 'face' }),
      (data) => data.deleted
        ? `Forgot ${data.personId} (${data.cropPathsDeleted} crops deleted)`
        : `Forget requires --force flag`,
      { raw: true },
    );
  });

faces
  .command('purge')
  .option('--force', 'wipe all people and observations without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'faces_purge',
      () => api.facesPurge({ force: options.force === true }),
      (data) => `Purged ${data.peopleDeleted} people and ${data.observationsDeleted} observations (${data.cropPathsDeleted} crops deleted)`,
      { raw: true },
    );
  });

faces
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(json, 'faces_status', () => api.facesStatus(), facesStatusHuman, { raw: true });
  });

faces
  .command('recluster')
  .description('rebuild people and assignments from stored embeddings (person ids change)')
  .option('--dry-run', 'compute the report without writing', false)
  .option('--reference <path>', 'reference partition file for benchmark scoring')
  .option('--labelled-pairs <path>', 'labelled pairs file for benchmark scoring')
  .option('--thresholds <list>', 'comma-separated benchmark threshold sweep')
  .option('--strong-fractions <list>', 'comma-separated benchmark strong-edge fraction sweep')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: FacesReclusterOptions) => {
    const json = isJsonMode(options);
    const dryRun = options.dryRun === true;
    const benchmarkRequested = options.reference !== undefined || options.labelledPairs !== undefined;
    if (benchmarkRequested) {
      if (!dryRun || options.reference === undefined || options.labelledPairs === undefined) {
        emitError(json, appError('validation', 'Use --reference and --labelled-pairs together with faces recluster --dry-run.'));
        return;
      }
      const status = await api.indexStatus();
      if (!status.ok) {
        emitError(json, status.error);
        return;
      }
      const report = await runFromOptions({
        reference: options.reference,
        pairs: options.labelledPairs,
        catalog: status.value.databasePath,
        ...(options.thresholds === undefined
          ? {}
          : { thresholds: options.thresholds.split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value)) }),
        ...(options.strongFractions === undefined
          ? {}
          : { strongFractions: options.strongFractions.split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value)) }),
      });
      if (!report.ok) {
        emitError(json, report.error);
        return;
      }
      emitFacesBenchmark(json, report.value);
    }
    emitStarted(json, 'faces_recluster', { dryRun });
    const result = await api.facesRecluster({ dryRun });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, facesReclusterHuman, true);
  });

faces
  .command('exemplars')
  .description('fill missing exemplar crops by re-cutting the frames the observations came from')
  .option('--dry-run', 'compute the plan without writing', false)
  .option('--limit <n>', 'process at most this many files', (value: string) => Number.parseInt(value, 10))
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption & { dryRun?: boolean; limit?: number }) => {
    const json = isJsonMode(options);
    const dryRun = options.dryRun === true;
    const limit = options.limit ?? null;
    emitStarted(json, 'faces_exemplars', { dryRun, limit });
    const result = await api.facesExemplars({ dryRun, limit });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, facesExemplarsHuman, true);
  });

const pets = program.command('pets').description('Index and manage pets (dogs and cats) detected across the catalog');

pets
  .command('status')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    await runSimple(isJsonMode(options), 'pets_status', () => api.petsStatus(), petsStatusHuman, { raw: true });
  });

pets
  .command('index')
  .argument('<root>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    emitStarted(json, 'pets_index', { root: resolvedRoot });
    const result = await api.petsIndex({ root: resolvedRoot });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, petsIndexHuman, true);
  });

pets
  .command('recluster')
  .description('rebuild pets and assignments from stored embeddings (pet ids change)')
  .option('--dry-run', 'compute the report without writing', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption & { dryRun?: boolean }) => {
    const json = isJsonMode(options);
    const dryRun = options.dryRun === true;
    emitStarted(json, 'pets_recluster', { dryRun });
    const result = await api.petsRecluster({ dryRun });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, petsReclusterHuman, true);
  });

pets
  .command('list')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: JsonOption) => {
    await runSimple(isJsonMode(options), 'pets_list', () => api.facesPeople({ kind: 'pet' }), petsListHuman, { raw: true });
  });

pets
  .command('name')
  .argument('<petId>')
  .argument('<displayName>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (petId: string, displayName: string, options: JsonOption) => {
    await runSimple(
      isJsonMode(options),
      'pets_name',
      () => api.facesName({ personId: petId, displayName, kind: 'pet' }),
      (data) => `Named ${data.personId} "${data.displayName}" (${data.affectedFingerprints.length} files re-synced)`,
      { raw: true },
    );
  });

pets
  .command('merge')
  .argument('<fromPetId>')
  .argument('<toPetId>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (fromPetId: string, toPetId: string, options: JsonOption) => {
    await runSimple(
      isJsonMode(options),
      'pets_merge',
      () => api.facesMerge({ fromPersonId: fromPetId, toPersonId: toPetId, kind: 'pet' }),
      (data) => `Merged ${data.fromPersonId} into ${data.toPersonId} (${data.movedObservations} observations moved; ${data.decisionsInvalidated} decisions invalidated)`,
      { raw: true },
    );
  });

pets
  .command('forget')
  .argument('<petId>')
  .option('--force', 'delete the pet without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (petId: string, options: ForceJsonOption) => {
    await runSimple(
      isJsonMode(options),
      'pets_forget',
      () => api.facesForget({ personId: petId, force: options.force === true, kind: 'pet' }),
      (data) => data.deleted
        ? `Forgot ${data.personId} (${data.cropPathsDeleted} crops deleted)`
        : `No pet found with id ${data.personId}`,
      { raw: true },
    );
  });

pets
  .command('purge')
  .option('--force', 'wipe all pets and their observations without prompting', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    await runSimple(
      isJsonMode(options),
      'pets_purge',
      () => api.petsPurge({ force: options.force === true }),
      (data) => `Purged ${data.petsDeleted} pets and ${data.observationsDeleted} observations (${data.cropPathsDeleted} crops deleted)`,
      { raw: true },
    );
  });

const photos = program.command('photos').description('Index and manage the photo catalog');

photos
  .command('scan')
  .argument('<root>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    emitStarted(json, 'photos_scan', { root: resolvedRoot });
    const result = await api.photosScan({ root: resolvedRoot });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, () => 'Photo scan complete', true);
  });

photos
  .command('status')
  .argument('[root]')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string | undefined, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = root === undefined ? undefined : path.resolve(cliWorkingDirectory, root);
    await runSimple(
      json,
      'photos_status',
      () => api.photosStatus({ root: resolvedRoot }),
      photosStatusHuman,
      { raw: true },
    );
  });

photos
  .command('proxies')
  .argument('<root>')
  .option('--force', 'regenerate proxies even when already present', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: ForceJsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    const force = options.force === true;
    emitStarted(json, 'photos_proxies', { root: resolvedRoot, force });
    const result = await api.photosProxies({ root: resolvedRoot, force });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, photosProxiesHuman, true);
  });

photos
  .command('grid-thumbs')
  .option('--force', 'regenerate grid thumbnails even when already present', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (options: ForceJsonOption) => {
    const json = isJsonMode(options);
    const force = options.force === true;
    emitStarted(json, 'photos_grid_thumbs', { force });
    const result = await api.photosGridThumbs({ force });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, photosGridThumbsHuman, true);
  });

interface PhotosProcessOptions extends ForceJsonOption {
  batchSize?: string | undefined;
  skipPets?: boolean | undefined;
}

photos
  .command('process')
  .argument('<root>')
  .option('--force', 'reanalyse photos already analysed under the current config', false)
  .option('--batch-size <n>', 'photos per analyzer call (1-12)')
  .option('--skip-pets', 'skip the pet-indexing pass that runs at the end of the run', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: PhotosProcessOptions) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    const force = options.force === true;
    const batchSize = options.batchSize === undefined ? undefined : Number.parseInt(options.batchSize, 10);
    emitStarted(json, 'photos_process', { root: resolvedRoot, force, batchSize: batchSize ?? null });
    const result = await api.photosProcess({ root: resolvedRoot, force, batchSize, ...(options.skipPets === true ? { skipPets: true } : {}) });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, photosProcessHuman, true);
  });

const photosGps = photos.command('gps').description('Fill photo GPS and place data from a Google Timeline export');

photosGps
  .command('backfill')
  .argument('<timeline-path>')
  .description('Fill empty photo coordinates from a Google Timeline export')
  .option('--root <path>', 'restrict the backfill to photos under this folder')
  .option('--dry-run', 'report matches without writing', false)
  .option('--tolerance-minutes <minutes>', 'match tolerance in minutes', toleranceMinutesOption, 30)
  .option('--max-visit-hours <hours>', 'visits longer than this are treated as low-accuracy', maxVisitHoursOption, 36)
  .option('--reresolve-places', 're-resolve place names even where one is already stored', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (
    timelinePath: string,
    options: { root?: string; dryRun?: boolean; toleranceMinutes: number; maxVisitHours: number; reresolvePlaces?: boolean; json?: boolean },
  ) => {
    const json = isJsonMode(options);
    const resolvedTimelinePath = path.resolve(cliWorkingDirectory, timelinePath);
    const input = {
      timelinePath: resolvedTimelinePath,
      root: options.root === undefined ? undefined : path.resolve(cliWorkingDirectory, options.root),
      dryRun: options.dryRun === true,
      toleranceMinutes: options.toleranceMinutes,
      maxVisitHours: options.maxVisitHours,
      reresolvePlaces: options.reresolvePlaces === true,
    };
    emitStarted(json, 'photos_gps_backfill', input);
    const result = await api.photosGpsBackfill(input);
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, photosGpsBackfillHuman, true);
  });

photos
  .command('import-libra')
  .argument('<artifacts-dir>')
  .description('One-shot import of PHOTO LIBRA session artifacts (descriptions, faces, geo) into the photos catalog')
  .option('--manifest <path>', 'path to the manifest.ndjson (path<->md5 map) used to join artifacts to scanned photos')
  .option('--dry-run', 'report matches without writing', false)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (
    artifactsDir: string,
    options: { manifest?: string; dryRun?: boolean; json?: boolean },
  ) => {
    const json = isJsonMode(options);
    const resolvedArtifactsDir = path.resolve(cliWorkingDirectory, artifactsDir);
    if (options.manifest === undefined) {
      emitError(json, appError('validation', '--manifest <path> is required'));
      return;
    }
    const input = {
      artifactsDir: resolvedArtifactsDir,
      manifestPath: path.resolve(cliWorkingDirectory, options.manifest),
      dryRun: options.dryRun === true,
    };
    emitStarted(json, 'photos_import_libra', input);
    const result = await api.photosImportLibra(input);
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    await waitForJobAndEmit(json, result.value.jobId, photosImportLibraHuman, true);
  });

photos
  .command('forget')
  .argument('<root>')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (root: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const resolvedRoot = path.resolve(cliWorkingDirectory, root);
    await runSimple(
      json,
      'photos_forget',
      () => api.photosForget({ root: resolvedRoot }),
      photosForgetHuman,
      { raw: true },
    );
  });

interface PhotosSearchOptions extends JsonOption {
  limit: number;
}

photos
  .command('search')
  .argument('<query>')
  .option('--limit <number>', 'maximum result count', numberOption, 50)
  .option('--json', 'machine-readable JSON output', false)
  .action(async (query: string, options: PhotosSearchOptions) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'photos_search',
      () => api.photosSearch({ query, limit: options.limit, offset: 0 }),
      photosSearchHuman,
      { raw: true },
    );
  });

const photosVariants = photos.command('variants').description('Inspect and manage photo analysis variants');

const parsePhotoConfigId = (value: string): string | null => (value === 'none' ? null : value);

photosVariants
  .command('list')
  .description('List every analysis variant for a photo')
  .argument('<fingerprint>')
  .option('--json', 'machine-readable NDJSON output', false)
  .action(async (fingerprint: string, options: JsonOption) => {
    const json = isJsonMode(options);
    emitStarted(json, 'photos_variants_list', { fingerprint });
    const result = await api.photosVariantsList({ fingerprint });
    if (!result.ok) {
      emitError(json, result.error);
      return;
    }
    if (json) {
      for (const variant of result.value.variants) emitRaw(true, photosVariantNdjsonRow(variant), '');
      emitCompleted(true, {
        fingerprint: result.value.fingerprint,
        selectedConfigId: result.value.selectedConfigId,
        count: result.value.variants.length,
      });
      return;
    }
    emitCompleted(false, result.value, photosVariantsListHuman(result.value));
  });

photosVariants
  .command('select')
  .description('Select the analysis variant used by search and the detail pane')
  .argument('<fingerprint>')
  .argument('<configId>', 'configuration id to select, or "none" to clear')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (fingerprint: string, configIdArgument: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const configId = parsePhotoConfigId(configIdArgument);
    await runSimple(
      json,
      'photos_variants_select',
      () => api.photosVariantsSelect({ fingerprint, configId }),
      (data) => data.configId === null ? 'Cleared the explicit selection' : `Selected ${data.configId}`,
      { startData: { fingerprint, configId } },
    );
  });

photosVariants
  .command('delete')
  .description('Delete one analysis variant')
  .argument('<fingerprint>')
  .argument('<configId>', 'configuration id to delete')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (fingerprint: string, configId: string, options: JsonOption) => {
    const json = isJsonMode(options);
    await runSimple(
      json,
      'photos_variants_delete',
      () => api.photosVariantsDelete({ fingerprint, configId }),
      (data) => `Deleted ${data.configId}; selected variant is ${data.selectedConfigId ?? 'none'}`,
      { startData: { fingerprint, configId } },
    );
  });

photosVariants
  .command('folder-default')
  .description('Set or clear the default analysis configuration for a photo folder')
  .argument('<folderId>')
  .argument('<configId>', 'configuration id to use by default, or "none" to clear')
  .option('--json', 'machine-readable JSON output', false)
  .action(async (folderId: string, configIdArgument: string, options: JsonOption) => {
    const json = isJsonMode(options);
    const configId = parsePhotoConfigId(configIdArgument);
    await runSimple(
      json,
      'photos_variants_folder_default',
      () => api.photosVariantsFolderDefault({ folderId, configId }),
      (data) => data.defaultConfigId === null ? 'Cleared the folder default' : `Set the folder default to ${data.defaultConfigId}`,
      { startData: { folderId, configId } },
    );
  });

const configKey = (key: string | undefined) => {
  if (key === undefined) return null;
  const parsed = configKeySchema.safeParse(key);
  return parsed.success ? parsed.data : null;
};

const credentialFromEnvironment = (providerId: string, requestedName: string | undefined): string | null => {
  if (requestedName !== undefined) return process.env[requestedName] ?? null;
  const generic = process.env.AI_VIDEO_CATALOGER_API_KEY;
  if (generic !== undefined && generic.length > 0) return generic;
  if (providerId === 'openai') return process.env.OPENAI_API_KEY ?? null;
  return null;
};

const promptHiddenCredential = async (): Promise<string | null> => {
  const streams = promptStreams();
  if (!isInteractiveInput(streams.input)) return null;
  return promptMaskedSecret(streams, 'API credential: ');
};

const createSetupPrompter = (): SetupPrompter => createMaskedPrompter(promptStreams());

type ApiAnalyzerProvider = Extract<AnalyzerProviderConfig, { family: 'api' }>;

const DEFAULT_API_PROVIDER: ApiAnalyzerProvider = {
  family: 'api',
  providerId: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyRef: 'openai',
  model: 'gpt-4.1-mini',
  maxImageDetail: 'auto',
};

const storedApiProvider = async (): Promise<ApiAnalyzerProvider | null> => {
  const stored = await api.config({ folder: cliWorkingDirectory, key: 'analyzer_provider' });
  if (!stored.ok || !('key' in stored.value) || stored.value.value === null) return null;
  try {
    const parsed = analyzerProviderConfigSchema.parse(JSON.parse(stored.value.value));
    return parsed.family === 'api' ? parsed : null;
  } catch {
    return null;
  }
};

const apiProviderForNotice = async (selection: AnalyzerSelection): Promise<ApiAnalyzerProvider | null> => {
  if (selection.provider !== undefined) {
    const builtIn = builtInAnalyzerProvider(selection.provider);
    if (builtIn === null || builtIn.family !== 'api') return null;
    const stored = await storedApiProvider();
    return stored?.providerId === builtIn.providerId ? stored : builtIn;
  }
  if (selection.analyzer !== undefined && selection.analyzer !== 'api') return null;
  const stored = await storedApiProvider();
  if (stored !== null) return stored;
  return selection.analyzer === 'api' ? DEFAULT_API_PROVIDER : null;
};

const rateProfileForNotice = async (folder: string, sampling: FrameSamplingOverrides): Promise<FrameRate | null> => {
  if (sampling.framesMode === 'fixed') return null;
  if (sampling.framesRate !== undefined) return sampling.framesRate;
  const config = await api.config({ folder, key: null });
  const effective = config.ok && 'effective' in config.value ? config.value.effective : undefined;
  if ((sampling.framesMode ?? effective?.frames_mode) !== 'rate') return null;
  const profile = configValueSchema.shape.frames_rate.safeParse(effective?.frames_rate);
  return profile.success ? profile.data : DEFAULT_FRAME_RATE;
};

const emitApiCostNotice = async (
  json: boolean,
  selection: AnalyzerSelection,
  folder: string,
  frames: number,
  explicitFrames: boolean,
  sampling: FrameSamplingOverrides,
): Promise<void> => {
  const selected = await apiProviderForNotice(selection);
  if (selected === null) return;
  const rateProfile = explicitFrames ? null : await rateProfileForNotice(folder, sampling);
  const estimate = apiCostSignal(selected, estimateApiTokens({ transcriptCharacters: 0, frameCount: rateProfile?.max ?? frames }));
  const signal = rateProfile === null ? estimate : {
    ...estimate,
    message: `${estimate.message} Duration-based estimate uses the profile maximum of ${rateProfile.max} frames.`,
  };
  if (json) {
    emitProgress(true, { step: 'api_cost_notice', data: signal });
    return;
  }
  process.stdout.write(`Notice: ${signal.message}\n`);
};

const facesExemplarsHuman = (data: unknown): string => {
  if (!isRecord(data)) return 'Exemplars complete';
  const cropsWritten = typeof data.cropsWritten === 'number' ? data.cropsWritten : 0;
  const filesVisited = typeof data.filesVisited === 'number' ? data.filesVisited : 0;
  const filesUnavailable = typeof data.filesUnavailable === 'number' ? data.filesUnavailable : 0;
  const cropPathsNormalized = typeof data.cropPathsNormalized === 'number' ? data.cropPathsNormalized : 0;
  const detectionsMismatched = typeof data.detectionsMismatched === 'number' ? data.detectionsMismatched : 0;
  const peopleWithoutExemplarBefore = typeof data.peopleWithoutExemplarBefore === 'number' ? data.peopleWithoutExemplarBefore : 0;
  const peopleWithoutExemplarAfter = typeof data.peopleWithoutExemplarAfter === 'number' ? data.peopleWithoutExemplarAfter : 0;
  const dryRun = data.dryRun === true;
  const limitReached = data.limitReached === true;
  return `Exemplars: wrote ${cropsWritten} crops and normalized ${cropPathsNormalized} paths over ${filesVisited} files `
    + `(${filesUnavailable} unavailable, ${detectionsMismatched} detections no longer matched), `
    + `${peopleWithoutExemplarBefore} → ${peopleWithoutExemplarAfter} people without a photo`
    + (dryRun ? ' — dry run, nothing written' : '')
    + (limitReached ? ' (limit reached)' : '');
};

const modelsListHuman = (
  data: Awaited<ReturnType<ApiClient['modelsWhisper']>> extends Result<infer T, AppError> ? T : never,
  localAi: Awaited<ReturnType<ApiClient['localAiRequirements']>> extends Result<infer T, AppError> ? T : never,
): string => {
  const lines = ['Whisper models:'];
  for (const model of data.models) {
    lines.push(`${model.active ? '*' : ' '} ${model.name} ${model.size} ${model.downloaded ? 'downloaded' : 'not downloaded'}`);
  }
  lines.push('', 'Local AI models (Ollama):');
  for (const tier of localAi.tiers) {
    const recommended = tier.recommended ? ' (recommended)' : '';
    const installed = tier.installed ? 'installed' : 'not installed';
    lines.push(`  ${tier.tag}${recommended} - ${installed} - ${tier.downloadGB} GB, needs ${tier.minTotalMemGB} GB RAM - ${localAiSupportHuman(tier.supportLevel)}`);
  }
  if (!localAi.runtimeUp) lines.push('', 'Runtime not running (starts automatically when needed).');
  return lines.join('\n');
};

const localAiSupportHuman = (supportLevel: 'ok' | 'insufficient-ram' | 'unsupported-platform'): string => {
  if (supportLevel === 'ok') return 'compatible';
  if (supportLevel === 'insufficient-ram') return 'not enough RAM';
  return 'Apple Silicon required';
};

const requirementsHuman = (data: Awaited<ReturnType<ApiClient['localAiRequirements']>> extends Result<infer T, AppError> ? T : never): string => {
  const lines = [`Your machine: ${data.machine.platform}/${data.machine.arch}, ${data.machine.totalMemGB}GB RAM`];
  lines.push(`Runtime: ${data.runtimeUp ? 'running' : 'stopped'} ${data.runtimeVersion}`);
  for (const tier of data.tiers) {
    lines.push(`${tier.tag} ${tier.label} ${tier.supportLevel}${tier.installed ? ' installed' : ''}`);
  }
  return lines.join('\n');
};

const whisperRuntimeStatusHuman = (
  data: Awaited<ReturnType<ApiClient['whisperRuntimeStatus']>> extends Result<infer T, AppError> ? T : never,
): string => {
  if (data.available) return `Whisper runtime: ${data.source ?? 'unknown'} (${data.path ?? 'unknown path'})`;
  if (!data.buildToolsAvailable) return `Whisper runtime missing; managed build requires ${data.missingBuildTools.join(' and ')}`;
  return 'Whisper runtime missing; run models whisper-runtime install';
};

const whisperRuntimeInstallHuman = (data: unknown): string => {
  if (!isRecord(data)) return 'Installed managed whisper.cpp runtime';
  return data.installed === false
    ? 'Managed whisper.cpp runtime is already installed'
    : `Installed managed whisper.cpp runtime${typeof data.path === 'string' ? ` at ${data.path}` : ''}`;
};

type BackupListOutput = Awaited<ReturnType<ApiClient['backupList']>> extends Result<infer T, AppError> ? T : never;
type BackupListItem = BackupListOutput['backups'][number];

const backupListHuman = (backups: readonly BackupListItem[]): string => {
  if (backups.length === 0) return 'No backups found';
  const rows = backups.map((backupItem) => [
    backupItem.createdAt,
    backupItem.tier,
    formatBytes(backupItem.sizeBytes),
    backupItem.appVersion,
    `global=${String(backupItem.schemaVersions.globalCatalog)},photos=${String(backupItem.schemaVersions.photos)}`,
    backupItem.remoteId,
  ].join('\t'));
  return ['DATE\tTIER\tSIZE\tAPP\tSCHEMA\tREMOTE ID', ...rows].join('\n');
};

type BackupStatusOutput = Awaited<ReturnType<ApiClient['backupStatus']>> extends Result<infer T, AppError> ? T : never;

const backupRunHuman = (data: unknown): string => {
  const parsed = remoteBackupSchema.safeParse(data);
  if (!parsed.success) return 'Backup completed';
  return `Backup completed: ${parsed.data.name} (${formatBytes(parsed.data.sizeBytes)})`;
};

const backupStatusHuman = (status: BackupStatusOutput): string => {
  const lines = [
    `enabled: ${String(status.enabled)}`,
    `provider: ${status.provider}`,
    `account: ${status.accountEmail ?? status.serviceAccountFingerprint ?? '-'}`,
    `folder: ${status.folderName}`,
    `indicator: ${status.indicator}`,
    `last success: ${status.lastSuccessAt ?? '-'}`,
    `next due: ${status.nextDueAt ?? '-'}`,
    `last error: ${status.lastErrorCode ?? '-'}`,
    `retention: keep last ${String(status.keepLast)}, weekly ${String(status.keepWeekly)}`,
    `optional tier: ${String(status.includeOptional)}`,
  ];
  if (status.connection !== null) {
    lines.push(`connection: ${status.connection.accountEmail ?? '-'} / ${status.connection.driveName ?? 'My Drive'}`);
  }
  return lines.join('\n');
};

const backupRestoreConfirmationHuman = (backupItem: BackupListItem): string =>
  `tier: ${backupItem.tier}\ndate: ${backupItem.createdAt}\nsize: ${String(backupItem.sizeBytes)}\n`;

const backupRestoreHuman = (data: unknown): string => {
  const parsed = backupRestoreOutputSchema.safeParse(data);
  if (!parsed.success) return 'Restore complete. Restart the app before continuing.';
  return `Restored ${parsed.data.restored.remoteId}. Restart the app before continuing.`;
};

const statusHuman = (data: Awaited<ReturnType<ApiClient['status']>> extends Result<infer T, AppError> ? T : never): string =>
  `Completed: ${data.summary.completed}\nIn Progress: ${data.summary.inProgress}\nPending: ${data.summary.pending}\nError: ${data.summary.error}`;

const resetHuman = (data: Awaited<ReturnType<ApiClient['resetAll']>> extends Result<infer T, AppError> ? T : never): string =>
  `Cleared ${data.cleared} video records`;

const checkHuman = (data: Awaited<ReturnType<ApiClient['check']>> extends Result<infer T, AppError> ? T : never): string => {
  if (data.hasNestedDatabases) return `Nested databases found:\n${data.nestedPaths.join('\n')}`;
  if (data.ownNestedPaths.length > 0) {
    return `No foreign nested databases found; ${String(data.ownNestedPaths.length)} nested catalogs of this app`;
  }
  return 'No nested databases found';
};

const scanHuman = (data: Awaited<ReturnType<ApiClient['scan']>> extends Result<infer T, AppError> ? T : never): string =>
  `Found ${data.summary.total} video files`;

const indexStatusHuman = (data: Awaited<ReturnType<ApiClient['indexStatus']>> extends Result<infer T, AppError> ? T : never): string => {
  const lines = [
    `Database: ${data.databasePath}`,
    ...(data.durability.degraded || data.durability.pendingWrites
      ? [`Durability: degraded=${String(data.durability.degraded)} pendingWrites=${String(data.durability.pendingWrites)} lastError=${data.durability.lastErrorCode ?? '-'}`]
      : []),
    `Folders: ${data.counts.folders}`,
    `Files: ${data.counts.files}`,
    `Analyses: ${data.counts.analyses}`,
    `Estimated Gemini spend (${data.currentMonthSpend.month}): $${data.currentMonthSpend.estimatedCostUsd.toFixed(4)} (${String(data.currentMonthSpend.entries)} analyses)`,
  ];
  if (data.latestRun !== null) {
    const finished = data.latestRun.finishedAt ?? 'running';
    lines.push(
      `Latest drive run: ${data.latestRun.root} folders=${data.latestRun.foldersDone}/${data.latestRun.foldersTotal} files=${data.latestRun.filesDone} skipped=${data.latestRun.filesSkipped} failed=${data.latestRun.filesFailed} finished=${finished}`,
    );
  }
  for (const folder of data.folders) lines.push(`  ${folder.displayName} -> ${folder.currentPath}`);
  return lines.join('\n');
};

const indexRebuildHuman = (data: Awaited<ReturnType<ApiClient['indexRebuild']>> extends Result<infer T, AppError> ? T : never): string =>
  `Reconciled ${data.reconciledFolders} folders, imported ${data.importedFiles} files`;

const tagsListHuman = (data: Awaited<ReturnType<ApiClient['listTags']>> extends Result<infer T, AppError> ? T : never): string =>
  data.tags.length === 0 ? 'No tags found' : data.tags.map((tag) => `${tag.name}\t${tag.count}`).join('\n');

const tagsAliasHuman = (data: Awaited<ReturnType<ApiClient['aliasTag']>> extends Result<infer T, AppError> ? T : never): string =>
  `Aliased ${data.alias} -> ${data.canonical}; remapped ${data.remappedFiles} files`;

const tagsSuggestAliasesHuman = (data: Awaited<ReturnType<ApiClient['suggestTagAliases']>> extends Result<infer T, AppError> ? T : never): string => {
  if (data.proposals.length === 0) return 'No alias proposals';
  const lines = data.proposals.map((proposal) =>
    `${proposal.from} (${proposal.fromCount}) -> ${proposal.to} (${proposal.toCount})\t${proposal.rule}`);
  lines.push(`${data.proposals.length} proposals. Apply one with: ai-video-cataloger tags alias <from> <to>`);
  return lines.join('\n');
};

const searchHuman = (data: Awaited<ReturnType<ApiClient['search']>> extends Result<infer T, AppError> ? T : never): string => {
  if (data.results.length === 0) return 'No results found';
  const rows = data.results.map((result) => {
    const offline = result.folder.online ? '' : ' [drive not connected]';
    return [
      `${result.folder.currentPath}/${result.fileName}${offline}`,
      result.finalName ?? result.fileName,
      result.capturedAt ?? '',
      result.place?.name ?? '',
      result.snippet.replace(/<\/?mark>/g, ''),
    ].join('\t');
  });
  return [...rows, `${data.count} of ${data.total} result(s)`].join('\n');
};

type LibraryHideResult = Awaited<ReturnType<ApiClient['libraryHide']>> extends Result<infer T, AppError> ? T : never;
type LibraryTrashResult = Awaited<ReturnType<ApiClient['libraryTrash']>> extends Result<infer T, AppError> ? T : never;
type LibraryTrashPlan = Extract<LibraryTrashResult, { kind: 'plan' }>;

const libraryHideHuman = (verb: string, data: LibraryHideResult): string =>
  `${verb} ${data.changed} of ${data.requested} file(s); unchanged ${data.unchanged}`;

const libraryTrashPlanHuman = (data: LibraryTrashPlan): string => {
  const roots = data.roots.map((root) => `${root.displayName}\t${root.currentPath}\t${root.writable ? 'writable' : 'read-only'}\t${root.fileCount}`).join('\n');
  return [`Plan: ${data.total} file(s) (${data.videoCount} video, ${data.photoCount} photo)`, roots].filter((line) => line.length > 0).join('\n');
};

const libraryTrashSummaryHuman = (data: unknown): string => {
  const parsed = libraryTrashSummarySchema.safeParse(data);
  if (!parsed.success) return 'Library trash complete';
  return `Moved ${parsed.data.filesTrashed} file(s) to Trash; failed ${parsed.data.filesFailed}; not attempted ${parsed.data.filesNotAttempted}; deleted ${parsed.data.analysesDeleted} analysis record(s) and ${parsed.data.artifactPathsDeleted} artifact path(s)`;
};

const libraryTrashErrorHuman = (error: AppError): string | null => {
  const summary = libraryTrashSummaryOfDetails(error.details);
  return summary === null ? null : libraryTrashSummaryHuman(summary);
};

const variantNdjsonRow = (variant: VariantListItem) => ({
  configId: variant.configId,
  descriptor: variant.descriptor,
  ...(variant.frameCount === undefined ? {} : { frameCount: variant.frameCount }),
  selected: variant.selected,
  createdAt: variant.createdAt,
  analyzer: variant.analyzer,
  model: variant.model,
  ...(variant.estimatedCostUsd === null ? {} : { estimatedCostUsd: variant.estimatedCostUsd }),
});

const variantsListHuman = (data: VariantsListOutput): string => {
  if (data.variants.length === 0) return 'No analysis variants found';
  const rows = data.variants.map((variant) => [
    variant.selected ? '*' : '',
    variant.configId,
    variant.analyzer ?? '-',
    variant.model ?? '-',
    variant.createdAt,
    variant.estimatedCostUsd === null ? '-' : `$${variant.estimatedCostUsd.toFixed(4)}`,
  ].join('\t'));
  return [
    'SELECTED\tCONFIG\tANALYZER\tMODEL\tCREATED\tESTIMATED COST (USD)',
    ...rows,
  ].join('\n');
};

const warnIgnoredFolderConfig = (key: string, ignoredFolderValue: string | null): void => {
  if (ignoredFolderValue === null) return;
  emitWarning(`ignoring the folder override ${key}=${ignoredFolderValue}; this key is app-wide and resolves from ${cliHomeDirectory}`);
};

const configGetHuman = (data: Awaited<ReturnType<ApiClient['config']>> extends Result<infer T, AppError> ? T : never): string => {
  if ('key' in data) return `${data.key}=${data.effectiveValue}`;
  return CONFIG_KEYS.map((key) => `${key}=${data.effective[key]}`).join('\n');
};

const processHuman = (data: unknown): string => {
  if (isRecord(data) && typeof data.video === 'string') {
    const estimate = data.costEstimate;
    const cost = isRecord(estimate) && typeof estimate.estimatedCostUsd === 'number'
      ? `; estimated Gemini cost $${estimate.estimatedCostUsd.toFixed(4)} USD`
      : '';
    return `Completed ${data.video}${cost}`;
  }
  return 'Completed processing';
};

const processDriveHuman = (data: unknown): string => {
  if (!isRecord(data)) return 'Completed drive processing';
  const done = typeof data.filesDone === 'number' ? data.filesDone : 0;
  const skipped = typeof data.filesSkipped === 'number' ? data.filesSkipped : 0;
  const failed = typeof data.filesFailed === 'number' ? data.filesFailed : 0;
  const cost = isRecord(data.costEstimate) && typeof data.costEstimate.estimatedCostUsd === 'number'
    ? ` estimated-cost=$${data.costEstimate.estimatedCostUsd.toFixed(4)} USD`
    : '';
  const passes = [driveFacesSummaryLine(data.faces), drivePetsSummaryLine(data.pets)]
    .map((line) => (line === null ? '' : ` — ${line}`))
    .join('');
  return `Drive run complete: done=${done} skipped=${skipped} failed=${failed}${cost}${passes}`;
};

const materializeHuman = (data: unknown): string => {
  if (!isRecord(data)) return 'Completed materialize';
  const materialized = typeof data.filesMaterialized === 'number' ? data.filesMaterialized : 0;
  const unchanged = typeof data.filesUnchanged === 'number' ? data.filesUnchanged : 0;
  const skipped = typeof data.filesSkipped === 'number' ? data.filesSkipped : 0;
  const failed = typeof data.filesFailed === 'number' ? data.filesFailed : 0;
  const foldersTotal = typeof data.foldersTotal === 'number' ? data.foldersTotal : 0;
  const elapsedS = typeof data.elapsedMs === 'number' ? (data.elapsedMs / 1000).toFixed(1) : '0.0';
  const lines = [
    `Materialized ${materialized} files, ${unchanged} already current, ${skipped} skipped, `
    + `${failed} failed across ${foldersTotal} folders in ${elapsedS}s`,
  ];
  const collisions = typeof data.collisions === 'number' ? data.collisions : 0;
  if (collisions > 0) lines.push(`Name collisions resolved with a numeric suffix: ${collisions}`);
  if (data.dryRun === true) lines.push('Dry run: nothing was written.');
  const foldersNotWritable = typeof data.foldersNotWritable === 'number' ? data.foldersNotWritable : 0;
  if (foldersNotWritable > 0) lines.push(`Folders still read-only: ${foldersNotWritable}`);
  return lines.join('\n');
};

const thumbnailsHuman = (data: unknown): string => {
  const parsed = thumbnailsSummarySchema.safeParse(data);
  if (!parsed.success) return 'Thumbnail generation complete';
  const { generated, fromFrame, fromSource, skipped, failed, filesScanned, gridGenerated, gridSkipped, gridFailed } = parsed.data;
  return `Thumbnails: generated=${generated} (frame=${fromFrame}, video=${fromSource}) skipped=${skipped} failed=${failed} over ${filesScanned} files`
    + ` | grid: generated=${gridGenerated} skipped=${gridSkipped} failed=${gridFailed}`;
};

const gpsBackfillHuman = (data: unknown): string => {
  const parsed = gpsBackfillSummarySchema.safeParse(data);
  if (!parsed.success) return 'GPS backfill complete';
  const summary = parsed.data;
  const lines = [
    summary.dryRun ? 'GPS backfill (dry run):' : 'GPS backfill:',
    `Files considered: ${summary.filesConsidered} of ${summary.filesTotal} (camera-protected: ${summary.skipped.cameraGps}, manual-protected: ${summary.skipped.manualGps})`,
    `Matched: visit=${summary.matched.visit} activity=${summary.matched.activity} path=${summary.matched.path} unmatched=${summary.unmatched}`,
    `Accuracy median=${summary.accuracy.medianM ?? '-'}m p90=${summary.accuracy.p90M ?? '-'}m`,
    `Written: ${summary.written}, unchanged: ${summary.unchanged}`,
    `Skipped: offline=${summary.skipped.offline} noCapturedAt=${summary.skipped.noCapturedAt}`,
    `Places: resolved=${summary.places.resolved} unresolved=${summary.places.unresolved} skippedNoDataset=${summary.places.skippedNoDataset}`,
  ];
  if (summary.skewSuspicious > 0) lines.push(`Filename/capture-time skew flagged on ${summary.skewSuspicious} files`);
  return lines.join('\n');
};

const downloadedHuman = (data: unknown, model: string): string => {
  if (isRecord(data) && data.skipped === true) return `Model already downloaded: ${model}`;
  return `Downloaded ${model}`;
};

const installedHuman = (data: unknown, tag: string): string => {
  if (isRecord(data) && typeof data.tag === 'string') return `Installed ${data.tag}`;
  return `Installed ${tag}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(1)} MiB`;
  return `${(mib / 1024).toFixed(1)} GiB`;
};

const emitDriveEvent = (json: boolean, type: DriveEventStep, data: unknown): void => {
  if (!json) return;
  process.stdout.write(driveEventLine(type, data, new Date().toISOString()));
};

const startKeepAwake = (enabled: boolean): ChildProcess | null => {
  if (!enabled || process.platform !== 'darwin') return null;
  try {
    const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    child.on('error', () => undefined);
    return child;
  } catch {
    return null;
  }
};

const validateProcessPath = async (inputPath: string): Promise<
  | { ok: true; value: string }
  | { ok: false; error: AppError; data: { path: string; extension?: string; supportedExtensions?: readonly string[] } }
> => {
  const absolutePath = path.resolve(cliWorkingDirectory, inputPath);
  let fileStat;
  try {
    fileStat = await stat(absolutePath);
  } catch {
    return {
      ok: false,
      error: appError('file_not_found', `File not found: ${absolutePath}`),
      data: { path: absolutePath },
    };
  }
  const extension = path.extname(absolutePath).toLowerCase();
  if (!VIDEO_EXTENSIONS.some((supported) => supported === extension)) {
    return {
      ok: false,
      error: appError('invalid_file_type', `Not a video file: ${absolutePath}`),
      data: { path: absolutePath, extension, supportedExtensions: VIDEO_EXTENSIONS },
    };
  }
  if (!fileStat.isFile()) {
    return {
      ok: false,
      error: appError('not_a_file', `Path is not a file: ${absolutePath}`),
      data: { path: absolutePath },
    };
  }
  return { ok: true, value: absolutePath };
};

const validateProcessRoot = async (inputPath: string): Promise<
  | { ok: true; value: string }
  | { ok: false; error: AppError; data: { path: string } }
> => {
  const absolutePath = path.resolve(cliWorkingDirectory, inputPath);
  let rootStat;
  try {
    rootStat = await stat(absolutePath);
  } catch {
    return {
      ok: false,
      error: appError('folder_not_found', `Root not found: ${absolutePath}`),
      data: { path: absolutePath },
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      error: appError('not_a_directory', `Root is not a directory: ${absolutePath}`),
      data: { path: absolutePath },
    };
  }
  return { ok: true, value: absolutePath };
};

const confirmReset = async (message: string): Promise<boolean> => {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`${message} [y/N] `);
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    prompt.close();
  }
};

const fatalExitCode = await runProgram(
  () => program.parseAsync(process.argv),
  () => app.dispose(),
  (message) => process.stderr.write(message),
);
if (fatalExitCode !== null) process.exitCode = fatalExitCode;
