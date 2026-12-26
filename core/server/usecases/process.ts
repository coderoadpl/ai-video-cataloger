import {
  WHISPER_MODES,
  CONFIG_DEFAULTS,
  appError,
  buildConfigDescriptor,
  configDescriptorSchema,
  configId,
  effectiveFrameCount,
  frameSamplingModeSchema,
  geminiCostEstimateFromUsage,
  normalizeTagList,
  ok,
  analysisLanguagesAreCurrent,
  resolveDescriptorLanguages,
  spendLedgerEntrySchema,
  spendMonth,
  type AppConfig,
  type AppError,
  type AnalyzerProviderConfig,
  type ConfigDescriptor,
  type FrameRate,
  type FrameSampling,
  type FrameSamplingMode,
  type GeminiPricingMode,
  type GeminiCostEstimate,
  type GeminiUsageAccounting,
  type Result,
  type Video,
  type WhisperModelName,
} from '@core/domain/index.js';
import {
  analyzerBackendSchema,
  configValueSchema,
  outputLanguageSchema,
  uiLanguageSchema,
  whisperLanguageSchema,
} from '@core/domain/config.js';
import { whisperModelNameSchema } from '@core/domain/models.js';
import {
  analyzerProviderConfigSchema,
  builtInAnalyzerProvider,
  legacyAnalyzerProvider,
  type AnalyzerProviderId,
} from '@core/domain/providers.js';
import { z } from 'zod';

import {
  JOB_CANCELLED_ERROR_MESSAGE,
  type AnalysisOutput,
  type AnalyzerBatchPort,
  type AnalyzerPort,
  type AnalyzerTranscript,
  type CatalogRepository,
  type CatalogRepositoryFactory,
  type ConfigStore,
  type FaceEnginePort,
  type FileSystemPort,
  type GlobalCatalogStore,
  type JobExecutionContext,
  type JobProgress,
  type JobsPort,
  type MediaPort,
  type PetEnginePort,
  type MediaProbe,
  type ModelDownloadPort,
  type SpendLedgerPort,
  type TranscriberPort,
} from '../ports.js';
import {
  artifactPaths,
  isSupportedVideoExtension,
  missingFramesWarning,
  summaryDataSchema,
  type SummaryData,
} from './shared.js';
import { artifactRootFor, folderArtifactRoot, prepareArtifactRootForWrite, type ArtifactRoot } from './artifact-root.js';
import { analyzedCanonicalIsReachable } from './canonical-reachability.js';
import {
  materializeSelectedVariantProjection,
  persistedRateFrameCount,
  reusableFramesArtifact,
  reusableTranscriptArtifact,
  selectedVariantProjectionSource,
  sharedArtifactPaths,
  variantArtifactPaths,
  variantProjectionSource,
  type VariantArtifactPaths,
} from './artifact-store.js';
import { filterTranscript, parseRichSegments } from './transcript-hallucinations.js';
import { resolveConfigValues } from './config-resolution.js';
import { resolveFolderIntoIndex, upsertProcessedVariant } from './catalog-index.js';
import { finalVideoName, normalizeKebabSlug, uniqueFilename } from './final-name.js';
import { ensureGridThumbnail, generateThumbnail, storedAnalysisFramePath } from './thumbnail.js';

const TOTAL_STEPS = 5;
const DEFAULT_LOCAL_TIMEOUT_SECONDS = 300;

export interface ProcessDeps {
  catalogs: CatalogRepositoryFactory;
  config: ConfigStore;
  fs: FileSystemPort;
  media: MediaPort;
  transcriber: TranscriberPort;
  analyzer: AnalyzerPort;
  analyzerBatch?: AnalyzerBatchPort | undefined;
  globalCatalog?: GlobalCatalogStore | undefined;
  spendLedger?: SpendLedgerPort | undefined;
  downloads?: ModelDownloadPort | undefined;
  faceEngine?: FaceEnginePort | undefined;
  petEngine?: PetEnginePort | undefined;
  jobs?: JobsPort | undefined;
}

export interface ProcessPipelineInput {
  videoPath: string;
  frames: number;
  framesExplicit?: boolean | undefined;
  framesMode?: FrameSamplingMode | undefined;
  framesRate?: FrameRate | undefined;
  skipRename: boolean;
  skipRenameExplicit?: boolean | undefined;
  verbose: boolean;
  timeout: number;
  timeoutExplicit?: boolean | undefined;
  whisper: AppConfig['whisper_mode'];
  whisperExplicit?: boolean | undefined;
  whisperModel: WhisperModelName;
  whisperModelExplicit?: boolean | undefined;
  whisperLanguage?: AppConfig['whisper_language'] | undefined;
  whisperLanguageExplicit?: boolean | undefined;
  analyzer?: AppConfig['analyzer_backend'] | 'api' | undefined;
  provider?: AnalyzerProviderId | undefined;
  localModel?: string | undefined;
  force?: boolean | undefined;
  batch?: ProcessBatchContext | undefined;
  precomputedAnalysis?: PrecomputedAnalysis | undefined;
}

const processConfigIdentitySchema = z.object({
  descriptor: configDescriptorSchema,
  configId: z.string().regex(/^cfg_[0-9a-f]{12}$/),
}).strict().superRefine((identity, context) => {
  if (configId(identity.descriptor) !== identity.configId) {
    context.addIssue({ code: 'custom', path: ['configId'], message: 'configId does not match descriptor' });
  }
});

export type ProcessConfigIdentity = z.output<typeof processConfigIdentitySchema>;

export interface PrecomputedAnalysis {
  analysis: AnalysisOutput;
  pricingMode: GeminiPricingMode;
  model: string;
  configIdentity: ProcessConfigIdentity;
}

export interface ProcessCompletedOutput {
  video: string;
  path: string;
  status: 'completed';
  configId: string;
  selectedConfigId: string;
  snapshotSkipped?: boolean;
  costEstimate?: GeminiCostEstimate;
}

type PipelineCompletedOutput = Omit<ProcessCompletedOutput, 'configId' | 'selectedConfigId'>;

export interface ParsedAnalysis {
  description: string;
  suggestedFilename: string;
  fullAnalysis: string;
  tags: string[];
}

type ResumeStage = 'frames' | 'audio' | 'transcribe' | 'analyze' | 'rename' | 'done';

interface ProcessBatchContext {
  current: number;
  total: number;
  runId?: string | undefined;
}

export const processVideoPipeline = async (
  deps: ProcessDeps,
  input: ProcessPipelineInput,
  progress?: JobExecutionContext,
): Promise<Result<ProcessCompletedOutput, AppError>> => {
  const notCancelled = cancellationBoundary(progress);
  if (!notCancelled.ok) return notCancelled;
  const validation = await validateVideoPath(deps.fs, input.videoPath);
  if (!validation.ok) return validation;
  const videoPath = validation.value;
  const folder = deps.fs.dirname(videoPath);
  const resolved = await resolveProcessOptions(deps.config, folder, input);
  if (!resolved.ok) return resolved;
  const identityInput = resolved.value.precomputedAnalysis?.configIdentity ?? processConfigIdentity(
    resolved.value,
    deps.analyzer.promptVersion(resolved.value.analyzer.provider),
  );
  const parsedIdentity = processConfigIdentitySchema.safeParse(identityInput);
  if (!parsedIdentity.success) {
    return { ok: false, error: appError('validation', 'Invalid process configuration identity', parsedIdentity.error.issues) };
  }
  const identity = parsedIdentity.data;
  const fingerprint = await deps.fs.partialContentHash(videoPath);
  if (!fingerprint.ok) return fingerprint;
  const repository = await deps.catalogs.open(folder);
  if (!repository.ok) return repository;
  try {
    const video = await findOrCreateVideo(deps, repository.value, videoPath);
    if (!video.ok) return video;

    const skipped = await alreadyIndexed(
      deps,
      folder,
      videoPath,
      deps.globalCatalog === undefined ? null : fingerprint.value,
      identity.configId,
      identity.descriptor,
      resolved.value.analyzer.uiLanguage,
      input.force === true,
      progress,
    );
    if (!skipped.ok) return skipped;
    if (skipped.value.selectedConfigId !== null) {
      return ok({
        ...completedOutput(deps.fs, video.value),
        configId: identity.configId,
        selectedConfigId: skipped.value.selectedConfigId,
      });
    }
    const root = await prepareArtifactRootForWrite(deps.fs, folder, artifactRootFor(deps.fs, folder, repository.value.writable()));
    if (!root.ok) return root;
    const force = input.force === true || skipped.value.languageStale;
    const indexedFingerprint = deps.globalCatalog === undefined ? null : fingerprint.value;
    const sampling = await prepareSample(deps, root.value, video.value, resolved.value.sampling, indexedFingerprint, identity, force, progress?.signal);
    const afterProbe = cancellationBoundary(progress);
    if (!afterProbe.ok) return afterProbe;
    if (!sampling.ok) {
      if (!isJobCancelled(sampling.error) && !preservesCatalog(sampling.error)) {
        await repository.value.updateVideoStatus(video.value.id, 'error', sampling.error.message);
      }
      return sampling;
    }
    const options = pipelineOptions(
      deps.fs,
      root.value,
      repository.value.writable(),
      resolved.value,
      indexedFingerprint,
      identity,
      force,
      sampling.value,
    );

    const runResult = await runPipelineSteps(deps, repository.value, video.value, options, progress);
    if (!runResult.ok) {
      if (!isJobCancelled(runResult.error) && !preservesCatalog(runResult.error)) {
        await repository.value.updateVideoStatus(video.value.id, 'error', runResult.error.message);
      }
      return runResult;
    }

    const recorded = await recordGlobalCatalog(deps, repository.value, options, runResult.value, progress);
    if (!recorded.ok) return recorded;
    await ensureCompletedThumbnail(deps, options, runResult.value.path, recorded.value.finalName, progress?.signal);
    if (input.batch === undefined || progress?.signal.aborted === true) {
      const flushed = await flushGlobalCatalog(deps);
      if (!flushed.ok) return flushed;
    }
    const afterThumbnail = cancellationBoundary(progress);
    if (!afterThumbnail.ok) return afterThumbnail;
    return ok({
      ...runResult.value,
      configId: identity.configId,
      selectedConfigId: recorded.value.selectedConfigId,
      snapshotSkipped: recorded.value.snapshotSkipped,
    });
  } finally {
    await repository.value.close();
  }
};

