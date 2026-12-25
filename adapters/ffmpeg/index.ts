import ffmpeg from 'fluent-ffmpeg';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import {
  appError,
  ok,
  type AppError,
  type Result,
} from '@core/domain/index.js';
import { mediaStopReason } from '@core/server/index.js';
import type {
  DependencyStatus,
  ExtractAudioInput,
  ExtractFramesInput,
  FrameExtraction,
  MediaPort,
  MediaProbe,
  MediaProbeInput,
  MissingFrame,
  ThumbnailFromFrameInput,
  ThumbnailGeneration,
  ThumbnailInput,
} from '@core/server/index.js';

import {
  DEFAULT_PROCESS_LIMITS,
  ignoringErrors,
  processAborted,
  supervise,
  type ProcessLimits,
  type StopSignal,
} from './supervise.js';

const require = createRequire(import.meta.url);
const ffprobeInstallerSchema = z.object({ path: z.string() });
const ffprobeDimensionsSchema = z.object({
  streams: z.array(z.object({
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  })),
});
const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value : null);
const ffprobeTagsSchema = z.record(z.string(), z.union([z.string(), z.number()]).nullable());
const ffprobeMetadataSchema = z.object({
  format: z.object({
    duration: z.string().transform((value) => finiteOrNull(Number.parseFloat(value))).optional(),
    tags: ffprobeTagsSchema.optional(),
  }).default({}),
  streams: z.array(z.object({
    codec_type: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    tags: ffprobeTagsSchema.optional(),
    side_data_list: z.array(z.object({ rotation: z.union([z.string(), z.number()]).nullish() })).optional(),
  })).default([]),
});
const configuredRuntimes = new WeakMap<FfmpegRuntime, string>();

export interface FfmpegMetadata {
  format: {
    duration?: number | null | undefined;
    tags?: Record<string, string | number | null | undefined> | undefined;
  };
  streams: Array<{
    codec_type?: string | undefined;
    width?: number | undefined;
    height?: number | undefined;
    tags?: Record<string, string | number | null | undefined> | undefined;
    side_data_list?: Array<{ rotation?: string | number | null | undefined }> | undefined;
  }>;
}

export interface FfmpegCommand {
  seekInput(seconds: number): FfmpegCommand;
  frames(count: number): FfmpegCommand;
  size(size: string): FfmpegCommand;
  videoFilters(filters: string | string[]): FfmpegCommand;
  noVideo(): FfmpegCommand;
  audioCodec(codec: string): FfmpegCommand;
  audioFrequency(frequency: number): FfmpegCommand;
  audioChannels(channels: number): FfmpegCommand;
  output(outputPath: string): FfmpegCommand;
  on(event: 'start' | 'end', listener: () => void): FfmpegCommand;
  on(event: 'stderr', listener: (line: string) => void): FfmpegCommand;
  on(event: 'error', listener: (error: Error) => void): FfmpegCommand;
  kill(signal?: string): FfmpegCommand;
  run(): void;
  // fluent-ffmpeg keeps its child process here, but its typings leave the property out
  readonly ffmpegProc?: ReleasableChild | undefined;
}

interface ReleasableChild {
  readonly stdin: { destroy(): unknown } | null;
  readonly stdout: { destroy(): unknown } | null;
  readonly stderr: { destroy(): unknown } | null;
  unref(): void;
}

export interface SupervisionOptions {
  limits: ProcessLimits;
  signal?: AbortSignal | undefined;
}

export interface FfmpegRuntime {
  setFfmpegPath(ffmpegPath: string): void;
  setFfprobePath(ffprobePath: string): void;
  ffprobe(videoPath: string, options: SupervisionOptions): Promise<Result<FfmpegMetadata, AppError>>;
  command(videoPath: string): FfmpegCommand;
}

export interface CommandProbe {
  run(command: string, args: readonly string[], options?: SupervisionOptions): Promise<Result<{ stdout: string }, AppError>>;
}

export interface BinaryResolver {
  bundledFfmpegPath(): string | null;
  bundledFfprobePath(): string | null;
}

export interface FfmpegMediaAdapterOptions {
  runtime?: FfmpegRuntime | undefined;
  binaryResolver?: BinaryResolver | undefined;
  commandProbe?: CommandProbe | undefined;
  limits?: Partial<ProcessLimits> | undefined;
}

type ThumbnailJob =
  | { kind: 'video'; input: ThumbnailInput }
  | { kind: 'frame'; input: ThumbnailFromFrameInput };

interface ThumbnailTask {
  job: ThumbnailJob;
  resolve: (result: Result<ThumbnailGeneration, AppError>) => void;
}

export const THUMBNAIL_CONCURRENCY = 4;

