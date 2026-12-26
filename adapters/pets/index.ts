import type { RgbFrame } from '@adapters/ffmpeg/index.js';
import {
  LatestFrameReader,
  clamp,
  defaultOrtSessionFactory,
  errorMessage,
  ffmpegFrameImageIO,
  frameLabel,
  nonMaxSuppression,
  runSession,
  tensorFloats,
  type FrameImageIO,
  type OrtSession,
  type OrtSessionFactory,
  type OrtTensor,
} from '@adapters/onnx/index.js';
import {
  FACE_LIMITS,
  FILE_ARTIFACTS,
  PET_EMBEDDING_DIM,
  PET_QUALITY,
  appError,
  normalizeEmbedding,
  ok,
  type AppError,
  type FaceBox,
  type PetSpecies,
  type Result,
} from '@core/domain/index.js';
import type { DependencyStatus, FaceFrameInput, ModelDownloadPort, PetDetection, PetEnginePort } from '@core/server/index.js';

export interface PetEngineAdapterOptions {
  downloads: Pick<ModelDownloadPort, 'fileArtifactPath' | 'isFileArtifactDownloaded'>;
  sessionFactory?: OrtSessionFactory | undefined;
  imageIO?: FrameImageIO | undefined;
}

interface PixelRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

// WHY: CoreML brings no speed gain on these models, loads seconds slower and leaks a context.
const EXECUTION_PROVIDERS = ['cpu'] as const;
const DETECTOR_INPUT_SIZE = 640;
const DETECTOR_NMS_IOU = 0.5;
const EMBEDDER_INPUT_SIZE = 224;
const PAD_RGB: readonly [number, number, number] = [124, 116, 104];
const IMAGENET_MEAN: readonly [number, number, number] = [0.485, 0.456, 0.406];
const IMAGENET_STD: readonly [number, number, number] = [0.229, 0.224, 0.225];
const SPECIES_BY_COCO_CLASS: readonly (readonly [number, PetSpecies])[] = [[15, 'cat'], [16, 'dog']];

export class OnnxPetEngineAdapter implements PetEnginePort {
  private detector: OrtSession | null = null;
  private embedder: OrtSession | null = null;
  private readonly sessionFactory: OrtSessionFactory;
  private readonly imageIO: FrameImageIO;
  private readonly frames: LatestFrameReader;

  constructor(private readonly options: PetEngineAdapterOptions) {
    this.sessionFactory = options.sessionFactory ?? defaultOrtSessionFactory;
    this.imageIO = options.imageIO ?? ffmpegFrameImageIO();
    this.frames = new LatestFrameReader(this.imageIO);
  }

  async load(): Promise<Result<void, AppError>> {
    const sessions = await this.sessions();
    return sessions.ok ? ok(undefined) : sessions;
  }

  async detect(frame: FaceFrameInput, signal?: AbortSignal | undefined): Promise<Result<PetDetection[], AppError>> {
    const sessions = await this.sessions();
    if (!sessions.ok) return sessions;
    const { detector } = sessions.value;
    const decoded = await this.frames.read(frame, signal);
    if (!decoded.ok) return decoded;
    const output = await runSession(detector, {
      [detector.inputNames[0] ?? 'pixel_values']: this.sessionFactory.tensor(
        createDetectorTensor(decoded.value),
        [1, 3, DETECTOR_INPUT_SIZE, DETECTOR_INPUT_SIZE],
      ),
    }, `Failed to detect pets in ${frameLabel(frame)}`);
    if (!output.ok) return output;
    return decodePetDetections(output.value, decoded.value);
  }

  async embed(
    frame: FaceFrameInput,
    detection: PetDetection,
    signal?: AbortSignal | undefined,
  ): Promise<Result<Float32Array, AppError>> {
    const sessions = await this.sessions();
    if (!sessions.ok) return sessions;
    const { embedder } = sessions.value;
    const decoded = await this.frames.read(frame, signal);
    if (!decoded.ok) return decoded;
    const output = await runSession(embedder, {
      [embedder.inputNames[0] ?? 'pixel_values']: this.sessionFactory.tensor(
        createEmbedderTensor(decoded.value, detection.bbox),
        [1, 3, EMBEDDER_INPUT_SIZE, EMBEDDER_INPUT_SIZE],
      ),
    }, `Failed to embed pet crop from ${frameLabel(frame)}`);
    if (!output.ok) return output;
    const hidden = output.value.last_hidden_state;
    if (hidden === undefined || hidden.dims.at(-1) !== PET_EMBEDDING_DIM) {
      return { ok: false, error: appError('processing_error', `Pet embedding output must contain ${PET_EMBEDDING_DIM} values per token`) };
    }
    const cls = Array.from(tensorFloats(hidden).subarray(0, PET_EMBEDDING_DIM));
    return ok(new Float32Array(normalizeEmbedding(cls)));
  }

