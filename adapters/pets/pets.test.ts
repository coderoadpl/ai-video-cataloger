import { describe, expect, it } from 'vitest';

import type { RgbFrame } from '@adapters/ffmpeg/index.js';
import type { FrameImageIO, OrtSession, OrtSessionFactory, OrtTensor } from '@adapters/onnx/index.js';
import { ok } from '@core/domain/index.js';
import type { FaceFrameInput, PetDetection } from '@core/server/index.js';

import {
  OnnxPetEngineAdapter,
  createCropThumbnail,
  createDetectorTensor,
  createEmbedderTensor,
  decodePetDetections,
  type PetEngineAdapterOptions,
} from './index.js';

const CAT = 15;
const DOG = 16;
const BIRD = 14;
const CLASSES = 80;

const frameOf = (width: number, height: number, pixel: (x: number, y: number) => readonly [number, number, number]): RgbFrame => {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set(pixel(x, y), (y * width + x) * 3);
  }
  return { width, height, data };
};

const logit = (score: number): number => Math.log(score / (1 - score));

interface Query {
  scores: readonly (readonly [number, number])[];
  box: readonly [number, number, number, number];
}

const detectorOutput = (queries: readonly Query[]): Record<string, OrtTensor> => {
  const logits = new Float32Array(queries.length * CLASSES).fill(-20);
  const boxes = new Float32Array(queries.length * 4);
  queries.forEach((query, index) => {
    for (const [cocoClass, score] of query.scores) logits[index * CLASSES + cocoClass] = logit(score);
    boxes.set(query.box, index * 4);
  });
  return {
    logits: { data: logits, dims: [1, queries.length, CLASSES] },
    pred_boxes: { data: boxes, dims: [1, queries.length, 4] },
  };
};