export interface ResolvedBinary {
  path: string;
  source: 'bundled' | 'system' | null;
  available: boolean;
}

export interface ResolvedFfmpegBinaries {
  ffmpeg: ResolvedBinary;
  ffprobe: ResolvedBinary;
}

export interface RgbFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

export type DecodeFrameRgbInput =
  | { kind: 'image-path'; imagePath: string }
  | { kind: 'jpeg-buffer'; jpegBuffer: Uint8Array }
  | { kind: 'video-timestamp'; videoPath: string; timestampS: number; fallbackImagePath?: string | undefined };

export class FfmpegMediaAdapter implements MediaPort {
  private readonly runtime: FfmpegRuntime;
  private readonly binaryResolver: BinaryResolver;
  private readonly commandProbe: CommandProbe;
  private readonly limits: ProcessLimits;
  private readonly foregroundThumbnails: ThumbnailTask[] = [];
  private readonly backgroundThumbnails: ThumbnailTask[] = [];
  private activeThumbnails = 0;

  constructor(options: FfmpegMediaAdapterOptions = {}) {
    this.runtime = options.runtime ?? fluentFfmpegRuntime;
    this.binaryResolver = options.binaryResolver ?? nodeModuleBinaryResolver;
    this.commandProbe = options.commandProbe ?? childProcessCommandProbe;
    this.limits = { ...DEFAULT_PROCESS_LIMITS, ...options.limits };
  }

  async probe(input: MediaProbeInput): Promise<Result<MediaProbe, AppError>> {
    const configured = await this.configure(input.signal);
    if (!configured.ok) return configured;
    const metadata = await this.runtime.ffprobe(input.videoPath, this.supervision(input.signal));
    if (!metadata.ok) return metadata;
    const gps = gpsFromMetadata(metadata.value);
    const dimensions = videoDimensionsFromMetadata(metadata.value);
    return ok({
      duration: metadata.value.format.duration ?? null,
      width: dimensions.width,
      height: dimensions.height,
      rotation: dimensions.rotation,
      gpsLat: gps?.lat ?? null,
      gpsLon: gps?.lon ?? null,
      createdAtUtc: createdAtFromMetadata(metadata.value),
    });
  }

  async extractFrames(input: ExtractFramesInput): Promise<Result<FrameExtraction, AppError>> {
    const configured = await this.configure(input.signal);
    if (!configured.ok) return configured;
    if (input.frameCount < 1) return { ok: false, error: appError('validation', 'Frame count must be at least 1') };
    const duration = input.durationSeconds === undefined
      ? await this.probeDuration(input.videoPath, input.signal)
      : validateExtractionDuration(input.durationSeconds);
    if (!duration.ok) return duration;

    try {
      mkdirSync(input.outputDirectory, { recursive: true });
      clearStaleFrames(input.outputDirectory);
      const framePaths: string[] = [];
      const missingFrames: MissingFrame[] = [];
      let firstCommandError: AppError | null = null;
      let previousTimedOut = false;
      for (let index = 1; index <= input.frameCount; index += 1) {
        const timestamp = duration.value * (index / (input.frameCount + 1));
        const framePath = frameOutputPath(input.outputDirectory, index);
        const extracted = await this.runFrameCommand(
          this.runtime
            .command(input.videoPath)
            .seekInput(timestamp)
            .frames(1)
            .output(framePath),
          input.signal,
        );
        if (!extracted.ok) {
          ignoringErrors(() => rmSync(framePath, { force: true }));
          const stopReason = mediaStopReason(extracted.error);
          if (stopReason === 'cancelled' || (stopReason === 'timeout' && previousTimedOut)) return extracted;
          previousTimedOut = stopReason === 'timeout';
          firstCommandError ??= extracted.error;
          missingFrames.push({ frame: index, reason: extracted.error.message });
          continue;
        }
        previousTimedOut = false;
        if (hasContent(framePath)) framePaths.push(framePath);
        else missingFrames.push({ frame: index, reason: `FFmpeg wrote no picture at ${timestamp.toFixed(3)} s` });
      }
      if (framePaths.length === 0) {
        return {
          ok: false,
          error: firstCommandError ?? appError('processing_error', `No frames could be extracted from ${input.videoPath}`),
        };
      }
      return ok(missingFrames.length === 0 ? { framePaths } : { framePaths, missingFrames });
    } catch (cause) {
      return mediaFailure(cause, 'Failed to extract frames');
    }
  }