export const checkProcessPrerequisites = async (
  deps: ProcessDeps,
  input: ProcessPipelineInput,
): Promise<Result<void, AppError>> => {
  const validation = await validateVideoPath(deps.fs, input.videoPath);
  if (!validation.ok) return validation;
  const folder = deps.fs.dirname(validation.value);
  const resolved = await resolveProcessOptions(deps.config, folder, input);
  if (!resolved.ok) return resolved;

  const media = await deps.media.dependencies();
  if (!media.ok) return prerequisitesFailure(media.error.message, media.error);
  const required = [...media.value];
  if (resolved.value.whisper === 'local') {
    const transcriber = await deps.transcriber.dependency({
      mode: resolved.value.whisper,
      model: resolved.value.whisperModel,
      apiBaseUrl: resolved.value.whisperApiBaseUrl,
      apiModel: resolved.value.whisperApiModel,
      binaryPath: resolved.value.whisperBinaryPath,
    });
    if (!transcriber.ok) return prerequisitesFailure(transcriber.error.message, transcriber.error);
    required.push(transcriber.value);
  } else if (resolved.value.whisper === 'api') {
    const transcriber = await deps.transcriber.dependency({
      mode: resolved.value.whisper,
      model: resolved.value.whisperModel,
      apiBaseUrl: resolved.value.whisperApiBaseUrl,
      apiModel: resolved.value.whisperApiModel,
      binaryPath: resolved.value.whisperBinaryPath,
    });
    if (!transcriber.ok) return prerequisitesFailure(transcriber.error.message, transcriber.error);
    if (!transcriber.value.available) {
      return {
        ok: false,
        error: appError('missing_api_key', 'OPENAI_API_KEY environment variable is required when using OpenAI Whisper API'),
      };
    }
    required.push(transcriber.value);
  }
  const analyzer = await deps.analyzer.dependency({
    backend: resolved.value.analyzer.backend,
    provider: resolved.value.analyzer.provider,
  });
  if (!analyzer.ok) return prerequisitesFailure(analyzer.error.message, analyzer.error);
  if (
    resolved.value.analyzer.provider.family === 'local'
    && !analyzer.value.available
    && analyzer.value.name === resolved.value.analyzer.provider.modelTag
  ) {
    return {
      ok: false,
      error: appError(
        'model_not_installed',
        `Local AI model "${resolved.value.analyzer.provider.modelTag}" is not installed. Run: ai-video-cataloger models pull ${resolved.value.analyzer.provider.modelTag}`,
      ),
    };
  }
  required.push(analyzer.value);
  const missing = required.filter((entry) => !entry.available).map((entry) => entry.name);
  if (missing.length > 0) {
    return prerequisitesFailure(
      `Missing prerequisite: ${missing.join(', ')}. Run: ai-video-cataloger setup`,
      { missing },
    );
  }
  return ok(undefined);
};

export const parseAnalysisResponse = (response: string): Result<ParsedAnalysis, AppError> => {
  const lines = response.trim().split('\n');
  let description = '';
  let suggestedFilename = '';
  let tags: string[] = [];
  let capturingDescription = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const upper = trimmed.toUpperCase();
    if (upper.startsWith('DESCRIPTION:')) {
      description = trimmed.slice('DESCRIPTION:'.length).trim();
      capturingDescription = true;
    } else if (upper.startsWith('FILENAME:')) {
      suggestedFilename = normalizeKebabSlug(trimmed.slice('FILENAME:'.length));
      capturingDescription = false;
    } else if (upper.startsWith('TAGS:')) {
      tags = parseTagsLine(trimmed.slice('TAGS:'.length));
      capturingDescription = false;
    } else if (capturingDescription && trimmed.length > 0 && !upper.startsWith('FILENAME') && !upper.startsWith('TAGS')) {
      description = `${description} ${trimmed}`.trim();
    }
  }

  if (suggestedFilename.length === 0) {
    return {
      ok: false,
      error: appError('analysis_parse_failed', 'Failed to parse analysis response: no FILENAME line found'),
    };
  }

  return ok({
    description: description.length === 0 ? response.trim().slice(0, 500) : description.trim(),
    suggestedFilename,
    fullAnalysis: response,
    tags,
  });
};

export const parseTagsLine = (value: string): string[] => {
  const hasSeparators = value.includes(',') || value.includes(';');
  return normalizeTagList(hasSeparators ? value.split(/[;,]/) : value.split(/\s+/));
};

const validateVideoPath = async (fs: FileSystemPort, inputPath: string): Promise<Result<string, AppError>> => {
  const videoPath = fs.resolve(inputPath);
  const exists = await fs.exists(videoPath);
  if (!exists.ok) return exists;
  if (!exists.value) return { ok: false, error: appError('file_not_found', `File not found: ${videoPath}`) };
  if (!isSupportedVideoExtension(fs.extname(videoPath))) {
    return { ok: false, error: appError('invalid_file_type', `Unsupported video file type: ${videoPath}`) };
  }
  const file = await fs.isFile(videoPath);
  if (!file.ok) return file;
  if (!file.value) return { ok: false, error: appError('not_a_file', `Not a file: ${videoPath}`) };
  return ok(videoPath);
};

const findOrCreateVideo = async (
  deps: ProcessDeps,
  repository: CatalogRepository,
  videoPath: string,
): Promise<Result<Video, AppError>> => {
  const existing = await repository.findVideoByPath(videoPath);
  if (!existing.ok) return existing;
  if (existing.value !== null) return ok(existing.value);

  const hash = await deps.fs.partialContentHash(videoPath);
  if (!hash.ok) return hash;
  if (hash.value !== null) {
    const byHash = await repository.findVideoByHash(hash.value);
    if (!byHash.ok) return byHash;
    if (byHash.value !== null) return repository.updateVideoPath(byHash.value.id, videoPath);
  }

  const stat = await deps.fs.stat(videoPath);
  if (!stat.ok) return stat;
  const now = new Date().toISOString();
  return repository.createVideo({
    originalPath: videoPath,
    originalName: deps.fs.basename(videoPath),
    newName: null,
    fileHash: hash.value ?? `${stat.value.size}:${stat.value.mtimeMs}:${deps.fs.basename(videoPath)}`,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    errorMessage: null,
  });
};

