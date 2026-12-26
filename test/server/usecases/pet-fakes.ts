import {
  PET_EMBEDDING_DIM,
  appError,
  normalizeEmbedding,
  ok,
  type AppError,
  type FaceObservation,
  type Person,
  type PetSpecies,
  type Result,
} from '@core/domain/index.js';
import type { DependencyStatus, FaceFrameInput, PetDetection, PetEnginePort } from '../../../core/server/ports.js';
import { photoArtifactsRoot, photoProxyPath } from '../../../core/server/usecases/photo-artifacts.js';
import { dependency, type InMemoryDownloads, type InMemoryFileSystem, type InMemoryGlobalCatalogStore, type InMemoryPhotosStore } from './test-fakes.js';

const EPOCH = '2026-01-01T00:00:00.000Z';

export const petEmbedding = (axis: number, secondAxis = axis, similarity = 1): number[] =>
  normalizeEmbedding(Array.from({ length: PET_EMBEDDING_DIM }, (_value, index) => {
    if (index === axis) return similarity;
    return index === secondAxis ? Math.sqrt(1 - similarity ** 2) : 0;
  }));

export const petDetection = (overrides: Partial<PetDetection> = {}): PetDetection => ({
  bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.5, sourceWidth: 640, sourceHeight: 480 },
  boxPx: 240,
  species: 'dog',
  score: 0.9,
  ...overrides,
});

export class InMemoryPetEngine implements PetEnginePort {
  loadCalls = 0;
  disposeCalls = 0;
  readonly detectInputs: FaceFrameInput[] = [];
  readonly cropWrites: string[] = [];
  readonly detectionsByPath = new Map<string, PetDetection[]>();
  readonly failurePaths = new Set<string>();
  readonly embeddingBySpecies: Record<PetSpecies, number[]> = { dog: petEmbedding(0), cat: petEmbedding(1) };
  detections: PetDetection[] = [petDetection()];

  load(): Promise<Result<void, AppError>> {
    this.loadCalls += 1;
    return Promise.resolve(ok(undefined));
  }

  detect(frame: FaceFrameInput): Promise<Result<PetDetection[], AppError>> {
    this.detectInputs.push(frame);
    const source = frame.kind === 'image-path' ? frame.frameJpegPath : frame.videoPath;
    if (this.failurePaths.has(source)) {
      return Promise.resolve({ ok: false, error: appError('processing_error', `Failed to decode ${source}`) });
    }
    return Promise.resolve(ok(this.detectionsByPath.get(source) ?? this.detections));
  }

  embed(_frame: FaceFrameInput, detection: PetDetection): Promise<Result<Float32Array, AppError>> {
    return Promise.resolve(ok(new Float32Array(this.embeddingBySpecies[detection.species])));
  }

  writeCrop(_frame: FaceFrameInput, _detection: PetDetection, outputPath: string): Promise<Result<void, AppError>> {
    this.cropWrites.push(outputPath);
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    this.disposeCalls += 1;
    return Promise.resolve(ok(undefined));
  }

  dependency(): Promise<Result<DependencyStatus, AppError>> {
    return Promise.resolve(ok(dependency('pets', true)));
  }
}

export const installPetArtifactsFixture = (downloads: InMemoryDownloads): void => {
  downloads.downloadedArtifacts.add('pet-detector/dfine-s-coco');
  downloads.downloadedArtifacts.add('pet-embedder/dinov2-small');
};

export const petFixture = (overrides: Partial<Person> = {}): Person => ({
  personId: 'pet-1',
  displayName: null,
  kind: 'pet',
  createdAt: EPOCH,
  centroid: petEmbedding(0),
  exemplarCount: 1,
  ...overrides,
});

export const petObservationFixture = (overrides: Partial<FaceObservation> = {}): FaceObservation => ({
  obsId: 'fp-1:pet:1:1',
  fingerprint: 'fp-1',
  kind: 'pet',
  species: 'dog',
  frameTsS: 1,
  bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.5, sourceWidth: 640, sourceHeight: 480 },
  embedding: petEmbedding(0),
  quality: 0.9,
  personId: null,
  cropPath: null,
  media: 'video',
  ...overrides,
});

export const seedAnalyzedVideo = async (
  deps: { fs: InMemoryFileSystem; globalCatalog: InMemoryGlobalCatalogStore },
  input: { fingerprint: string; folder: string; fileName: string },
): Promise<void> => {
  deps.fs.addDirectory(input.folder);
  await deps.globalCatalog.upsertFolder({
    folderId: `folder:${input.folder}`,
    currentPath: input.folder,
    displayName: 'videos',
    firstSeenAt: EPOCH,
    lastSeenAt: EPOCH,
  });
  await deps.globalCatalog.upsertFile({
    fingerprint: input.fingerprint,
    folderId: `folder:${input.folder}`,
    fileName: input.fileName,
    size: 1,
    durationS: 10,
    width: null,
    height: null,
    gpsLat: null,
    gpsLon: null,
    processedAt: EPOCH,
    analyzer: 'claude',
    model: 'sonnet',
    missingAt: null,
    capturedAt: null,
    capturedAtSource: null,
    gpsSource: null,
    gpsAccuracyM: null,
    gpsIntervalKind: null,
    gpsResolvedAt: null,
    place: null,
  });
  await deps.globalCatalog.upsertAnalysis({
    fingerprint: input.fingerprint,
    finalName: input.fileName,
    description: 'a clip',
    transcript: null,
    language: null,
    tags: [],
  });
};

export const seedProxiedPhoto = async (
  deps: { fs: InMemoryFileSystem; photos: InMemoryPhotosStore },
  input: { fingerprint: string; folder: string; fileName: string; proxyWidth: number; proxyHeight: number },
): Promise<string> => {
  const { fingerprint, fileName, proxyWidth, proxyHeight } = input;
  const currentPath = `${input.folder}/${fileName}`;
  const proxyPath = photoProxyPath(deps.fs, photoArtifactsRoot(deps.fs, deps.photos), fingerprint);
  deps.fs.addDirectory(input.folder);
  deps.fs.addFile(proxyPath, { content: `proxy-${fingerprint}` });
  await deps.photos.upsertPhoto({
    fingerprint,
    folderId: 'photo-folder',
    fileName,
    currentPath,
    ext: 'jpg',
    size: 1,
    width: proxyWidth,
    height: proxyHeight,
    orientation: null,
    cameraMake: null,
    cameraModel: null,
    lens: null,
    iso: null,
    fNumber: null,
    exposureTime: null,
    exifRating: null,
    capturedAt: null,
    capturedAtSource: 'file_mtime',
    gpsLat: null,
    gpsLon: null,
    gpsSource: null,
    gpsAccuracyM: null,
    gpsIntervalKind: null,
    gpsResolvedAt: null,
    placeName: null,
    placeRegion: null,
    placeCountry: null,
    placeCountryCode: null,
    placeDistanceM: null,
    placeDataset: null,
    discoveredAt: EPOCH,
    exifReadAt: EPOCH,
    proxyState: 'done',
    proxyWidth,
    proxyHeight,
    thumbState: 'done',
    missingAt: null,
    selectedConfigId: null,
  });
  await deps.photos.upsertSighting({ fingerprint, currentPath, folderId: 'photo-folder', size: 1, mtimeMs: 1, lastSeenAt: EPOCH });
  return proxyPath;
};