  async extractAudio(input: ExtractAudioInput): Promise<Result<{ hasAudio: boolean; audioPath: string | null }, AppError>> {
    const configured = await this.configure(input.signal);
    if (!configured.ok) return configured;

    try {
      const metadata = await this.runtime.ffprobe(input.videoPath, this.supervision(input.signal));
      if (!metadata.ok) return metadata;
      if (!metadata.value.streams.some((stream) => stream.codec_type === 'audio')) {
        return ok({ hasAudio: false, audioPath: null });
      }
      mkdirSync(path.dirname(input.outputPath), { recursive: true });
      const extracted = await runCommand(
        this.runtime
          .command(input.videoPath)
          .noVideo()
          .audioCodec('pcm_s16le')
          .audioFrequency(16000)
          .audioChannels(1)
          .output(input.outputPath),
        {
          label: 'FFmpeg audio extraction',
          timeoutMs: this.limits.audioStallTimeoutMs,
          progressExtendsTimeout: true,
          ...this.supervision(input.signal),
        },
      );
      if (!extracted.ok) return extracted;
      return ok({ hasAudio: true, audioPath: input.outputPath });
    } catch (cause) {
      return mediaFailure(cause, 'Failed to extract audio');
    }
  }

  thumbnail(input: ThumbnailInput): Promise<Result<ThumbnailGeneration, AppError>> {
    return this.enqueueThumbnail({ kind: 'video', input });
  }

  thumbnailFromFrame(input: ThumbnailFromFrameInput): Promise<Result<ThumbnailGeneration, AppError>> {
    return this.enqueueThumbnail({ kind: 'frame', input });
  }

  private enqueueThumbnail(job: ThumbnailJob): Promise<Result<ThumbnailGeneration, AppError>> {
    const { priority, signal } = job.input;
    if (signal?.aborted === true) return Promise.resolve(processAborted('Thumbnail generation'));
    return new Promise((resolve) => {
      const queue = priority === 'foreground' ? this.foregroundThumbnails : this.backgroundThumbnails;
      const leaveQueue = (): void => {
        const position = queue.indexOf(task);
        if (position === -1) return;
        queue.splice(position, 1);
        resolve(processAborted('Thumbnail generation'));
      };
      const task: ThumbnailTask = {
        job,
        resolve: (result) => {
          signal?.removeEventListener('abort', leaveQueue);
          resolve(result);
        },
      };
      signal?.addEventListener('abort', leaveQueue, { once: true });
      queue.push(task);
      this.drainThumbnails();
    });
  }

  private drainThumbnails(): void {
    while (this.activeThumbnails < THUMBNAIL_CONCURRENCY) {
      const task = this.foregroundThumbnails.shift() ?? this.backgroundThumbnails.shift();
      if (task === undefined) return;
      this.activeThumbnails += 1;
      void this.runThumbnailJob(task.job)
        .catch((cause: unknown) => mediaFailure(cause, 'Failed to generate thumbnail'))
        .then(task.resolve)
        .finally(() => {
          this.activeThumbnails -= 1;
          this.drainThumbnails();
        });
    }
  }

  private async runThumbnailJob(job: ThumbnailJob): Promise<Result<ThumbnailGeneration, AppError>> {
    return job.kind === 'video' ? this.generateThumbnail(job.input) : this.generateThumbnailFromFrame(job.input);
  }

  private async generateThumbnail(input: ThumbnailInput): Promise<Result<ThumbnailGeneration, AppError>> {
    return this.writeThumbnail(input, async () => {
      const duration = await this.probeDuration(input.videoPath, input.signal);
      if (!duration.ok) return duration;
      return ok(this.runtime.command(input.videoPath).seekInput(duration.value * input.seekPercent));
    });
  }

  private async generateThumbnailFromFrame(input: ThumbnailFromFrameInput): Promise<Result<ThumbnailGeneration, AppError>> {
    return this.writeThumbnail(input, () => Promise.resolve(ok(this.runtime.command(input.framePath))));
  }

  private async writeThumbnail(
    input: ThumbnailInput | ThumbnailFromFrameInput,
    openSource: () => Promise<Result<FfmpegCommand, AppError>>,
  ): Promise<Result<ThumbnailGeneration, AppError>> {
    const configured = await this.configure(input.signal);
    if (!configured.ok) return configured;
    if (!input.force && hasContent(input.thumbnailPath)) {
      return ok({ path: input.thumbnailPath, generated: false, skipped: true });
    }
    const source = await openSource();
    if (!source.ok) return source;

    const filter = input.fit === 'cover'
      ? thumbnailCoverFilter(input.width, input.height)
      : thumbnailScaleFilter(input.width, input.height);
    const written = await writeStagedJpeg('thumbnail', input.thumbnailPath, (stagedPath) =>
      this.runFrameCommand(source.value.frames(1).videoFilters(filter).output(stagedPath), input.signal));
    if (!written.ok) return written;
    return ok({ path: input.thumbnailPath, generated: true, skipped: false });
  }