const decoded = (queries: readonly Query[], source = { width: 1000, height: 500 }): PetDetection[] => {
  const result = decodePetDetections(detectorOutput(queries), source);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const photo: FaceFrameInput = { kind: 'image-path', frameJpegPath: '/tmp/pet.jpg' };

const detection: PetDetection = {
  bbox: { x: 0, y: 0, width: 1, height: 1 },
  boxPx: 100,
  species: 'dog',
  score: 0.9,
};

const session = (run: OrtSession['run']): OrtSession => ({ inputNames: ['pixel_values'], outputNames: [], run });

interface Harness {
  adapter: OnnxPetEngineAdapter;
  decodes: (AbortSignal | undefined)[];
  writes: { frame: RgbFrame; outputPath: string }[];
  feeds: Record<string, OrtTensor>[];
  sessionPaths: string[];
}

const hiddenState = (): OrtTensor => ({
  data: Float32Array.from({ length: 257 * 384 }, (_item, index) => (index < 384 ? index + 1 : -1)),
  dims: [1, 257, 384],
});

const harness = (options: {
  detector?: OrtSession['run'];
  embedder?: OrtSession['run'];
  frame?: RgbFrame;
  installed?: PetEngineAdapterOptions['downloads']['isFileArtifactDownloaded'];
  create?: OrtSessionFactory['create'];
} = {}): Harness => {
  const decodes: (AbortSignal | undefined)[] = [];
  const writes: Harness['writes'] = [];
  const feeds: Harness['feeds'] = [];
  const sessionPaths: string[] = [];
  const recorded = (run: OrtSession['run']): OrtSession => session((input) => {
    feeds.push(input);
    return run(input);
  });
  const imageIO: FrameImageIO = {
    decodeFrameRgb: (_input, signal) => {
      decodes.push(signal);
      return Promise.resolve(ok(options.frame ?? frameOf(400, 200, () => [10, 20, 30])));
    },
    encodeJpeg: (frame, outputPath) => {
      writes.push({ frame, outputPath });
      return Promise.resolve(ok(undefined));
    },
  };
  const adapter = new OnnxPetEngineAdapter({
    downloads: {
      fileArtifactPath: (artifact) => `/models/${artifact.id}`,
      isFileArtifactDownloaded: options.installed ?? (() => Promise.resolve(ok(true))),
    },
    sessionFactory: {
      create: options.create ?? ((modelPath) => {
        sessionPaths.push(modelPath);
        return Promise.resolve(recorded(modelPath.includes('pet-detector')
          ? options.detector ?? (() => Promise.resolve(detectorOutput([])))
          : options.embedder ?? (() => Promise.resolve({ last_hidden_state: hiddenState() }))));
      }),
      tensor: (data, dims) => ({ data, dims }),
    },
    imageIO,
  });
  return { adapter, decodes, writes, feeds, sessionPaths };
};

describe('pet detector preprocessing', () => {
  it('stretches the frame to 640x640 without a letterbox and scales RGB to 0-1', () => {
    const tensor = createDetectorTensor(frameOf(4, 2, (x) => (x < 2 ? [255, 0, 51] : [0, 255, 102])));
    const plane = 640 * 640;
    const at = (channel: number, x: number, y: number): number => tensor[channel * plane + y * 640 + x] ?? Number.NaN;

    expect(tensor).toHaveLength(plane * 3);
    expect([at(0, 0, 0), at(1, 0, 0), at(2, 0, 0)]).toEqual([1, 0, expect.closeTo(0.2, 5)]);
    expect([at(0, 639, 639), at(1, 639, 639), at(2, 639, 639)]).toEqual([0, 1, expect.closeTo(0.4, 5)]);
  });

  it('averages the source pixels when it shrinks a large frame', () => {
    const tensor = createDetectorTensor(frameOf(2560, 64, (x) => (x % 2 === 0 ? [255, 255, 255] : [0, 0, 0])));
    expect(tensor[320 * 640 + 320]).toBeCloseTo(0.5, 1);
  });
});

describe('pet detector decoding', () => {
  it('keeps cats and dogs, drops every other class and scores below 0.55', () => {
    const found = decoded([
      { scores: [[CAT, 0.8]], box: [0.25, 0.5, 0.2, 0.4] },
      { scores: [[DOG, 0.9]], box: [0.75, 0.5, 0.2, 0.4] },
      { scores: [[BIRD, 0.99]], box: [0.5, 0.2, 0.2, 0.2] },
      { scores: [[DOG, 0.54]], box: [0.5, 0.8, 0.2, 0.2] },
    ]);

    expect(found.map(({ species, score }) => [species, Number(score.toFixed(3))])).toEqual([['dog', 0.9], ['cat', 0.8]]);
  });

  it('returns boxes normalized to the frame with the smaller side in source pixels', () => {
    const [found] = decoded([{ scores: [[DOG, 0.9]], box: [0.5, 0.5, 0.2, 0.6] }]);

    expect(found?.bbox).toEqual({
      x: expect.closeTo(0.4, 5),
      y: expect.closeTo(0.2, 5),
      width: expect.closeTo(0.2, 5),
      height: expect.closeTo(0.6, 5),
      sourceWidth: 1000,
      sourceHeight: 500,
    });
    expect(found?.boxPx).toBeCloseTo(200, 2);
  });

  it('clips boxes to the frame and drops the ones left without an area', () => {
    const found = decoded([
      { scores: [[DOG, 0.9]], box: [0, 0.5, 0.4, 0.4] },
      { scores: [[DOG, 0.8]], box: [1.5, 0.5, 0.2, 0.2] },
    ]);

    expect(found).toHaveLength(1);
    expect(found[0]?.bbox).toMatchObject({ x: 0, width: expect.closeTo(0.2, 5) });
  });

  it('suppresses overlapping boxes across both species', () => {
    const found = decoded([
      { scores: [[CAT, 0.6]], box: [0.5, 0.5, 0.4, 0.4] },
      { scores: [[DOG, 0.9]], box: [0.51, 0.5, 0.4, 0.4] },
      { scores: [[DOG, 0.7]], box: [0.7, 0.5, 0.4, 0.4] },
    ]);

    expect(found.map(({ species, score }) => [species, Number(score.toFixed(2))])).toEqual([['dog', 0.9], ['dog', 0.7]]);
  });

  it('keeps one species for an animal that scores as both', () => {
    expect(decoded([{ scores: [[CAT, 0.7], [DOG, 0.6]], box: [0.5, 0.5, 0.4, 0.4] }]).map(({ species }) => species)).toEqual(['cat']);
  });

  it('reports an output without the expected tensors', () => {
    expect(decodePetDetections({}, { width: 10, height: 10 })).toMatchObject({ ok: false, error: { code: 'processing_error' } });
  });
});

describe('pet embedder preprocessing', () => {
  it('letterboxes the tight crop on ImageNet grey and normalizes with the ImageNet statistics', () => {
    const frame = frameOf(400, 200, (x) => (x < 200 ? [255, 255, 255] : [0, 0, 0]));
    const tensor = createEmbedderTensor(frame, { x: 0, y: 0, width: 0.5, height: 0.5 });
    const plane = 224 * 224;
    const at = (channel: number, x: number, y: number): number => tensor[channel * plane + y * 224 + x] ?? Number.NaN;

    expect(tensor).toHaveLength(plane * 3);
    expect(at(0, 112, 0)).toBeCloseTo((124 / 255 - 0.485) / 0.229, 5);
    expect(at(1, 112, 55)).toBeCloseTo((116 / 255 - 0.456) / 0.224, 5);
    expect(at(2, 112, 223)).toBeCloseTo((104 / 255 - 0.406) / 0.225, 5);
    expect(at(0, 0, 56)).toBeCloseTo((1 - 0.485) / 0.229, 4);
    expect(at(1, 223, 112)).toBeCloseTo((1 - 0.456) / 0.224, 4);
    expect(at(2, 112, 167)).toBeCloseTo((1 - 0.406) / 0.225, 4);
  });
});

describe('pet crop thumbnails', () => {
  it('keeps the aspect ratio with a longest edge of 160 px', () => {
    const crop = createCropThumbnail(frameOf(800, 400, () => [7, 8, 9]), { x: 0, y: 0, width: 1, height: 1 });
    expect(crop).toMatchObject({ width: 160, height: 80 });
    expect(crop.data).toHaveLength(160 * 80 * 3);
    expect([...crop.data.subarray(0, 3)]).toEqual([7, 8, 9]);
  });

  it('does not enlarge a crop that is already smaller', () => {
    const crop = createCropThumbnail(frameOf(200, 200, () => [7, 8, 9]), { x: 0, y: 0, width: 0.5, height: 0.25 });
    expect(crop).toMatchObject({ width: 100, height: 50 });
  });
});

describe('OnnxPetEngineAdapter', () => {
  it('feeds a decoded frame to the detector and returns its animals', async () => {
    const { adapter, feeds } = harness({
      detector: () => Promise.resolve(detectorOutput([{ scores: [[DOG, 0.9]], box: [0.5, 0.5, 0.5, 0.5] }])),
    });

    const result = await adapter.detect(photo);

    expect(result).toMatchObject({ ok: true, value: [{ species: 'dog', boxPx: 100 }] });
    expect(feeds[0]?.pixel_values?.dims).toEqual([1, 3, 640, 640]);
  });

  it('returns the L2-normalized CLS token of 384 values', async () => {
    const { adapter, feeds } = harness();

    const result = await adapter.embed(photo, detection);

    if (!result.ok) throw new Error(result.error.message);
    const norm = Math.sqrt(Array.from({ length: 384 }, (_item, index) => (index + 1) ** 2).reduce((sum, value) => sum + value, 0));
    expect(result.value).toHaveLength(384);
    expect(result.value[0]).toBeCloseTo(1 / norm, 6);
    expect(result.value[383]).toBeCloseTo(384 / norm, 6);
    expect(feeds[0]?.pixel_values?.dims).toEqual([1, 3, 224, 224]);
  });

  it('rejects an embedding of another width', async () => {
    const { adapter } = harness({
      embedder: () => Promise.resolve({ last_hidden_state: { data: new Float32Array(768), dims: [1, 1, 768] } }),
    });
    expect(await adapter.embed(photo, detection)).toMatchObject({ ok: false, error: { code: 'processing_error' } });
  });

  it('decodes a frame once for detection, embedding and the crop, and again after dispose', async () => {
    const { adapter, decodes, writes } = harness();
    const { signal } = new AbortController();

    await adapter.detect(photo, signal);
    await adapter.embed(photo, detection, signal);
    await adapter.writeCrop(photo, detection, '/pets/obs/a/1-1.jpg', signal);
    expect(decodes).toEqual([signal]);
    expect(writes).toMatchObject([{ outputPath: '/pets/obs/a/1-1.jpg', frame: { width: 160, height: 80 } }]);

    await adapter.dispose();
    await adapter.detect(photo);
    expect(decodes).toHaveLength(2);
  });

  it('loads both models once', async () => {
    const { adapter, sessionPaths } = harness();
    await adapter.load();
    await adapter.load();
    expect(sessionPaths).toEqual(['/models/pet-detector/dfine-s-coco', '/models/pet-embedder/dinov2-small']);
  });

  it('runs both models on the CPU provider only', async () => {
    const providers: (readonly string[])[] = [];
    const { adapter } = harness({
      create: (_modelPath, executionProviders) => {
        providers.push(executionProviders);
        return Promise.resolve(session(() => Promise.resolve({})));
      },
    });
    await adapter.load();
    expect(providers).toEqual([['cpu'], ['cpu']]);
  });

  it('reports models that fail to load and inference that fails to run', async () => {
    const unloadable = harness({ create: () => Promise.reject(new Error('corrupt model')) });
    expect(await unloadable.adapter.load()).toMatchObject({ ok: false, error: { code: 'prerequisites_failed', message: 'corrupt model' } });

    const failing = harness({ detector: () => Promise.reject(new Error('out of memory')) });
    expect(await failing.adapter.detect(photo)).toMatchObject({ ok: false, error: { code: 'processing_error', message: 'out of memory' } });
  });

  it('is available only when both models are installed', async () => {
    expect(await harness().adapter.dependency()).toMatchObject({ ok: true, value: { name: 'pets', available: true, installHint: '' } });

    const partial = harness({ installed: (artifact) => Promise.resolve(ok(artifact.id.startsWith('pet-detector'))) });
    expect(await partial.adapter.dependency()).toMatchObject({
      ok: true,
      value: { available: false, installHint: 'Run: ai-video-cataloger models pets install' },
    });
  });
});