  async writeCrop(
    frame: FaceFrameInput,
    detection: PetDetection,
    outputPath: string,
    signal?: AbortSignal | undefined,
  ): Promise<Result<void, AppError>> {
    const decoded = await this.frames.read(frame, signal);
    if (!decoded.ok) return decoded;
    return this.imageIO.encodeJpeg(createCropThumbnail(decoded.value, detection.bbox), outputPath, signal);
  }

  dispose(): Promise<Result<void, AppError>> {
    this.detector = null;
    this.embedder = null;
    this.frames.clear();
    return Promise.resolve(ok(undefined));
  }

  async dependency(): Promise<Result<DependencyStatus, AppError>> {
    const detector = await this.options.downloads.isFileArtifactDownloaded(FILE_ARTIFACTS['pet-detector/dfine-s-coco']);
    if (!detector.ok) return detector;
    const embedder = await this.options.downloads.isFileArtifactDownloaded(FILE_ARTIFACTS['pet-embedder/dinov2-small']);
    if (!embedder.ok) return embedder;
    const available = detector.value && embedder.value;
    return ok({
      name: 'pets',
      available,
      version: null,
      source: available ? 'managed' : null,
      path: null,
      installHint: available ? '' : 'Run: ai-video-cataloger models pets install',
    });
  }

  private async sessions(): Promise<Result<{ detector: OrtSession; embedder: OrtSession }, AppError>> {
    try {
      this.detector ??= await this.sessionFactory.create(
        this.options.downloads.fileArtifactPath(FILE_ARTIFACTS['pet-detector/dfine-s-coco']),
        EXECUTION_PROVIDERS,
      );
      this.embedder ??= await this.sessionFactory.create(
        this.options.downloads.fileArtifactPath(FILE_ARTIFACTS['pet-embedder/dinov2-small']),
        EXECUTION_PROVIDERS,
      );
      return ok({ detector: this.detector, embedder: this.embedder });
    } catch (cause) {
      return { ok: false, error: appError('prerequisites_failed', errorMessage(cause, 'Failed to load pet models'), cause) };
    }
  }
}

export const createDetectorTensor = (frame: RgbFrame): Float32Array => {
  const size = DETECTOR_INPUT_SIZE;
  const resized = resizeRegion(frame, { x: 0, y: 0, width: frame.width, height: frame.height }, size, size);
  const plane = size * size;
  const tensor = new Float32Array(plane * 3);
  for (let pixel = 0; pixel < plane; pixel += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      tensor[channel * plane + pixel] = (resized[pixel * 3 + channel] ?? 0) / 255;
    }
  }
  return tensor;
};

export const decodePetDetections = (
  outputs: Record<string, OrtTensor>,
  source: { width: number; height: number },
): Result<PetDetection[], AppError> => {
  const { logits, pred_boxes: boxes } = outputs;
  if (logits === undefined || boxes === undefined) {
    return { ok: false, error: appError('processing_error', 'Pet detector output must contain logits and pred_boxes') };
  }
  const classes = logits.dims.at(-1) ?? 0;
  const scores = tensorFloats(logits);
  const coordinates = tensorFloats(boxes);
  const queries = classes === 0 ? 0 : Math.floor(scores.length / classes);
  const candidates: PetDetection[] = [];
  for (let query = 0; query < queries; query += 1) {
    for (const [cocoClass, species] of SPECIES_BY_COCO_CLASS) {
      const score = sigmoid(scores[query * classes + cocoClass] ?? Number.NEGATIVE_INFINITY);
      if (score < PET_QUALITY.minScore) continue;
      const bbox = normalizedBox(coordinates.subarray(query * 4, query * 4 + 4), source);
      if (bbox === null) continue;
      candidates.push({
        bbox,
        boxPx: Math.min(bbox.width * source.width, bbox.height * source.height),
        species,
        score,
      });
    }
  }
  return ok(nonMaxSuppression(candidates, DETECTOR_NMS_IOU));
};

const normalizedBox = (box: Float32Array, source: { width: number; height: number }): FaceBox | null => {
  const [centerX = 0, centerY = 0, width = 0, height = 0] = box;
  const left = clamp(centerX - width / 2, 0, 1);
  const top = clamp(centerY - height / 2, 0, 1);
  const right = clamp(centerX + width / 2, 0, 1);
  const bottom = clamp(centerY + height / 2, 0, 1);
  if (right <= left || bottom <= top) return null;
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    sourceWidth: source.width,
    sourceHeight: source.height,
  };
};