  private supervision(signal?: AbortSignal | undefined): SupervisionOptions {
    return { limits: this.limits, signal };
  }

  private runFrameCommand(command: FfmpegCommand, signal: AbortSignal | undefined): Promise<Result<void, AppError>> {
    return runCommand(command, {
      label: 'FFmpeg',
      timeoutMs: this.limits.frameTimeoutMs,
      ...this.supervision(signal),
    });
  }

  private async probeDuration(videoPath: string, signal: AbortSignal | undefined): Promise<Result<number, AppError>> {
    const metadata = await this.runtime.ffprobe(videoPath, this.supervision(signal));
    if (!metadata.ok) return metadata;
    return validateExtractionDuration(metadata.value.format.duration);
  }

  async dependencies(): Promise<Result<DependencyStatus[], AppError>> {
    const options = this.supervision();
    const binaries = await resolveFfmpegBinaries(this.binaryResolver, this.commandProbe, options);
    const ffmpegStatus = await dependencyStatus('ffmpeg', binaries.ffmpeg, this.commandProbe, options);
    const ffprobeStatus = await dependencyStatus('ffprobe', binaries.ffprobe, this.commandProbe, options);
    return ok([ffmpegStatus, ffprobeStatus]);
  }

  async decodeFrameRgb(input: DecodeFrameRgbInput, signal?: AbortSignal | undefined): Promise<Result<RgbFrame, AppError>> {
    const binaries = await this.configure(signal);
    if (!binaries.ok) return binaries;
    if (!binaries.value.ffmpeg.available || !binaries.value.ffprobe.available) {
      return { ok: false, error: appError('prerequisites_failed', 'FFmpeg and ffprobe are required to decode RGB frames') };
    }
    const options = this.supervision(signal);
    const primary = await decodeSource(input, this.runtime, binaries.value, options);
    if (primary.ok || signal?.aborted === true) return primary;
    if (input.kind === 'video-timestamp' && input.fallbackImagePath !== undefined && existsSync(input.fallbackImagePath)) {
      return decodeSource({ kind: 'image-path', imagePath: input.fallbackImagePath }, this.runtime, binaries.value, options);
    }
    return primary;
  }

  async encodeRgbJpeg(
    frame: RgbFrame,
    outputPath: string,
    signal?: AbortSignal | undefined,
  ): Promise<Result<void, AppError>> {
    const binaries = await this.configure(signal);
    if (!binaries.ok) return binaries;
    if (!binaries.value.ffmpeg.available) {
      return { ok: false, error: appError('prerequisites_failed', 'FFmpeg is required to encode RGB JPEG crops') };
    }
    return writeStagedJpeg('crop', outputPath, (stagedPath) =>
      runProcess(
        binaries.value.ffmpeg.path,
        [
          '-v', 'error',
          '-f', 'rawvideo',
          '-pix_fmt', 'rgb24',
          '-s', `${frame.width}x${frame.height}`,
          '-i', 'pipe:0',
          '-frames:v', '1',
          '-q:v', '2',
          '-y',
          stagedPath,
        ],
        { ...this.supervision(signal), timeoutMs: this.limits.frameTimeoutMs, input: frame.data },
      ));
  }

  private async configure(signal: AbortSignal | undefined): Promise<Result<ResolvedFfmpegBinaries, AppError>> {
    const binaries = await resolveFfmpegBinaries(this.binaryResolver, this.commandProbe, this.supervision(signal));
    if (signal?.aborted === true) return processAborted('FFmpeg');
    configureRuntimeOnce(this.runtime, binaries);
    return ok(binaries);
  }
}

const writeStagedJpeg = async (
  kind: 'thumbnail' | 'crop',
  outputPath: string,
  write: (stagedPath: string) => Promise<Result<unknown, AppError>>,
): Promise<Result<void, AppError>> => {
  const directory = path.dirname(outputPath);
  const stagedPath = path.join(directory, `.${kind}-${randomUUID()}.jpg`);
  try {
    mkdirSync(directory, { recursive: true });
    const written = await write(stagedPath);
    if (!written.ok) return written;
    if (!hasContent(stagedPath)) {
      return { ok: false, error: appError('processing_error', `FFmpeg wrote no ${kind} for ${outputPath}`) };
    }
    renameSync(stagedPath, outputPath);
    return ok(undefined);
  } catch (cause) {
    return mediaFailure(cause, `Failed to generate ${kind}`);
  } finally {
    ignoringErrors(() => rmSync(stagedPath, { force: true }));
  }
};

