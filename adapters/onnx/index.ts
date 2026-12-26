import os from 'node:os';

import { FfmpegMediaAdapter, type RgbFrame } from '@adapters/ffmpeg/index.js';
import { appError, boxIoU, ok, type AppError, type FaceBox, type Result } from '@core/domain/index.js';
import type { FaceFrameInput } from '@core/server/index.js';

import { disableOrtTelemetry } from './ort-telemetry.js';

export interface OrtTensor {
  data: Float32Array | Int32Array | Uint8Array | readonly number[];
  dims: readonly number[];
}

export interface OrtSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}

export interface OrtSessionFactory {
  create(modelPath: string, executionProviders: readonly string[]): Promise<OrtSession>;
  tensor(data: Float32Array, dims: readonly number[]): OrtTensor;
}

export interface FrameImageIO {
  decodeFrameRgb(input: FaceFrameInput, signal?: AbortSignal | undefined): Promise<Result<RgbFrame, AppError>>;
  encodeJpeg(frame: RgbFrame, outputPath: string, signal?: AbortSignal | undefined): Promise<Result<void, AppError>>;
}

export const ffmpegFrameImageIO = (): FrameImageIO => {
  const media = new FfmpegMediaAdapter();
  return {
    decodeFrameRgb: (input, signal) => input.kind === 'image-path'
      ? media.decodeFrameRgb({ kind: 'image-path', imagePath: input.frameJpegPath }, signal)
      : media.decodeFrameRgb({
          kind: 'video-timestamp',
          videoPath: input.videoPath,
          timestampS: input.timestampS,
          ...(input.fallbackFrameJpegPath === undefined ? {} : { fallbackImagePath: input.fallbackFrameJpegPath }),
        }, signal),
    encodeJpeg: (frame, outputPath, signal) => media.encodeRgbJpeg(frame, outputPath, signal),
  };
};

export class LatestFrameReader {
  private latest: { keys: ReadonlySet<string>; frame: RgbFrame } | null = null;

  constructor(private readonly imageIO: FrameImageIO) {}

  async read(input: FaceFrameInput, signal: AbortSignal | undefined): Promise<Result<RgbFrame, AppError>> {
    const key = frameKey(input);
    if (this.latest?.keys.has(key) === true) return ok(this.latest.frame);
    const decoded = await this.imageIO.decodeFrameRgb(input, signal);
    if (!decoded.ok) return decoded;
    const keys = new Set([key]);
    if (input.kind === 'video-timestamp' && input.fallbackFrameJpegPath !== undefined) {
      keys.add(frameKey({ kind: 'image-path', frameJpegPath: input.fallbackFrameJpegPath }));
    }
    this.latest = { keys, frame: decoded.value };
    return decoded;
  }

  clear(): void {
    this.latest = null;
  }
}

const frameKey = (input: FaceFrameInput): string =>
  input.kind === 'image-path' ? `image:${input.frameJpegPath}` : `video:${input.videoPath}:${input.timestampS}`;

export const frameLabel = (input: FaceFrameInput): string =>
  input.kind === 'image-path' ? input.frameJpegPath : `${input.videoPath}@${input.timestampS}s`;

export const executionProviders = (): readonly string[] =>
  os.platform() === 'darwin' && os.arch() === 'arm64' ? ['coreml', 'cpu'] : ['cpu'];

export const runSession = async (
  session: OrtSession,
  feeds: Record<string, OrtTensor>,
  message: string,
): Promise<Result<Record<string, OrtTensor>, AppError>> => {
  try {
    return ok(await session.run(feeds));
  } catch (cause) {
    return { ok: false, error: appError('processing_error', errorMessage(cause, message), cause) };
  }
};

export const tensorFloats = (tensor: OrtTensor): Float32Array =>
  tensor.data instanceof Float32Array ? tensor.data : Float32Array.from(tensor.data);

export const nonMaxSuppression = <T extends { bbox: FaceBox; score: number }>(
  detections: readonly T[],
  threshold: number,
): T[] => {
  const selected: T[] = [];
  const ordered = [...detections].sort((left, right) => right.score - left.score);
  for (const detection of ordered) {
    if (selected.some((kept) => boxIoU(kept.bbox, detection.bbox) >= threshold)) continue;
    selected.push(detection);
  }
  return selected;
};

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const errorMessage = (cause: unknown, fallback: string): string =>
  cause instanceof Error ? cause.message : fallback;

export const defaultOrtSessionFactory: OrtSessionFactory = {
  create: async (modelPath, providers) => {
    // WHY: the native telemetry uploader thread aborted the whole process (SIGABRT); a local-first app must not phone home.
    disableOrtTelemetry();
    const ort = await import('onnxruntime-node');
    const session = await ort.InferenceSession.create(modelPath, { executionProviders: [...providers] });
    return {
      inputNames: session.inputNames,
      outputNames: session.outputNames,
      run: async (feeds) => {
        const realFeeds: Record<string, InstanceType<typeof ort.Tensor>> = {};
        for (const [name, value] of Object.entries(feeds)) {
          realFeeds[name] = new ort.Tensor('float32', toFloat32(value.data), [...value.dims]);
        }
        const outputs = await session.run(realFeeds);
        const mapped: Record<string, OrtTensor> = {};
        for (const [name, tensor] of Object.entries(outputs)) {
          mapped[name] = { data: toOrtData(tensor.data), dims: tensor.dims };
        }
        return mapped;
      },
    };
  },
  tensor: (data, dims) => {
    return { data, dims };
  },
};

const toFloat32 = (data: OrtTensor['data']): Float32Array =>
  data instanceof Float32Array ? data : Float32Array.from(data);

const toOrtData = (data: Iterable<number | string | bigint | boolean>): OrtTensor['data'] => {
  if (data instanceof Float32Array || data instanceof Int32Array || data instanceof Uint8Array) return data;
  const numbers: number[] = [];
  for (const value of data) if (typeof value === 'number') numbers.push(value);
  return numbers;
};