export const createEmbedderTensor = (frame: RgbFrame, bbox: FaceBox): Float32Array => {
  const size = EMBEDDER_INPUT_SIZE;
  const region = pixelRegion(frame, bbox);
  const fitted = fitWithin(region, size);
  const resized = resizeRegion(frame, region, fitted.width, fitted.height);
  const offsetX = Math.floor((size - fitted.width) / 2);
  const offsetY = Math.floor((size - fitted.height) / 2);
  const plane = size * size;
  const tensor = new Float32Array(plane * 3);
  for (const channel of [0, 1, 2] as const) {
    const normalize = (value: number): number => (value / 255 - IMAGENET_MEAN[channel]) / IMAGENET_STD[channel];
    tensor.fill(normalize(PAD_RGB[channel]), channel * plane, (channel + 1) * plane);
    for (let y = 0; y < fitted.height; y += 1) {
      for (let x = 0; x < fitted.width; x += 1) {
        const value = resized[(y * fitted.width + x) * 3 + channel] ?? 0;
        tensor[channel * plane + (y + offsetY) * size + x + offsetX] = normalize(value);
      }
    }
  }
  return tensor;
};

export const createCropThumbnail = (frame: RgbFrame, bbox: FaceBox): RgbFrame => {
  const region = pixelRegion(frame, bbox);
  const longestEdge = Math.min(FACE_LIMITS.exemplarCropMaxPx, Math.max(region.width, region.height));
  const fitted = fitWithin(region, longestEdge);
  return { ...fitted, data: Uint8Array.from(resizeRegion(frame, region, fitted.width, fitted.height), Math.round) };
};

const pixelRegion = (frame: RgbFrame, bbox: FaceBox): PixelRegion => {
  const x = clamp(Math.floor(bbox.x * frame.width), 0, frame.width - 1);
  const y = clamp(Math.floor(bbox.y * frame.height), 0, frame.height - 1);
  return {
    x,
    y,
    width: clamp(Math.ceil((bbox.x + bbox.width) * frame.width), x + 1, frame.width) - x,
    height: clamp(Math.ceil((bbox.y + bbox.height) * frame.height), y + 1, frame.height) - y,
  };
};

const fitWithin = (region: { width: number; height: number }, edge: number): { width: number; height: number } => {
  const scale = edge / Math.max(region.width, region.height);
  return {
    width: Math.max(1, Math.round(region.width * scale)),
    height: Math.max(1, Math.round(region.height * scale)),
  };
};

interface AxisSample {
  start: number;
  weights: Float32Array;
}

// WHY: the models were trained on antialiased resizes; point-sampled bilinear aliases a 4K frame reduced to 640 px.
const axisSamples = (sourceLength: number, targetLength: number): AxisSample[] => {
  const scale = sourceLength / targetLength;
  const support = Math.max(1, scale);
  return Array.from({ length: targetLength }, (_item, index) => {
    const center = (index + 0.5) * scale - 0.5;
    const start = Math.max(0, Math.ceil(center - support));
    const end = Math.min(sourceLength - 1, Math.floor(center + support));
    const weights = Float32Array.from(
      { length: end - start + 1 },
      (_weight, offset) => Math.max(0, 1 - Math.abs(start + offset - center) / support),
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return { start, weights: weights.map((weight) => weight / total) };
  });
};

const resizeRegion = (frame: RgbFrame, region: PixelRegion, width: number, height: number): Float32Array => {
  const columns = axisSamples(region.width, width);
  const rows = axisSamples(region.height, height);
  const narrowed = new Float32Array(width * region.height * 3);
  for (let y = 0; y < region.height; y += 1) {
    const sourceRow = ((region.y + y) * frame.width + region.x) * 3;
    columns.forEach(({ start, weights }, x) => {
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 0;
        for (let index = 0; index < weights.length; index += 1) {
          sum += (frame.data[sourceRow + (start + index) * 3 + channel] ?? 0) * (weights[index] ?? 0);
        }
        narrowed[(y * width + x) * 3 + channel] = sum;
      }
    });
  }
  const output = new Float32Array(width * height * 3);
  const rowLength = width * 3;
  rows.forEach(({ start, weights }, y) => {
    for (let index = 0; index < weights.length; index += 1) {
      const weight = weights[index] ?? 0;
      const sourceOffset = (start + index) * rowLength;
      for (let position = 0; position < rowLength; position += 1) {
        output[y * rowLength + position] = (output[y * rowLength + position] ?? 0) + (narrowed[sourceOffset + position] ?? 0) * weight;
      }
    }
  });
  return output;
};

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));