export const resolveFfmpegBinaries = async (
  resolver: BinaryResolver = nodeModuleBinaryResolver,
  probe: CommandProbe = childProcessCommandProbe,
  options?: SupervisionOptions | undefined,
): Promise<ResolvedFfmpegBinaries> => ({
  ffmpeg: await resolveBinary('ffmpeg', resolver.bundledFfmpegPath(), probe, options),
  ffprobe: await resolveBinary('ffprobe', resolver.bundledFfprobePath(), probe, options),
});

export const framesDirectoryForVideo = (videoPath: string): string =>
  path.join(path.dirname(videoPath), 'frames', path.basename(videoPath, path.extname(videoPath)));

export const frameOutputPath = (outputDirectory: string, frameNumber: number): string =>
  path.join(outputDirectory, `frame-${frameNumber.toString().padStart(3, '0')}.jpg`);

const FRAME_FILE_NAME_PATTERN = /^frame-[0-9]{3}\.jpg$/;

const clearStaleFrames = (outputDirectory: string): void => {
  if (!existsSync(outputDirectory)) return;
  for (const entry of readdirSync(outputDirectory)) {
    if (FRAME_FILE_NAME_PATTERN.test(entry)) unlinkSync(path.join(outputDirectory, entry));
  }
};

const hasContent = (filePath: string): boolean => {
  const stats = statSync(filePath, { throwIfNoEntry: false });
  return stats !== undefined && stats.isFile() && stats.size > 0;
};

export const tempAudioPathForVideo = (videoPath: string, tempRoot = tmpdir()): string =>
  path.join(
    tempRoot,
    'ai-video-cataloger',
    'audio',
    `${pathHash(videoPath)}-${path.basename(videoPath, path.extname(videoPath))}.wav`,
  );

export const thumbnailPathForVideo = (videoPath: string): string =>
  path.join(path.dirname(videoPath), '.ai-video-cataloger', 'thumbnails', `${path.basename(videoPath, path.extname(videoPath))}.jpg`);

export const thumbnailScaleFilter = (width: number, height: number): string =>
  `scale=w='trunc(min(${width}/iw\\,${height}/ih)*iw/2)*2':h='trunc(min(${width}/iw\\,${height}/ih)*ih/2)*2'`;