const runPipelineSteps = async (
  deps: ProcessDeps,
  repository: CatalogRepository,
  initialVideo: Video,
  resolved: PipelineOptions,
  progress?: JobExecutionContext,
): Promise<Result<PipelineCompletedOutput, AppError>> => {
  let video = initialVideo;
  let stage = await resumeStage(deps, video, resolved, progress);
  if (!stage.ok) return stage;
  if (stage.value === 'done') return ok(completedOutput(deps.fs, video));

  if (resolved.native) return runNativePipeline(deps, repository, video, resolved, stage.value, progress);

  const paths = pipelineArtifactPaths(deps.fs, resolved, video);
  let currentFramePaths: string[] | null = null;

  if (stage.value === 'frames') {
    const progressResult = await report(progress, 'extracting_frames', 1, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const frames = await deps.media.extractFrames({
      videoPath: video.originalPath,
      outputDirectory: paths.framesDir,
      frameCount: resolved.sample.count,
      ...(resolved.sample.probe === null ? {} : { durationSeconds: resolved.sample.probe.duration }),
      signal: progress?.signal,
    });
    const notCancelled = cancellationBoundary(progress);
    if (!notCancelled.ok) return notCancelled;
    if (!frames.ok) return frames;
    currentFramePaths = frames.value.framePaths;
    if (frames.value.missingFrames !== undefined) {
      const warned = await reportWarning(
        progress, 'extracting_frames', missingFramesWarning(frames.value), video.originalPath, resolved.batch,
      );
      if (!warned.ok) return warned;
    }
    const updated = await repository.updateVideoStatus(video.id, 'frames_extracted', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('audio');
  }

  const transcriptBeforeAudio = await readTranscript(deps.fs, paths.transcriptPath);
  if (!transcriptBeforeAudio.ok) return transcriptBeforeAudio;
  if ((stage.value === 'audio' || stage.value === 'transcribe') && transcriptBeforeAudio.value !== null) {
    const updated = await repository.updateVideoStatus(video.id, 'transcribed', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('analyze');
  }

  let audioPath: string | null = null;
  let skipTranscription = resolved.whisper === 'skip';
  if (stage.value === 'audio' && resolved.whisper === 'skip') {
    const progressResult = await report(progress, 'extracting_audio', 2, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const updated = await repository.updateVideoStatus(video.id, 'audio_extracted', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('transcribe');
  }

  if (stage.value === 'audio') {
    const progressResult = await report(progress, 'extracting_audio', 2, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const extracted = await deps.media.extractAudio({
      videoPath: video.originalPath,
      outputPath: tempAudioPath(deps.fs, video.originalPath),
      signal: progress?.signal,
    });
    const notCancelled = cancellationBoundary(progress);
    if (!notCancelled.ok) return notCancelled;
    if (!extracted.ok) return extracted;
    audioPath = extracted.value.audioPath;
    skipTranscription = !extracted.value.hasAudio;
    const updated = await repository.updateVideoStatus(video.id, 'audio_extracted', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('transcribe');
  }

  if (stage.value === 'transcribe') {
    const progressResult = await report(progress, 'transcribing_audio', 3, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const transcript = await transcribe(
      deps,
      video.originalPath,
      resolved,
      paths.transcriptPath,
      paths.transcriptJsonPath,
      audioPath,
      skipTranscription,
      progress?.signal,
    );
    const notCancelled = cancellationBoundary(progress);
    if (!notCancelled.ok) return notCancelled;
    if (!transcript.ok) return transcript;
    if (resolved.whisper !== 'skip' && !skipTranscription) {
      const filterReported = await reportTranscriptFilter(
        progress,
        video.originalPath,
        resolved.batch,
        transcript.value,
      );
      if (!filterReported.ok) return filterReported;
    }
    const updated = await repository.updateVideoStatus(video.id, 'transcribed', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('analyze');
  }

  let parsed: ParsedAnalysis | null = null;
  if (stage.value === 'analyze') {
    const progressResult = await report(progress, 'analyzing_with_claude', 4, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const frames = currentFramePaths === null ? await existingFrames(deps.fs, paths.framesDir) : ok(currentFramePaths);
    if (!frames.ok) return frames;
    if (frames.value.length === 0) {
      return { ok: false, error: appError('processing_error', 'No frames found for analysis') };
    }
    const transcript = await readFilteredTranscript(deps.fs, paths.transcriptPath, paths.transcriptJsonPath);
    if (!transcript.ok) return transcript;
    const warnings: string[] = [];
    const analyzed = await deps.analyzer.analyze({
      videoPath: video.originalPath,
      framePaths: frames.value,
      transcript: transcript.value,
      backend: resolved.analyzer.backend,
      localModel: resolved.analyzer.localModel,
      outputLanguage: resolved.analyzer.outputLanguage,
      tagLanguage: resolved.analyzer.tagLanguage,
      uiLanguage: resolved.analyzer.uiLanguage,
      provider: resolved.analyzer.provider,
      timeoutSeconds: resolved.analyzer.timeoutSeconds,
      verbose: resolved.verbose,
      signal: progress?.signal,
      onWarning: (warning) => warnings.push(warning),
    });
    for (const warning of warnings) {
      const reported = await reportWarning(progress, 'analyzing_with_claude', warning, video.originalPath, resolved.batch);
      if (!reported.ok) return reported;
    }
    const notCancelled = cancellationBoundary(progress);
    if (!notCancelled.ok) return notCancelled;
    if (!analyzed.ok) return analyzed;
    const debug = await writeDebugLog(deps.fs, paths.debugLogPath, {
      video,
      framePaths: frames.value,
      rawResponse: analyzed.value.rawResponse,
      provider: resolved.analyzer.provider,
    });
    if (!debug.ok) return debug;
    const afterDebug = cancellationBoundary(progress);
    if (!afterDebug.ok) return afterDebug;
    const parsedResult = parseAnalysisResponse(analyzed.value.rawResponse);
    if (!parsedResult.ok) return parsedResult;
    parsed = parsedResult.value;
    const summary = await writeSummary(deps.fs, video.originalPath, paths.summaryJsonPath, paths.summaryPath, {
      schemaVersion: 1,
      description: parsed.description,
      suggestedFilename: parsed.suggestedFilename,
      fullAnalysis: parsed.fullAnalysis,
      tags: parsed.tags,
      analyzedAt: new Date().toISOString(),
      ...(resolved.descriptor.frames_mode === 'rate' ? { frameCount: resolved.sample.count } : {}),
      ...(analyzed.value.usage === undefined ? {} : { usage: usageRecord(analyzed.value.usage) }),
    });
    if (!summary.ok) return summary;
    const afterSummary = cancellationBoundary(progress);
    if (!afterSummary.ok) return afterSummary;
    const updated = await repository.updateVideoStatus(video.id, 'analyzed', null);
    if (!updated.ok) return updated;
    video = updated.value;
    stage = ok('rename');
  }

  if (stage.value === 'rename') {
    if (resolved.skipRename) {
      const progressResult = await report(progress, 'skipping_rename', 5, video.originalPath, resolved.batch);
      if (!progressResult.ok) return progressResult;
      const updated = await repository.updateVideoStatus(video.id, 'completed', null);
      if (!updated.ok) return updated;
      return ok(completedOutput(deps.fs, updated.value));
    }
    const progressResult = await report(progress, 'renaming_video', 5, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const summary = parsed === null ? await loadSummary(deps.fs, paths.summaryJsonPath) : ok(parsed);
    if (!summary.ok) return summary;
    const renamed = await renameVideoAndArtifacts(deps.fs, video, summary.value.suggestedFilename, progress?.signal);
    if (!renamed.ok) return renamed;
    const moved = await repository.updateVideoPath(video.id, renamed.value.newPath);
    if (!moved.ok) return moved;
    const named = await repository.updateVideoNewName(moved.value.id, renamed.value.newName);
    if (!named.ok) return named;
    const completed = await repository.updateVideoStatus(video.id, 'completed', null);
    if (!completed.ok) return completed;
    return ok({ video: deps.fs.basename(renamed.value.newPath), path: renamed.value.newPath, status: 'completed' });
  }

  return ok(completedOutput(deps.fs, video));
};

const runNativePipeline = async (
  deps: ProcessDeps,
  repository: CatalogRepository,
  initialVideo: Video,
  resolved: PipelineOptions,
  stage: ResumeStage,
  progress?: JobExecutionContext,
): Promise<Result<PipelineCompletedOutput, AppError>> => {
  let video = initialVideo;
  const paths = pipelineArtifactPaths(deps.fs, resolved, video);
  let parsed: ParsedAnalysis | null = null;
  let costEstimate: GeminiCostEstimate | null = null;

  if (stage !== 'rename') {
    const progressResult = await report(progress, 'analyzing_with_claude', 4, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const warnings: string[] = [];
    const analyzed: Result<AnalysisOutput, AppError> = resolved.precomputedAnalysis === null
      ? await deps.analyzer.analyze({
        videoPath: video.originalPath,
        framePaths: [],
        transcript: null,
        backend: resolved.analyzer.backend,
        localModel: resolved.analyzer.localModel,
        outputLanguage: resolved.analyzer.outputLanguage,
        tagLanguage: resolved.analyzer.tagLanguage,
        uiLanguage: resolved.analyzer.uiLanguage,
        provider: resolved.analyzer.provider,
        timeoutSeconds: resolved.analyzer.timeoutSeconds,
        verbose: resolved.verbose,
        signal: progress?.signal,
        onWarning: (warning) => warnings.push(warning),
      })
      : ok(resolved.precomputedAnalysis.analysis);
    for (const warning of warnings) {
      const reported = await reportWarning(progress, 'analyzing_with_claude', warning, video.originalPath, resolved.batch);
      if (!reported.ok) return reported;
    }
    const notCancelled = cancellationBoundary(progress);
    if (!notCancelled.ok) return notCancelled;
    if (!analyzed.ok) return analyzed;
    const transcript = analyzed.value.transcript;
    if (transcript !== null && transcript !== undefined) {
      const wrote = await writeNativeTranscript(deps.fs, paths.transcriptPath, paths.transcriptJsonPath, transcript);
      if (!wrote.ok) return wrote;
    }
    if (analyzed.value.usage !== undefined) {
      const reportedUsage = await reportAnalyzerUsage(
        progress,
        analyzed.value.usage,
        analysisModel(resolved),
        video.originalPath,
        resolved.batch,
        resolved.precomputedAnalysis?.pricingMode ?? 'interactive',
      );
      if (!reportedUsage.ok) return reportedUsage;
      costEstimate = geminiCostEstimateFromUsage(analyzed.value.usage);
    }
    const debug = await writeDebugLog(deps.fs, paths.debugLogPath, {
      video,
      framePaths: [],
      rawResponse: analyzed.value.rawResponse,
      provider: resolved.analyzer.provider,
    });
    if (!debug.ok) return debug;
    const parsedResult = parseAnalysisResponse(analyzed.value.rawResponse);
    if (!parsedResult.ok) return parsedResult;
    parsed = parsedResult.value;
    const analyzedAt = new Date();
    const summary = await writeSummary(deps.fs, video.originalPath, paths.summaryJsonPath, paths.summaryPath, {
      schemaVersion: 1,
      description: parsed.description,
      suggestedFilename: parsed.suggestedFilename,
      fullAnalysis: parsed.fullAnalysis,
      tags: parsed.tags,
      analyzedAt: analyzedAt.toISOString(),
      ...(costEstimate === null ? {} : { costEstimate }),
      ...(analyzed.value.usage === undefined ? {} : { usage: usageRecord(analyzed.value.usage) }),
    });
    if (!summary.ok) return summary;
    const spendRecorded = await recordSpendEstimate(
      deps.spendLedger,
      resolved.analyzer.provider.providerId,
      video.originalPath,
      resolved.batch.runId ?? null,
      analyzedAt,
      costEstimate,
    );
    if (!spendRecorded.ok) return spendRecorded;
    const afterSummary = cancellationBoundary(progress);
    if (!afterSummary.ok) return afterSummary;
    const updated = await repository.updateVideoStatus(video.id, 'analyzed', null);
    if (!updated.ok) return updated;
    video = updated.value;
  }

  if (costEstimate === null) {
    const stored = await loadOptionalSummary(deps.fs, paths.summaryJsonPath);
    if (!stored.ok) return stored;
    costEstimate = stored.value?.costEstimate ?? null;
  }

  if (resolved.skipRename) {
    const progressResult = await report(progress, 'skipping_rename', 5, video.originalPath, resolved.batch);
    if (!progressResult.ok) return progressResult;
    const updated = await repository.updateVideoStatus(video.id, 'completed', null);
    if (!updated.ok) return updated;
    return ok(completedOutputWithCost(deps.fs, updated.value, costEstimate));
  }
  const progressResult = await report(progress, 'renaming_video', 5, video.originalPath, resolved.batch);
  if (!progressResult.ok) return progressResult;
  const summary = parsed === null ? await loadSummary(deps.fs, paths.summaryJsonPath) : ok(parsed);
  if (!summary.ok) return summary;
  const renamed = await renameVideoAndArtifacts(deps.fs, video, summary.value.suggestedFilename, progress?.signal);
  if (!renamed.ok) return renamed;
  const moved = await repository.updateVideoPath(video.id, renamed.value.newPath);
  if (!moved.ok) return moved;
  const named = await repository.updateVideoNewName(moved.value.id, renamed.value.newName);
  if (!named.ok) return named;
  const completed = await repository.updateVideoStatus(video.id, 'completed', null);
  if (!completed.ok) return completed;
  return ok({
    video: deps.fs.basename(renamed.value.newPath),
    path: renamed.value.newPath,
    status: 'completed',
    ...(costEstimate === null ? {} : { costEstimate }),
  });
};

const recordSpendEstimate = async (
  ledger: SpendLedgerPort | undefined,
  providerId: string,
  videoPath: string,
  runId: string | null,
  recordedAt: Date,
  estimate: GeminiCostEstimate | null,
): Promise<Result<void, AppError>> => {
  if (ledger === undefined || estimate === null) return ok(undefined);
  const entry = spendLedgerEntrySchema.safeParse({
    ...estimate,
    schemaVersion: 1,
    recordedAt: recordedAt.toISOString(),
    month: spendMonth(recordedAt),
    providerId,
    videoPath,
    runId,
  });
  if (!entry.success) {
    return { ok: false, error: appError('internal', 'Gemini spend estimate does not match the ledger schema') };
  }
  return ledger.append(entry.data);
};

const writeNativeTranscript = async (
  fs: FileSystemPort,
  transcriptPath: string,
  transcriptJsonPath: string,
  transcript: AnalyzerTranscript,
): Promise<Result<void, AppError>> => {
  const ensured = await fs.ensureDirectory(fs.dirname(transcriptPath));
  if (!ensured.ok) return ensured;
  const text = await fs.writeTextFile(transcriptPath, transcript.text);
  if (!text.ok) return text;
  const ensuredJson = await fs.ensureDirectory(fs.dirname(transcriptJsonPath));
  if (!ensuredJson.ok) return ensuredJson;
  return fs.writeTextFile(transcriptJsonPath, JSON.stringify({ segments: transcript.segments }, null, 2));
};

const reportAnalyzerUsage = async (
  progress: JobExecutionContext | undefined,
  usage: GeminiUsageAccounting,
  model: string | null,
  videoPath: string,
  batch: ProcessBatchContext,
  pricingMode: GeminiPricingMode,
): Promise<Result<void, AppError>> => {
  if (progress === undefined) return ok(undefined);
  const reported = await progress.reportProgress({
    step: 'analyzing_with_claude',
    current: batch.current,
    total: batch.total,
    data: {
      video: videoPath,
      model,
      pricingMode,
      usage: {
        promptTokens: usage.promptTokens,
        billedOutputTokens: usage.billedOutputTokens,
        totalTokens: usage.totalTokens,
        estimatedCostUsd: usage.estimatedCostUsd,
      },
    },
  });
  if (!reported.ok) return reported;
  return cancellationBoundary(progress);
};

interface ResolvedAnalyzer {
  backend: AppConfig['analyzer_backend'];
  localModel: string;
  timeoutSeconds: number;
  outputLanguage: AppConfig['output_language'];
  tagLanguage: AppConfig['tag_language'];
  uiLanguage: AppConfig['ui_language'];
  provider: AnalyzerProviderConfig;
}

interface ResolvedProcessOptions {
  sampling: FrameSampling;
  skipRename: boolean;
  verbose: boolean;
  whisper: AppConfig['whisper_mode'];
  whisperModel: WhisperModelName;
  whisperLanguage: AppConfig['whisper_language'];
  whisperBinaryPath: string;
  whisperApiBaseUrl: string;
  whisperApiModel: string;
  analyzer: ResolvedAnalyzer;
  native: boolean;
  batch: ProcessBatchContext;
  precomputedAnalysis: PrecomputedAnalysis | null;
}

interface FrameSample {
  count: number;
  probe: MediaProbe | null;
}

interface PipelineOptions extends ResolvedProcessOptions {
  sample: FrameSample;
  artifactRoot: ArtifactRoot;
  descriptor: ConfigDescriptor;
  configId: string;
  fingerprint: string | null;
  variantPaths: VariantArtifactPaths | null;
  force: boolean;
}

export const processConfigIdentity = (
  resolved: ResolvedProcessOptions,
  promptVersion: number,
): ProcessConfigIdentity => {
  const descriptor = buildConfigDescriptor({
    analyzer_provider: resolved.analyzer.provider,
    ...(resolved.sampling.mode === 'fixed'
      ? { frames: resolved.sampling.frames }
      : { frames_mode: resolved.sampling.mode, frames_rate: resolved.sampling.rate }),
    whisper_mode: resolved.whisper,
    whisper_model: resolved.whisperModel,
    whisper_language: resolved.whisperLanguage,
    whisper_api_base_url: resolved.whisperApiBaseUrl,
    whisper_api_model: resolved.whisperApiModel,
    output_language: resolved.analyzer.outputLanguage,
    tag_language: resolved.analyzer.tagLanguage,
  }, promptVersion);
  return { descriptor, configId: configId(descriptor) };
};

const prepareSample = async (
  deps: ProcessDeps,
  root: ArtifactRoot,
  video: Video,
  sampling: FrameSampling,
  fingerprint: string | null,
  identity: ProcessConfigIdentity,
  force: boolean,
  signal: AbortSignal | undefined,
): Promise<Result<FrameSample, AppError>> => {
  if (sampling.mode === 'fixed' || (fingerprint === null && video.status === 'completed')) {
    return ok({ count: effectiveFrameCount(sampling), probe: null });
  }
  const probe = await deps.media.probe({ videoPath: video.originalPath, signal });
  if (!probe.ok) return probe;
  const persistedCount = fingerprint === null || force
    ? null
    : await persistedRateFrameCount(deps.fs, root, { ...identity, fingerprint });
  return ok({ count: persistedCount ?? effectiveFrameCount(sampling, probe.value.duration), probe: probe.value });
};

const pipelineOptions = (
  fs: FileSystemPort,
  artifactRoot: ArtifactRoot,
  writable: boolean,
  resolved: ResolvedProcessOptions,
  fingerprint: string | null,
  identity: ProcessConfigIdentity,
  force: boolean,
  sample: FrameSample,
): PipelineOptions => {
  return {
    ...resolved,
    sample,
    skipRename: resolved.skipRename || !writable,
    artifactRoot,
    descriptor: identity.descriptor,
    configId: identity.configId,
    fingerprint,
    variantPaths: fingerprint === null
      ? null
      : variantArtifactPaths(fs, artifactRoot, fingerprint, identity.descriptor, sample.count),
    force,
  };
};

export const resolveProcessOptions = async (
  config: ConfigStore,
  folder: string,
  input: ProcessPipelineInput,
): Promise<Result<ResolvedProcessOptions, AppError>> => {
  const stored = await resolveConfigValues(config, folder);
  if (!stored.ok) return stored;
  const effective = stored.value.effective;
  const frames = input.framesExplicit === true ? input.frames : storedFrames(effective.frames) ?? CONFIG_DEFAULTS.frames;
  const skipRename =
    input.skipRenameExplicit === true ? input.skipRename : storedSkipRename(effective.skip_rename) ?? CONFIG_DEFAULTS.skip_rename;
  const whisper = input.whisperExplicit === true ? input.whisper : storedWhisperMode(effective.whisper_mode) ?? CONFIG_DEFAULTS.whisper_mode;
  const whisperModel =
    input.whisperModelExplicit === true
      ? input.whisperModel
      : storedWhisperModel(effective.whisper_model) ?? CONFIG_DEFAULTS.whisper_model;
  const whisperLanguage =
    input.whisperLanguageExplicit === true && input.whisperLanguage !== undefined
      ? input.whisperLanguage
      : storedWhisperLanguage(effective.whisper_language) ?? CONFIG_DEFAULTS.whisper_language;
  const whisperBinaryPath = effective.whisper_binary_path;
  const whisperApiBaseUrl = effective.whisper_api_base_url;
  const whisperApiModel = effective.whisper_api_model;
  const localModel = trimmedValue(input.localModel) ?? trimmedValue(effective.local_model) ?? CONFIG_DEFAULTS.local_model;
  const persistedProvider = storedAnalyzerProvider(effective.analyzer_provider);
  const legacyBackend = storedAnalyzerBackend(effective.analyzer_backend) ?? CONFIG_DEFAULTS.analyzer_backend;
  const selectedProvider = resolveAnalyzerProvider(input, persistedProvider, legacyBackend, localModel);
  const provider = resolvedLocalProvider(selectedProvider, localModel, input.localModel);
  const mode = frameSamplingModeSchema.safeParse(effective.frames_mode);
  const rate = configValueSchema.shape.frames_rate.safeParse(effective.frames_rate);
  const samplingMode = input.framesExplicit === true ? 'fixed' : input.framesMode ?? (mode.success ? mode.data : CONFIG_DEFAULTS.frames_mode);
  const sampling: FrameSampling = provider.family !== 'gemini-native' && samplingMode === 'rate'
    ? { mode: 'rate', rate: input.framesRate ?? (rate.success ? rate.data : CONFIG_DEFAULTS.frames_rate) }
    : { mode: 'fixed', frames };
  const backend = provider.family === 'local' ? 'local' : 'claude';
  const storedTimeout = stored.value.sources.timeout === 'default' ? null : storedTimeoutValue(effective.timeout);
  const timeoutSeconds =
    input.timeoutExplicit === true
      ? input.timeout
      : storedTimeout ?? (backend === 'local' ? DEFAULT_LOCAL_TIMEOUT_SECONDS : input.timeout);
  return ok({
    sampling,
    skipRename,
    verbose: input.verbose,
    whisper,
    whisperModel,
    whisperLanguage,
    whisperBinaryPath,
    whisperApiBaseUrl,
    whisperApiModel,
    analyzer: {
      backend,
      localModel: provider.family === 'local' ? provider.modelTag : localModel,
      timeoutSeconds,
      outputLanguage: outputLanguageSchema.parse(effective.output_language ?? CONFIG_DEFAULTS.output_language),
      tagLanguage: outputLanguageSchema.parse(effective.tag_language),
      uiLanguage: uiLanguageSchema.parse(effective.ui_language ?? CONFIG_DEFAULTS.ui_language),
      provider,
    },
    native: provider.family === 'gemini-native',
    batch: input.batch ?? { current: 1, total: 1 },
    precomputedAnalysis: input.precomputedAnalysis ?? null,
  });
};

const resolvedLocalProvider = (
  provider: AnalyzerProviderConfig,
  localModel: string,
  explicitLocalModel: string | undefined,
): AnalyzerProviderConfig => {
  if (provider.family !== 'local') return provider;
  return trimmedValue(explicitLocalModel) === null ? provider : { ...provider, modelTag: localModel };
};

const storedAnalyzerProvider = (value: string | undefined): AnalyzerProviderConfig | null => {
  if (value === undefined) return null;
  try {
    return analyzerProviderConfigSchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
};

const resolveAnalyzerProvider = (
  input: Pick<ProcessPipelineInput, 'analyzer' | 'provider'>,
  persisted: AnalyzerProviderConfig | null,
  legacyBackend: AppConfig['analyzer_backend'],
  localModel: string,
): AnalyzerProviderConfig => {
  const selected = input.provider;
  if (selected !== undefined) {
    if (persisted?.providerId === selected) return persisted;
    return builtInAnalyzerProvider(selected, localModel) ?? legacyAnalyzerProvider(legacyBackend, localModel);
  }
  const explicit = input.analyzer;
  if (explicit === undefined) return persisted ?? legacyAnalyzerProvider(legacyBackend, localModel);
  if (explicit === 'local') return legacyAnalyzerProvider('local', localModel);
  if (explicit === 'claude') return legacyAnalyzerProvider('claude', localModel);
  if (persisted?.family === 'api') return persisted;
  const apiProvider = builtInAnalyzerProvider('openai', localModel);
  if (apiProvider?.family === 'api') return apiProvider;
  return {
    family: 'api',
    providerId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: 'openai',
    model: 'gpt-4.1-mini',
    maxImageDetail: 'auto',
  };
};

const storedAnalyzerBackend = (value: string | undefined): AppConfig['analyzer_backend'] | null => {
  if (value === undefined) return null;
  try {
    return analyzerBackendSchema.parse(value);
  } catch {
    return null;
  }
};

const storedTimeoutValue = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  try {
    return configValueSchema.shape.timeout.parse(value);
  } catch {
    return null;
  }
};

const storedFrames = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  try {
    return configValueSchema.shape.frames.parse(value);
  } catch {
    return null;
  }
};

const storedSkipRename = (value: string | undefined): boolean | null => {
  if (value === undefined) return null;
  try {
    return configValueSchema.shape.skip_rename.parse(value);
  } catch {
    return null;
  }
};

const storedWhisperMode = (value: string | undefined): AppConfig['whisper_mode'] | null => {
  if (value === undefined) return null;
  try {
    return z.enum(WHISPER_MODES).parse(value);
  } catch {
    return null;
  }
};

const storedWhisperModel = (value: string | undefined): WhisperModelName | null => {
  if (value === undefined) return null;
  try {
    return whisperModelNameSchema.parse(value);
  } catch {
    return null;
  }
};

const storedWhisperLanguage = (value: string | undefined): AppConfig['whisper_language'] | null => {
  if (value === undefined) return null;
  const parsed = whisperLanguageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const trimmedValue = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

interface PipelineArtifactPaths {
  framesDir: string;
  transcriptPath: string;
  transcriptJsonPath: string;
  summaryPath: string;
  summaryJsonPath: string;
  debugLogPath: string;
}

const pipelineArtifactPaths = (
  fs: FileSystemPort,
  resolved: PipelineOptions,
  video: Video,
): PipelineArtifactPaths => pipelineArtifactPathsAt(fs, resolved, video.originalPath, video.newName);

const pipelineArtifactPathsAt = (
  fs: FileSystemPort,
  resolved: PipelineOptions,
  videoPath: string,
  newName: string | null,
): PipelineArtifactPaths => {
  if (resolved.variantPaths === null) {
    return artifactPaths(fs, resolved.artifactRoot, videoPath, newName);
  }
  return {
    framesDir: resolved.variantPaths.framesDirectory ?? resolved.variantPaths.directory,
    transcriptPath: resolved.variantPaths.transcriptPath,
    transcriptJsonPath: resolved.variantPaths.transcriptJsonPath,
    summaryPath: resolved.variantPaths.summaryPath,
    summaryJsonPath: resolved.variantPaths.summaryJsonPath,
    debugLogPath: resolved.variantPaths.debugLogPath,
  };
};

const resumeStage = async (
  deps: ProcessDeps,
  video: Video,
  resolved: PipelineOptions,
  progress: JobExecutionContext | undefined,
): Promise<Result<ResumeStage, AppError>> => {
  if (resolved.variantPaths !== null) {
    if (!resolved.force) {
      const summary = await loadOptionalSummary(deps.fs, resolved.variantPaths.summaryJsonPath);
      if (!summary.ok) return summary;
      if (summary.value !== null && (resolved.descriptor.frames_mode !== 'rate' || summary.value.frameCount === resolved.sample.count)) {
        return ok('rename');
      }
    }
    if (resolved.native) return ok('analyze');
    if (resolved.variantPaths.framesDirectory === null || resolved.variantPaths.framesKey === null) {
      return ok('frames');
    }
    const frames = await reusableFramesArtifact(deps.fs, {
      directory: resolved.variantPaths.framesDirectory,
      expectedKey: resolved.variantPaths.framesKey,
      requestedCount: resolved.sample.count,
    });
    if (!frames.ok) return frames;
    if (!frames.value.reusable) return ok('frames');
    const reportedFrames = await reportArtifactReuse(deps, resolved, 'frames', progress);
    if (!reportedFrames.ok) return reportedFrames;
    const transcript = await reusableTranscriptArtifact(deps.fs, {
      path: resolved.variantPaths.transcriptPath,
      expectedKey: resolved.variantPaths.transcriptKey,
    });
    if (!transcript.ok) return transcript;
    if (transcript.value) {
      const reportedTranscript = await reportArtifactReuse(deps, resolved, 'transcript', progress);
      if (!reportedTranscript.ok) return reportedTranscript;
      return ok('analyze');
    }
    if (resolved.whisper === 'skip') return ok('analyze');
    const audioExists = await deps.fs.exists(tempAudioPath(deps.fs, video.originalPath));
    if (!audioExists.ok) return audioExists;
    return ok(audioExists.value ? 'transcribe' : 'audio');
  }
  if (video.status === 'completed') return ok('done');
  const paths = pipelineArtifactPaths(deps.fs, resolved, video);
  if (video.status === 'error') {
    const frames = await existingFrames(deps.fs, paths.framesDir);
    if (!frames.ok) return frames;
    const transcript = await readTranscript(deps.fs, paths.transcriptPath);
    if (!transcript.ok) return transcript;
    if (frames.value.length >= resolved.sample.count && transcript.value !== null) return ok('analyze');
    if (frames.value.length >= resolved.sample.count) return ok('audio');
    return ok('frames');
  }
  if (video.status === 'pending') return ok('frames');
  if (video.status === 'frames_extracted') return ok('audio');
  if (video.status === 'audio_extracted') {
    const audioExists = await deps.fs.exists(tempAudioPath(deps.fs, video.originalPath));
    if (!audioExists.ok) return audioExists;
    return ok(audioExists.value ? 'transcribe' : 'audio');
  }
  if (video.status === 'transcribed') return ok('analyze');
  return ok('rename');
};

const reportArtifactReuse = async (
  deps: ProcessDeps,
  resolved: PipelineOptions,
  kind: 'frames' | 'transcript',
  progress: JobExecutionContext | undefined,
): Promise<Result<void, AppError>> => {
  if (!resolved.verbose || progress === undefined || resolved.fingerprint === null || deps.globalCatalog === undefined) {
    return ok(undefined);
  }
  const fingerprint = resolved.fingerprint;
  const variants = await deps.globalCatalog.listVariants(fingerprint);
  if (!variants.ok) return variants;
  const selectedConfigId = await deps.globalCatalog.getSelectedConfigId(fingerprint);
  if (!selectedConfigId.ok) return selectedConfigId;
  const candidates = variants.value
    .filter((variant) => variant.configId !== resolved.configId && variant.descriptor !== null)
    .sort((left, right) => {
      if (left.configId === selectedConfigId.value) return -1;
      if (right.configId === selectedConfigId.value) return 1;
      return left.createdAt.localeCompare(right.createdAt) || left.configId.localeCompare(right.configId);
    });
  for (const variant of candidates) {
    if (variant.descriptor === null || resolved.variantPaths === null) continue;
    const count = kind === 'frames' ? await persistedRateFrameCount(deps.fs, resolved.artifactRoot, variant) : null;
    const paths = sharedArtifactPaths(deps.fs, resolved.artifactRoot, fingerprint, variant.descriptor, count);
    const matches = kind === 'frames'
      ? paths.framesKey === resolved.variantPaths.framesKey
      : paths.transcriptKey === resolved.variantPaths.transcriptKey;
    if (!matches) continue;
    const reported = await progress.reportProgress({
      step: 'artifact_reused',
      data: { kind, configId: resolved.configId, sourceConfigId: variant.configId },
    });
    if (!reported.ok) return reported;
    return cancellationBoundary(progress);
  }
  return ok(undefined);
};

const transcribe = async (
  deps: ProcessDeps,
  videoPath: string,
  resolved: ResolvedProcessOptions,
  transcriptPath: string,
  transcriptJsonPath: string,
  audioPath: string | null,
  skip: boolean,
  signal: AbortSignal | undefined,
): Promise<Result<number, AppError>> => {
  const finalAudioPath = audioPath ?? tempAudioPath(deps.fs, videoPath);
  if (resolved.whisper === 'skip' || skip) {
    await deps.fs.deleteFile(finalAudioPath);
    return ok(0);
  }
  const result = await deps.transcriber.transcribe({
    audioPath: finalAudioPath,
    transcriptPath,
    transcriptJsonPath,
    mode: resolved.whisper,
    model: resolved.whisperModel,
    language: resolved.whisperLanguage,
    apiBaseUrl: resolved.whisperApiBaseUrl,
    apiModel: resolved.whisperApiModel,
    binaryPath: resolved.whisperBinaryPath,
    signal,
  });
  const cleanup = await deps.fs.deleteFile(finalAudioPath);
  if (!result.ok) return result;
  if (!cleanup.ok) return ok(result.value.filteredSegments);
  return ok(result.value.filteredSegments);
};

const prerequisitesFailure = (message: string, details?: unknown): Result<never, AppError> => ({
  ok: false,
  error: appError('prerequisites_failed', message, details),
});

const existingFrames = async (fs: FileSystemPort, framesDir: string): Promise<Result<string[], AppError>> => {
  const exists = await fs.exists(framesDir);
  if (!exists.ok) return exists;
  if (!exists.value) return ok([]);
  const entries = await fs.listDirectory(framesDir);
  if (!entries.ok) return ok([]);
  return ok(
    entries.value
      .filter((entry) => entry.kind === 'file' && fs.extname(entry.name).toLowerCase() === '.jpg')
      .map((entry) => entry.path)
      .sort(),
  );
};

const readTranscript = async (fs: FileSystemPort, transcriptPath: string): Promise<Result<string | null, AppError>> => {
  const content = await fs.readTextFile(transcriptPath);
  if (!content.ok) return content;
  if (content.value === null) return ok(null);
  return ok(content.value.trim());
};

const readFilteredTranscript = async (
  fs: FileSystemPort,
  transcriptPath: string,
  transcriptJsonPath: string,
): Promise<Result<string | null, AppError>> => {
  const content = await fs.readTextFile(transcriptPath);
  if (!content.ok) return content;
  if (content.value === null) return ok(null);
  const json = await fs.readTextFile(transcriptJsonPath);
  if (!json.ok) return json;
  let segments = null;
  if (json.value !== null) {
    try {
      segments = parseRichSegments(JSON.parse(json.value));
    } catch {
      segments = null;
    }
  }
  return ok(filterTranscript(content.value.trim(), segments).text);
};

const loadSummary = async (fs: FileSystemPort, summaryJsonPath: string): Promise<Result<ParsedAnalysis, AppError>> => {
  const content = await fs.readTextFile(summaryJsonPath);
  if (!content.ok) return content;
  if (content.value === null) return { ok: false, error: appError('analysis_parse_failed', 'Summary JSON not found for rename') };
  let decoded: unknown;
  try {
    decoded = JSON.parse(content.value);
  } catch {
    return { ok: false, error: appError('analysis_parse_failed', 'Failed to parse summary JSON for rename') };
  }
  const parsed = summaryDataSchema.safeParse(decoded);
  if (!parsed.success) {
    return { ok: false, error: appError('analysis_parse_failed', 'Summary JSON does not match expected analysis format') };
  }
  return ok({
    description: parsed.data.description,
    suggestedFilename: parsed.data.suggestedFilename,
    fullAnalysis: parsed.data.fullAnalysis,
    tags: parsed.data.tags,
  });
};

const writeDebugLog = async (
  fs: FileSystemPort,
  debugLogPath: string,
  input: { video: Video; framePaths: string[]; rawResponse: string; provider: AnalyzerProviderConfig },
): Promise<Result<void, AppError>> => {
  const dir = fs.dirname(debugLogPath);
  const ensured = await fs.ensureDirectory(dir);
  if (!ensured.ok) return ensured;
  return fs.writeTextFile(
    debugLogPath,
    `Video: ${input.video.originalName}
Analyzer: ${input.provider.providerId}
Date Analyzed: ${new Date().toISOString()}

=== FRAME PATHS ===
${input.framePaths.map((framePath) => `  ${framePath}`).join('\n')}

=== FULL RESPONSE ===
${input.rawResponse}
`,
  );
};

const writeSummary = async (
  fs: FileSystemPort,
  videoPath: string,
  summaryJsonPath: string,
  summaryPath: string,
  data: SummaryData,
): Promise<Result<void, AppError>> => {
  const ensured = await fs.ensureDirectory(fs.dirname(summaryJsonPath));
  if (!ensured.ok) return ensured;
  const tmpPath = `${summaryJsonPath}.tmp`;
  const json = await fs.writeTextFile(tmpPath, JSON.stringify(data, null, 2));
  if (!json.ok) return json;
  const renamed = await fs.renamePath(tmpPath, summaryJsonPath);
  if (!renamed.ok) return renamed;
  return fs.writeTextFile(summaryPath, renderSummaryText(fs.basename(videoPath), data));
};

const renderSummaryText = (videoName: string, data: SummaryData): string => `Video: ${videoName}
Date Analyzed: ${data.analyzedAt}

DESCRIPTION:
${data.description}

SUGGESTED FILENAME:
${data.suggestedFilename}

TAGS:
${data.tags.join(', ')}

FULL ANALYSIS:
${data.fullAnalysis}
`;

const renameVideoAndArtifacts = async (
  fs: FileSystemPort,
  video: Video,
  suggestedFilename: string,
  signal: AbortSignal | undefined,
): Promise<Result<{ newPath: string; newName: string }, AppError>> => {
  const stat = await fs.stat(video.originalPath);
  if (!stat.ok) return stat;
  const folder = fs.dirname(video.originalPath);
  const extension = fs.extname(video.originalPath);
  const baseName = finalVideoName(stat.value.mtimeMs, suggestedFilename);
  const newName = await uniqueFilename(fs, folder, baseName, extension);
  if (!newName.ok) return newName;
  const newPath = fs.join(folder, newName.value);
  const newBase = fs.basenameWithoutExtension(newName.value);
  const oldArtifacts = artifactPaths(fs, folderArtifactRoot(fs, folder), video.originalPath, null);
  const steps = [
    { from: video.originalPath, to: newPath, required: true },
    { from: oldArtifacts.framesDir, to: fs.join(folder, 'frames', newBase), required: false },
    { from: oldArtifacts.transcriptPath, to: fs.join(folder, 'transcripts', `${newBase}.txt`), required: false },
    { from: oldArtifacts.transcriptJsonPath, to: fs.join(folder, 'transcripts', `${newBase}.json`), required: false },
    { from: oldArtifacts.summaryPath, to: fs.join(folder, 'summaries', `${newBase}.txt`), required: false },
    { from: oldArtifacts.summaryJsonPath, to: fs.join(folder, 'summaries', `${newBase}.json`), required: false },
    { from: oldArtifacts.debugLogPath, to: fs.join(folder, 'summaries', `${newBase}-debug.log`), required: false },
    {
      from: oldArtifacts.thumbnailPath,
      to: fs.join(folder, '.ai-video-cataloger', 'thumbnails', `${newBase}.jpg`),
      required: false,
    },
    {
      from: oldArtifacts.gridThumbnailPath,
      to: fs.join(folder, '.ai-video-cataloger', 'thumbnails', `${newBase}.grid.jpg`),
      required: false,
    },
  ] as const;
  const renamed = await renamePathsWithRollback(fs, steps, signal);
  if (!renamed.ok) return renamed;
  return ok({ newPath, newName: newName.value });
};

const renamePathsWithRollback = async (
  fs: FileSystemPort,
  steps: ReadonlyArray<{ from: string; to: string; required: boolean }>,
  signal: AbortSignal | undefined,
): Promise<Result<void, AppError>> => {
  const completed: Array<{ from: string; to: string }> = [];
  for (const step of steps) {
    if (signal?.aborted === true) return rollbackAndPreserve(fs, completed, cancellationError());
    const shouldRename = step.required ? ok(true) : await fs.exists(step.from);
    if (!shouldRename.ok) return rollbackAndPreserve(fs, completed, shouldRename.error);
    if (!shouldRename.value) continue;
    const ensured = await fs.ensureDirectory(fs.dirname(step.to));
    if (!ensured.ok) return rollbackAndPreserve(fs, completed, ensured.error);
    const renamed = await fs.renamePath(step.from, step.to);
    if (!renamed.ok) return rollbackAndPreserve(fs, completed, renamed.error);
    completed.push({ from: step.from, to: step.to });
  }
  if (signal?.aborted === true) return rollbackAndPreserve(fs, completed, cancellationError());
  return ok(undefined);
};

const rollbackAndPreserve = async (
  fs: FileSystemPort,
  completed: ReadonlyArray<{ from: string; to: string }>,
  error: AppError,
): Promise<Result<void, AppError>> => {
  for (const step of [...completed].reverse()) await fs.renamePath(step.to, step.from);
  return {
    ok: false,
    error: appError(error.code, error.message, { preserveCatalog: true, cause: error.details }),
  };
};

const preservesCatalog = (error: AppError): boolean =>
  z.object({ preserveCatalog: z.literal(true) }).passthrough().safeParse(error.details).success;

const report = async (
  progress: JobExecutionContext | undefined,
  step: JobProgress['step'],
  stepNumber: number,
  videoPath: string,
  batch: ProcessBatchContext,
): Promise<Result<void, AppError>> => {
  if (progress === undefined) return ok(undefined);
  const reported = await progress.reportProgress({
    step,
    percentage: stepNumber * 20,
    current: batch.current,
    total: batch.total,
    stepNumber,
    totalSteps: TOTAL_STEPS,
    data: {
      video: videoPath,
      stepNumber,
      totalSteps: TOTAL_STEPS,
    },
  });
  if (!reported.ok) return reported;
  return cancellationBoundary(progress);
};

const reportWarning = async (
  progress: JobExecutionContext | undefined,
  step: 'extracting_frames' | 'analyzing_with_claude',
  warning: string,
  videoPath: string,
  batch: ProcessBatchContext,
): Promise<Result<void, AppError>> => {
  if (progress === undefined) return ok(undefined);
  const reported = await progress.reportProgress({
    step,
    current: batch.current,
    total: batch.total,
    data: { video: videoPath, warning },
  });
  if (!reported.ok) return reported;
  return cancellationBoundary(progress);
};

const reportTranscriptFilter = async (
  progress: JobExecutionContext | undefined,
  videoPath: string,
  batch: ProcessBatchContext,
  filteredSegments: number,
): Promise<Result<void, AppError>> => {
  if (progress === undefined) return ok(undefined);
  const reported = await progress.reportProgress({
    step: 'transcribing_audio',
    current: batch.current,
    total: batch.total,
    data: { video: videoPath, filteredSegments },
  });
  if (!reported.ok) return reported;
  return cancellationBoundary(progress);
};

const isJobCancelled = (error: AppError): boolean =>
  error.code === 'processing_error' && error.message === JOB_CANCELLED_ERROR_MESSAGE;

export const tempAudioPath = (fs: FileSystemPort, videoPath: string): string =>
  fs.join(
    fs.tempDirectory(),
    'ai-video-cataloger',
    'audio',
    `${pathHash(videoPath)}-${fs.basenameWithoutExtension(videoPath)}.wav`,
  );

const pathHash = (value: string): string => {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

const cancellationBoundary = (context: JobExecutionContext | undefined): Result<void, AppError> =>
  context?.signal.aborted === true ? { ok: false, error: cancellationError() } : ok(undefined);

const cancellationError = (): AppError =>
  appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE);

const completedOutput = (fs: FileSystemPort, video: Video): PipelineCompletedOutput => ({
  video: video.newName ?? fs.basename(video.originalPath),
  path: video.newName === null ? video.originalPath : fs.join(fs.dirname(video.originalPath), video.newName),
  status: 'completed',
});

const completedOutputWithCost = (
  fs: FileSystemPort,
  video: Video,
  costEstimate: GeminiCostEstimate | null,
): PipelineCompletedOutput => ({
  ...completedOutput(fs, video),
  ...(costEstimate === null ? {} : { costEstimate }),
});

const alreadyIndexed = async (
  deps: ProcessDeps,
  folder: string,
  videoPath: string,
  fingerprint: string | null,
  configIdValue: string,
  descriptor: ConfigDescriptor,
  uiLanguage: AppConfig['ui_language'],
  force: boolean,
  progress: JobExecutionContext | undefined,
): Promise<Result<{ selectedConfigId: string | null; languageStale: boolean }, AppError>> => {
  const globalCatalog = deps.globalCatalog;
  if (globalCatalog === undefined || force || fingerprint === null) {
    return ok({ selectedConfigId: null, languageStale: false });
  }
  const catalogDeps = { globalCatalog, fs: deps.fs };
  const resolved = await resolveFolderIntoIndex(catalogDeps, folder);
  if (!resolved.ok) return resolved;
  const variant = await globalCatalog.getVariant(fingerprint, configIdValue);
  if (!variant.ok) return variant;
  if (variant.value === null) return ok({ selectedConfigId: null, languageStale: false });
  const storedResolution = await globalCatalog.getVariantLanguageResolution(fingerprint, configIdValue);
  if (!storedResolution.ok) return storedResolution;
  const currentResolution = resolveDescriptorLanguages(descriptor, uiLanguage);
  if (!analysisLanguagesAreCurrent(descriptor, storedResolution.value, currentResolution)) {
    return ok({ selectedConfigId: null, languageStale: true });
  }
  const reachable = await analyzedCanonicalIsReachable({ fs: deps.fs, globalCatalog }, fingerprint);
  if (!reachable.ok) return reachable;
  if (!reachable.value) return ok({ selectedConfigId: null, languageStale: false });
  if (progress !== undefined) {
    const reported = await progress.reportProgress({
      step: 'catalog_index_skipped',
      data: { video: videoPath, reason: 'variant_exists', configId: configIdValue },
    });
    if (!reported.ok) return reported;
  }
  const selectedConfigId = await globalCatalog.getSelectedConfigId(fingerprint);
  if (!selectedConfigId.ok) return selectedConfigId;
  return ok({ selectedConfigId: selectedConfigId.value, languageStale: false });
};

const ensureCompletedThumbnail = async (
  deps: ProcessDeps,
  resolved: PipelineOptions,
  finalPath: string,
  newName: string | null,
  signal: AbortSignal | undefined,
): Promise<void> => {
  const paths = artifactPaths(deps.fs, resolved.artifactRoot, finalPath, newName);
  const framePath = await storedAnalysisFramePath(deps.fs, paths.framesDir);
  // best effort: a cover is not worth failing an analysed file whose artifacts are already committed
  if (framePath.ok && framePath.value !== null) {
    await deps.media.thumbnailFromFrame({
      framePath: framePath.value,
      thumbnailPath: paths.thumbnailPath,
      width: 128,
      height: 72,
      force: false,
      priority: 'background',
      signal,
    });
  } else {
    await generateThumbnail(deps, { videoPath: finalPath, force: false, priority: 'background', signal });
  }
  await ensureGridThumbnail(deps, {
    videoPath: finalPath,
    projectedFramePath: framePath.ok ? framePath.value : null,
    catalogDirectory: resolved.artifactRoot.catalogDirectory,
    fingerprint: resolved.fingerprint,
    gridThumbnailPath: paths.gridThumbnailPath,
    force: false,
    priority: 'background',
    signal,
  });
};

const recordGlobalCatalog = async (
  deps: ProcessDeps,
  repository: CatalogRepository,
  resolved: PipelineOptions,
  completed: PipelineCompletedOutput,
  progress: JobExecutionContext | undefined,
): Promise<Result<{ snapshotSkipped: boolean; selectedConfigId: string; finalName: string | null }, AppError>> => {
  const globalCatalog = deps.globalCatalog;
  if (globalCatalog === undefined) {
    return ok({ snapshotSkipped: false, selectedConfigId: resolved.configId, finalName: null });
  }
  const finalPath = completed.path;
  const folder = deps.fs.dirname(finalPath);
  const videoRow = await repository.findVideoByPath(finalPath);
  if (!videoRow.ok) return videoRow;
  const newName = videoRow.value?.newName ?? null;
  const fingerprint = await deps.fs.partialContentHash(finalPath);
  if (!fingerprint.ok) return fingerprint;
  if (fingerprint.value === null) {
    if (progress !== undefined) {
      const reported = await progress.reportProgress({
        step: 'catalog_index_skipped',
        data: { video: finalPath, reason: 'fingerprint_unavailable', configId: resolved.configId },
      });
      if (!reported.ok) return reported;
    }
    const projected = await projectRunVariant(deps, resolved, finalPath, newName);
    if (!projected.ok) return projected;
    return ok({ snapshotSkipped: false, selectedConfigId: resolved.configId, finalName: newName });
  }
  const stat = await deps.fs.stat(finalPath);
  if (!stat.ok) return stat;
  const probe = resolved.sample.probe === null
    ? await deps.media.probe({ videoPath: finalPath })
    : ok(resolved.sample.probe);
  if (!probe.ok) return probe;
  const paths = pipelineArtifactPathsAt(deps.fs, resolved, finalPath, newName);
  const summary = await loadOptionalSummary(deps.fs, paths.summaryJsonPath);
  if (!summary.ok) return summary;
  const transcript = await readFilteredTranscript(deps.fs, paths.transcriptPath, paths.transcriptJsonPath);
  if (!transcript.ok) return transcript;
  const provider = resolved.analyzer.provider;
  const createdAt = summary.value?.analyzedAt ?? new Date().toISOString();
  const upserted = await upsertProcessedVariant(
    { globalCatalog, fs: deps.fs },
    {
      folderPath: folder,
      file: {
        fingerprint: fingerprint.value,
        fileName: deps.fs.basename(finalPath),
        size: stat.value.size,
        durationS: probe.value.duration,
        width: probe.value.width,
        height: probe.value.height,
        gpsLat: probe.value.gpsLat,
        gpsLon: probe.value.gpsLon,
        processedAt: createdAt,
        analyzer: provider.providerId,
        model: analysisModel(resolved),
        missingAt: null,
        capturedAt: probe.value.createdAtUtc,
        capturedAtSource: probe.value.createdAtUtc === null ? null : 'container',
        gpsSource: probe.value.gpsLat === null || probe.value.gpsLon === null ? null : 'camera',
        gpsAccuracyM: null,
        gpsIntervalKind: null,
        gpsResolvedAt: null,
        place: null,
      },
      variant: {
        fingerprint: fingerprint.value,
        configId: resolved.configId,
        descriptor: resolved.descriptor,
        analyzer: provider.providerId,
        model: analysisModel(resolved),
        createdAt,
        usage: summary.value?.usage ?? null,
        finalName: newName,
        description: summary.value?.description ?? null,
        transcript: transcript.value,
        language: resolved.descriptor.output_language,
        tags: summary.value?.tags ?? [],
        resolvedOutputLanguage: null,
        resolvedTagLanguage: null,
      },
      languageResolution: resolveDescriptorLanguages(resolved.descriptor, resolved.analyzer.uiLanguage),
    },
  );
  if (!upserted.ok) return upserted;
  const ensured = await ensureSelectedProjection(
    deps,
    globalCatalog,
    resolved,
    fingerprint.value,
    finalPath,
    newName,
    upserted.value.selectedConfigId,
  );
  if (!ensured.ok) return ensured;
  if (upserted.value.snapshotSkipped && progress !== undefined) {
    const warned = await progress.reportProgress({
      step: 'catalog_snapshot_skipped',
      data: { video: finalPath, folder, reason: 'folder_read_only' },
    });
    if (!warned.ok) return warned;
  }
  return ok({
    snapshotSkipped: upserted.value.snapshotSkipped,
    selectedConfigId: ensured.value,
    finalName: newName,
  });
};

const projectRunVariant = async (
  deps: ProcessDeps,
  resolved: PipelineOptions,
  finalPath: string,
  newName: string | null,
): Promise<Result<void, AppError>> => {
  if (resolved.variantPaths === null) return ok(undefined);
  const source = await selectedVariantProjectionSource(deps.fs, resolved.variantPaths);
  if (!source.ok) return source;
  return materializeSelectedVariantProjection(deps.fs, resolved.artifactRoot, finalPath, newName, source.value);
};

const ensureSelectedProjection = async (
  deps: ProcessDeps,
  globalCatalog: GlobalCatalogStore,
  resolved: PipelineOptions,
  fingerprint: string,
  finalPath: string,
  newName: string | null,
  selectedConfigId: string,
): Promise<Result<string, AppError>> => {
  if (resolved.variantPaths === null) return ok(selectedConfigId);
  if (selectedConfigId === resolved.configId) {
    const projected = await projectRunVariant(deps, resolved, finalPath, newName);
    return projected.ok ? ok(selectedConfigId) : projected;
  }
  const incumbent = await globalCatalog.getVariant(fingerprint, selectedConfigId);
  if (!incumbent.ok) return incumbent;
  const source = incumbent.value === null
    ? ok(null)
    : await variantProjectionSource(deps.fs, resolved.artifactRoot, incumbent.value);
  if (!source.ok) return source;
  if (source.value === null) {
    const previous = await globalCatalog.getExplicitSelectedConfigId(fingerprint);
    if (!previous.ok) return previous;
    const claimed = await globalCatalog.setSelectedVariant(fingerprint, resolved.configId);
    if (!claimed.ok) return claimed;
    const projected = await projectRunVariant(deps, resolved, finalPath, newName);
    if (!projected.ok) {
      await globalCatalog.setSelectedVariant(fingerprint, previous.value);
      return projected;
    }
    return ok(resolved.configId);
  }
  const target = artifactPaths(deps.fs, resolved.artifactRoot, finalPath, newName);
  const present = await deps.fs.isFile(target.summaryJsonPath);
  if (!present.ok) return present;
  if (present.value) return ok(selectedConfigId);
  const healed = await materializeSelectedVariantProjection(
    deps.fs,
    resolved.artifactRoot,
    finalPath,
    newName,
    source.value,
  );
  return healed.ok ? ok(selectedConfigId) : healed;
};

const usageRecord = (usage: GeminiUsageAccounting) =>
  z.record(z.string(), z.json()).parse(usage);

const flushGlobalCatalog = async (deps: ProcessDeps): Promise<Result<void, AppError>> => {
  if (deps.globalCatalog === undefined) return ok(undefined);
  return deps.globalCatalog.flush();
};

// A batch answer was bought from the model its job was submitted with, whatever the configuration
// resolves to by the time the run that re-attaches records it.
const analysisModel = (resolved: PipelineOptions): string | null =>
  resolved.precomputedAnalysis?.model ?? analyzerModel(resolved.analyzer.provider);

const analyzerModel = (provider: AnalyzerProviderConfig): string | null => {
  if (provider.family === 'local') return provider.modelTag;
  if (provider.family === 'api') return provider.model;
  return provider.model ?? null;
};

const loadOptionalSummary = async (
  fs: FileSystemPort,
  summaryJsonPath: string,
): Promise<Result<SummaryData | null, AppError>> => {
  const content = await fs.readTextFile(summaryJsonPath);
  if (!content.ok) return content;
  if (content.value === null) return ok(null);
  let decoded: unknown;
  try {
    decoded = JSON.parse(content.value);
  } catch {
    return ok(null);
  }
  const parsed = summaryDataSchema.safeParse(decoded);
  return ok(parsed.success ? parsed.data : null);
};