export const thumbnailCoverFilter = (width: number, height: number): string =>
  `scale=w=${width}:h=${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;

export const parseIso6709Location = (value: string): { lat: number; lon: number } | null => {
  const trimmed = value.trim();
  const match = /^([+-]\d{2}(?:\.\d+)?)([+-]\d{3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?$/.exec(trimmed);
  if (match === null) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
};

const resolveBinary = async (
  systemCommand: 'ffmpeg' | 'ffprobe',
  bundledPath: string | null,
  probe: CommandProbe,
  options: SupervisionOptions | undefined,
): Promise<ResolvedBinary> => {
  if (bundledPath !== null) return { path: bundledPath, source: 'bundled', available: true };
  const system = await probe.run(systemCommand, ['-version'], options);
  if (system.ok) return { path: systemCommand, source: 'system', available: true };
  return { path: systemCommand, source: null, available: false };
};

const configureRuntimeOnce = (runtime: FfmpegRuntime, binaries: ResolvedFfmpegBinaries): void => {
  const key = `${binaries.ffmpeg.path}\n${binaries.ffprobe.path}`;
  if (configuredRuntimes.get(runtime) === key) return;
  runtime.setFfmpegPath(binaries.ffmpeg.path);
  runtime.setFfprobePath(binaries.ffprobe.path);
  configuredRuntimes.set(runtime, key);
};

const validateExtractionDuration = (duration: number | null | undefined): Result<number, AppError> => {
  if (typeof duration !== 'number' || !Number.isFinite(duration)) {
    return { ok: false, error: appError('processing_error', 'Could not determine video duration') };
  }
  return ok(duration);
};

const videoDimensionsFromMetadata = (metadata: FfmpegMetadata): {
  width: number | null;
  height: number | null;
  rotation: number | null;
} => {
  const stream = metadata.streams.find((candidate) =>
    candidate.codec_type === 'video' && typeof candidate.width === 'number' && typeof candidate.height === 'number');
  if (stream === undefined || stream.width === undefined || stream.height === undefined) {
    return { width: null, height: null, rotation: null };
  }
  return {
    width: stream.width,
    height: stream.height,
    rotation: rotationFromStream(stream),
  };
};

const rotationFromStream = (stream: FfmpegMetadata['streams'][number]): number | null => {
  const tagged = numericMetadataValue(stream.tags?.rotate);
  if (tagged !== null) return normalizeRotation(tagged);
  const displayMatrix = (stream.side_data_list ?? [])
    .map((item) => numericMetadataValue(item.rotation))
    .find((value) => value !== null) ?? null;
  // ffprobe reports the display matrix counter-clockwise, the legacy rotate tag clockwise
  return displayMatrix === null ? null : normalizeRotation(360 - displayMatrix);
};

const numericMetadataValue = (value: string | number | null | undefined): number | null => {
  if (typeof value === 'number') return finiteOrNull(value);
  return typeof value === 'string' ? finiteOrNull(Number.parseFloat(value)) : null;
};

const normalizeRotation = (value: number): number => {
  const normalized = value % 360;
  return normalized < 0 ? normalized + 360 : normalized;
};

const decodeSource = async (
  source: DecodeFrameRgbInput,
  runtime: FfmpegRuntime,
  binaries: ResolvedFfmpegBinaries,
  options: SupervisionOptions,
): Promise<Result<RgbFrame, AppError>> => {
  const dimensions = await frameDimensions(source, runtime, binaries.ffprobe.path, options);
  if (!dimensions.ok) return dimensions;
  const decoded = await decodeRawRgb(source, binaries.ffmpeg.path, options);
  if (!decoded.ok) return decoded;
  const expected = dimensions.value.width * dimensions.value.height * 3;
  if (decoded.value.length !== expected) {
    return { ok: false, error: appError('processing_error', `Decoded RGB frame size mismatch: expected ${expected}, got ${decoded.value.length}`) };
  }
  return ok({ ...dimensions.value, data: decoded.value });
};

const frameDimensions = async (
  input: DecodeFrameRgbInput,
  runtime: FfmpegRuntime,
  ffprobePath: string,
  options: SupervisionOptions,
): Promise<Result<{ width: number; height: number }, AppError>> => {
  if (input.kind === 'jpeg-buffer') return probeBufferDimensions(ffprobePath, input.jpegBuffer, options);
  const mediaPath = input.kind === 'image-path' ? input.imagePath : input.videoPath;
  const metadata = await runtime.ffprobe(mediaPath, options);
  if (!metadata.ok) return metadata;
  const stream = metadata.value.streams.find((candidate) =>
    candidate.codec_type === 'video' && typeof candidate.width === 'number' && typeof candidate.height === 'number');
  if (stream === undefined || stream.width === undefined || stream.height === undefined) {
    return { ok: false, error: appError('processing_error', 'Could not determine frame dimensions') };
  }
  return ok({ width: stream.width, height: stream.height });
};

const probeBufferDimensions = async (
  ffprobePath: string,
  jpegBuffer: Uint8Array,
  options: SupervisionOptions,
): Promise<Result<{ width: number; height: number }, AppError>> => {
  const probed = await runProcess(
    ffprobePath,
    [
      '-v', 'error',
      '-f', 'image2pipe',
      '-i', 'pipe:0',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height',
      '-of', 'json',
    ],
    { ...options, timeoutMs: options.limits.probeTimeoutMs, input: jpegBuffer },
  );
  if (!probed.ok) return probed;
  try {
    const parsed = ffprobeDimensionsSchema.parse(JSON.parse(Buffer.from(probed.value).toString('utf8')));
    const first = parsed.streams[0];
    if (first?.width === undefined || first.height === undefined) {
      return { ok: false, error: appError('processing_error', 'Could not determine JPEG dimensions') };
    }
    return ok({ width: first.width, height: first.height });
  } catch (cause) {
    return mediaFailure(cause, 'Could not parse JPEG dimensions');
  }
};

const decodeRawRgb = (
  input: DecodeFrameRgbInput,
  ffmpegPath: string,
  options: SupervisionOptions,
): Promise<Result<Uint8Array, AppError>> =>
  runProcess(ffmpegPath, decodeArgs(input), {
    ...options,
    timeoutMs: options.limits.frameTimeoutMs,
    input: input.kind === 'jpeg-buffer' ? input.jpegBuffer : undefined,
  });

const decodeArgs = (input: DecodeFrameRgbInput): string[] => {
  const outputArgs = ['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'];
  if (input.kind === 'image-path') return ['-v', 'error', '-i', input.imagePath, ...outputArgs];
  if (input.kind === 'jpeg-buffer') return ['-v', 'error', '-f', 'image2pipe', '-i', 'pipe:0', ...outputArgs];
  return ['-v', 'error', '-ss', String(input.timestampS), '-i', input.videoPath, ...outputArgs];
};

const gpsFromMetadata = (metadata: FfmpegMetadata): { lat: number; lon: number } | null => {
  for (const tags of [metadata.format.tags, ...metadata.streams.map((stream) => stream.tags)]) {
    const gps = gpsFromTags(tags);
    if (gps !== null) return gps;
  }
  return null;
};

const CREATION_TIME_EPOCH_FLOOR_MS = Date.parse('2000-01-01T00:00:00Z');

export const createdAtFromMetadata = (metadata: FfmpegMetadata): string | null => {
  const raw = creationTimeTag(metadata.format.tags)
    ?? metadata.streams.map((stream) => creationTimeTag(stream.tags)).find((value) => value !== null)
    ?? null;
  if (raw === null) return null;
  const parsedMs = Date.parse(raw);
  if (!Number.isFinite(parsedMs) || parsedMs < CREATION_TIME_EPOCH_FLOOR_MS) return null;
  return new Date(parsedMs).toISOString();
};

const creationTimeTag = (tagsValue: Record<string, string | number | null | undefined> | undefined): string | null => {
  if (tagsValue === undefined) return null;
  const value = tagsValue.creation_time;
  return typeof value === 'string' ? value : null;
};

const gpsFromTags = (tagsValue: Record<string, string | number | null | undefined> | undefined): { lat: number; lon: number } | null => {
  if (tagsValue === undefined) return null;
  const keys = [
    'com.apple.quicktime.location.ISO6709',
    'location',
    'location-eng',
  ];
  for (const key of keys) {
    const value = tagsValue[key];
    if (typeof value !== 'string') continue;
    const parsed = parseIso6709Location(value);
    if (parsed !== null) return parsed;
  }
  return null;
};

const runCommand = (
  command: FfmpegCommand,
  options: SupervisionOptions & { label: string; timeoutMs: number; progressExtendsTimeout?: boolean },
): Promise<Result<void, AppError>> =>
  supervise({
    ...options,
    start: ({ settle, recordActivity }) => {
      let spawned = false;
      let pendingSignal: StopSignal | null = null;
      let abandoned = false;
      let lastPosition: string | null = null;
      if (options.progressExtendsTimeout === true) {
        // a 'progress' listener would make fluent-ffmpeg start an ffprobe of its own that nothing supervises
        command.on('stderr', (line) => {
          const position = outputPosition(line);
          if (position === null || position === lastPosition) return;
          lastPosition = position;
          recordActivity();
        });
      }
      command
        .on('start', () => {
          spawned = true;
          if (pendingSignal !== null) command.kill(pendingSignal);
          if (abandoned) releaseChild(command.ffmpegProc);
        })
        .on('end', () => settle(ok(undefined)))
        .on('error', (error) => settle(mediaFailure(error, 'FFmpeg command failed')))
        .run();
      return {
        // fluent-ffmpeg spawns asynchronously and silently drops a kill sent before that
        kill: (signal) => {
          if (spawned) command.kill(signal);
          else pendingSignal = signal;
        },
        abandon: () => {
          abandoned = true;
          releaseChild(command.ffmpegProc);
        },
      };
    },
  });

const releaseChild = (child: ReleasableChild | undefined): void => {
  child?.stdin?.destroy();
  child?.stdout?.destroy();
  child?.stderr?.destroy();
  child?.unref();
};

const outputPosition = (statusLine: string): string | null =>
  /size=\s*\S+\s+time=\s*\S+/.exec(statusLine)?.[0] ?? null;

const runProcess = (
  command: string,
  args: readonly string[],
  options: SupervisionOptions & { timeoutMs: number; input?: Uint8Array | undefined },
): Promise<Result<Uint8Array, AppError>> =>
  supervise({
    label: path.basename(command),
    timeoutMs: options.timeoutMs,
    limits: options.limits,
    signal: options.signal,
    start: ({ settle }) => {
      const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      // a child may exit before reading all of its input; its exit code decides the outcome, not the EPIPE
      child.stdin.on('error', () => undefined);
      child.on('error', (error) => settle(mediaFailure(error, `Failed to run ${command}`)));
      child.on('close', (code) => {
        if (code === 0) {
          settle(ok(new Uint8Array(Buffer.concat(stdout))));
          return;
        }
        const message = Buffer.concat(stderr).toString('utf8').trim();
        settle({ ok: false, error: appError('processing_error', message.length === 0 ? `Failed to run ${command}` : message) });
      });
      child.stdin.end(options.input === undefined ? undefined : Buffer.from(options.input));
      return {
        kill: (signal) => {
          child.kill(signal);
        },
        abandon: () => releaseChild(child),
      };
    },
  });

const probeWithFfprobe = async (
  ffprobePath: string,
  videoPath: string,
  options: SupervisionOptions,
): Promise<Result<FfmpegMetadata, AppError>> => {
  const probed = await runProcess(
    ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', videoPath],
    { ...options, timeoutMs: options.limits.probeTimeoutMs },
  );
  if (!probed.ok) return probed;
  try {
    return ok(ffprobeMetadataSchema.parse(JSON.parse(Buffer.from(probed.value).toString('utf8'))));
  } catch (cause) {
    return { ok: false, error: appError('processing_error', 'Could not parse ffprobe output', cause) };
  }
};

const pathHash = (value: string): string => {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
  return (hash >>> 0).toString(16).padStart(8, '0');
};

const dependencyStatus = async (
  name: 'ffmpeg' | 'ffprobe',
  binary: ResolvedBinary,
  probe: CommandProbe,
  options: SupervisionOptions,
): Promise<DependencyStatus> => {
  if (!binary.available) {
    return {
      name,
      available: false,
      version: null,
      source: null,
      path: null,
      installHint: `Install ${name} or reinstall dependencies for the bundled binary`,
    };
  }
  const versionProbe = await probe.run(binary.path, ['-version'], options);
  return {
    name,
    available: true,
    version: versionProbe.ok ? parseVersion(name, versionProbe.value.stdout) : null,
    source: binary.source,
    path: binary.path,
    installHint: '',
  };
};

const parseVersion = (name: 'ffmpeg' | 'ffprobe', stdout: string): string | null => {
  const match = new RegExp(`${name} version (\\S+)`).exec(stdout);
  return match?.[1] ?? null;
};

const mediaFailure = (cause: unknown, fallbackMessage: string): Result<never, AppError> => {
  const message = cause instanceof Error ? cause.message : fallbackMessage;
  return { ok: false, error: appError('processing_error', message, cause) };
};

const nodeModuleBinaryResolver: BinaryResolver = {
  bundledFfmpegPath: () => {
    const packagedPath = packagedFfmpegPath();
    if (packagedPath !== null) return packagedPath;
    const required = requiredFfmpegStaticPath();
    if (required !== null) return required;
    return anchoredNodeModulesPath(adapterDirectory, ffmpegStaticSegments);
  },
  bundledFfprobePath: () => {
    const packagedPath = packagedFfprobePath();
    if (packagedPath !== null) return packagedPath;
    const required = requiredFfprobeInstallerPath();
    if (required !== null) return required;
    return anchoredNodeModulesPath(adapterDirectory, ffprobeInstallerSegments);
  },
};

const requiredFfmpegStaticPath = (): string | null => {
  try {
    const loaded: unknown = require('ffmpeg-static');
    if (typeof loaded === 'string' && existsSync(loaded)) return loaded;
  } catch {
    return null;
  }
  return null;
};

const requiredFfprobeInstallerPath = (): string | null => {
  try {
    const loaded: unknown = require('@ffprobe-installer/ffprobe');
    const parsed = ffprobeInstallerSchema.safeParse(loaded);
    if (parsed.success && existsSync(parsed.data.path)) return parsed.data.path;
  } catch {
    return null;
  }
  return null;
};

const adapterDirectory = path.dirname(fileURLToPath(import.meta.url));

const ffmpegStaticSegments = ['ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'];

const ffprobeInstallerSegments = [
  '@ffprobe-installer',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
];

const packagedFfmpegPath = (): string | null => packagedResourcePath('node_modules', ...ffmpegStaticSegments);

const packagedFfprobePath = (): string | null => packagedResourcePath('node_modules', ...ffprobeInstallerSegments);

const packagedResourcePath = (...segments: string[]): string | null => {
  const resourcesPath = process.resourcesPath;
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) return null;
  const candidate = path.join(resourcesPath, 'app.asar.unpacked', ...segments);
  return existsSync(candidate) ? candidate : null;
};

export const anchoredNodeModulesPath = (
  startDirectory: string,
  segments: readonly string[],
): string | null => {
  let directory = startDirectory;
  for (;;) {
    const candidate = path.join(directory, 'node_modules', ...segments);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
};

const childProcessCommandProbe: CommandProbe = {
  run: async (command, args, options = { limits: DEFAULT_PROCESS_LIMITS }) => {
    const result = await runProcess(command, args, { ...options, timeoutMs: options.limits.versionTimeoutMs });
    if (!result.ok) return result;
    return ok({ stdout: Buffer.from(result.value).toString('utf8') });
  },
};

let configuredFfprobePath = 'ffprobe';

const fluentFfmpegRuntime: FfmpegRuntime = {
  setFfmpegPath: (ffmpegPath) => {
    ffmpeg.setFfmpegPath(ffmpegPath);
  },
  setFfprobePath: (ffprobePath) => {
    configuredFfprobePath = ffprobePath;
    ffmpeg.setFfprobePath(ffprobePath);
  },
  ffprobe: (videoPath, options) => probeWithFfprobe(configuredFfprobePath, videoPath, options),
  command: (videoPath) => ffmpeg(videoPath),
};
