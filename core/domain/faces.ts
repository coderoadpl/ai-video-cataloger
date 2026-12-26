import { z } from 'zod';

export const SUBJECT_KINDS = ['face', 'pet'] as const;
export const subjectKindSchema = z.enum(SUBJECT_KINDS);
export type SubjectKind = z.output<typeof subjectKindSchema>;

export const PET_SPECIES = ['dog', 'cat'] as const;
export const petSpeciesSchema = z.enum(PET_SPECIES);
export type PetSpecies = z.output<typeof petSpeciesSchema>;

export const FACE_EMBEDDING_DIM = 128;

export const PET_EMBEDDING_DIM = 384;

export const EMBEDDING_DIM_BY_KIND = { face: FACE_EMBEDDING_DIM, pet: PET_EMBEDDING_DIM } as const;

export const FACE_ENGINE_VERSION = 2;

export const PET_ENGINE_VERSION = 1;

export const DEFAULT_FACE_CLUSTER_CUT_SIMILARITY = 0.56;

export const FACE_CLUSTER_MIN_STRONG_FRACTION = 0.3;

export const FACE_IDENTITY_MIN_SCORE = 0.75;

export const FACE_CLUSTERING = {
  autoAssignSimilarity: 0.5,
  autoAssignMargin: 0.05,
  reviewBandMin: 0.36,
  clusterCutSimilarity: DEFAULT_FACE_CLUSTER_CUT_SIMILARITY,
  edgeBlockSize: 256,
  newClusterSimilarity: 0.5,
  newClusterMinObservations: 2,
  autoMergeSimilarity: 0.55,
  autoMergeMinPairs: 2,
} as const;

export const FACE_QUALITY = {
  minScore: 0.7,
  minBoxPx: 48,
} as const;

export const SUBJECT_ENGINE_VERSION = {
  face: FACE_ENGINE_VERSION,
  pet: PET_ENGINE_VERSION,
} as const satisfies Record<SubjectKind, number>;

export const PET_CLUSTERING = {
  reviewBandMin: 0.2,
  clusterCutSimilarity: 0.35,
  minStrongFraction: 0.3,
  autoAssignSimilarity: 0.6,
  autoAssignMargin: 0.08,
  newClusterSimilarity: 0.35,
  newClusterMinObservations: 2,
} as const;

export const PET_QUALITY = {
  minScore: 0.55,
  minBoxPx: 48,
} as const;

interface SubjectClusteringProfile {
  embeddingDim: number;
  personIdPrefix: string;
  identityMinScore: number;
  minBoxPx: number;
  reviewBandMin: number;
  clusterCutSimilarity: number;
  minStrongFraction: number;
  autoAssignSimilarity: number;
  autoAssignMargin: number;
  newClusterSimilarity: number;
  newClusterMinObservations: number;
  separatesByPhotoAndSpecies: boolean;
}

const CLUSTERING_PROFILES: Record<SubjectKind, SubjectClusteringProfile> = {
  face: {
    ...FACE_CLUSTERING,
    embeddingDim: FACE_EMBEDDING_DIM,
    personIdPrefix: 'person-',
    identityMinScore: FACE_IDENTITY_MIN_SCORE,
    minBoxPx: FACE_QUALITY.minBoxPx,
    minStrongFraction: FACE_CLUSTER_MIN_STRONG_FRACTION,
    separatesByPhotoAndSpecies: false,
  },
  pet: {
    ...PET_CLUSTERING,
    embeddingDim: PET_EMBEDDING_DIM,
    personIdPrefix: 'pet-',
    identityMinScore: PET_QUALITY.minScore,
    minBoxPx: PET_QUALITY.minBoxPx,
    separatesByPhotoAndSpecies: true,
  },
};

export const FACE_LIMITS = {
  maxFramesPerVideo: 6,
  maxExemplarsPerPerson: 5,
  maxExemplarsPerFile: 1,
  exemplarCropMaxPx: 160,
} as const;

export const EXEMPLAR_BBOX_MIN_IOU = 0.5;

export interface ExemplarCandidate {
  obsId: string;
  fingerprint: string;
  quality: number;
  cropPath: string | null;
}

export const selectExemplars = <T extends ExemplarCandidate>(observations: readonly T[]): T[] => {
  const ordered = [...observations].sort(
    (left, right) => right.quality - left.quality || left.obsId.localeCompare(right.obsId),
  );
  const takenFingerprints = new Set<string>();
  const selected: T[] = [];
  for (const candidate of ordered) {
    if (selected.length >= FACE_LIMITS.maxExemplarsPerPerson) break;
    if (takenFingerprints.has(candidate.fingerprint)) continue;
    takenFingerprints.add(candidate.fingerprint);
    selected.push(candidate);
  }
  return selected;
};

export const selectDisplayedExemplars = <T extends ExemplarCandidate>(observations: readonly T[]): T[] =>
  selectExemplars(observations.filter((observation) => observation.cropPath !== null));

export interface FaceObservationSummary extends ExemplarCandidate {
  personId: string | null;
  media: 'video' | 'photo';
  species?: PetSpecies;
}

export interface PersonObservationTotals {
  observationCount: number;
  videoCount: number;
  photoCount: number;
  videoFileCount: number;
  photoFileCount: number;
  exemplars: FaceObservationSummary[];
}

interface PersonObservationAccumulator {
  videoCount: number;
  photoCount: number;
  videoFingerprints: Set<string>;
  photoFingerprints: Set<string>;
  candidates: FaceObservationSummary[];
}

export const totalsByPerson = (
  observations: readonly FaceObservationSummary[],
): Map<string, PersonObservationTotals> => {
  const accumulators = new Map<string, PersonObservationAccumulator>();
  for (const observation of observations) {
    if (observation.personId === null) continue;
    const accumulator = accumulators.get(observation.personId) ?? {
      videoCount: 0,
      photoCount: 0,
      videoFingerprints: new Set<string>(),
      photoFingerprints: new Set<string>(),
      candidates: [],
    };
    if (observation.media === 'video') {
      accumulator.videoCount += 1;
      accumulator.videoFingerprints.add(observation.fingerprint);
    } else {
      accumulator.photoCount += 1;
      accumulator.photoFingerprints.add(observation.fingerprint);
    }
    accumulator.candidates.push(observation);
    accumulators.set(observation.personId, accumulator);
  }
  return new Map([...accumulators].map(([personId, accumulator]) => [personId, {
    observationCount: accumulator.videoCount + accumulator.photoCount,
    videoCount: accumulator.videoCount,
    photoCount: accumulator.photoCount,
    videoFileCount: accumulator.videoFingerprints.size,
    photoFileCount: accumulator.photoFingerprints.size,
    exemplars: selectDisplayedExemplars(accumulator.candidates),
  }]));
};

export interface FaceObsIdParts {
  fingerprint: string;
  frameIndex: number;
  detectionIndex: number;
}

export const parseFaceObsId = (obsId: string): FaceObsIdParts | null => parseSubjectObsId(obsId, 'face');

export const faceObsId = (parts: FaceObsIdParts): string =>
  `${parts.fingerprint}:face:${parts.frameIndex}:${parts.detectionIndex}`;

export const petObsId = (parts: FaceObsIdParts): string =>
  `${parts.fingerprint}:pet:${parts.frameIndex}:${parts.detectionIndex}`;

export const parsePetObsId = (obsId: string): FaceObsIdParts | null => parseSubjectObsId(obsId, 'pet');

const parseSubjectObsId = (obsId: string, kind: SubjectKind): FaceObsIdParts | null => {
  const marker = `:${kind}:`;
  const markerIndex = obsId.indexOf(marker);
  if (markerIndex <= 0) return null;
  const fingerprint = obsId.slice(0, markerIndex);
  const rest = obsId.slice(markerIndex + marker.length).split(':');
  if (rest.length !== 2) return null;
  const [frameRaw, detectionRaw] = rest;
  if (frameRaw === undefined || detectionRaw === undefined) return null;
  if (!/^[1-9][0-9]*$/.test(frameRaw) || !/^[1-9][0-9]*$/.test(detectionRaw)) return null;
  return { fingerprint, frameIndex: Number(frameRaw), detectionIndex: Number(detectionRaw) };
};

export const faceCropFileName = (parts: FaceObsIdParts): string => `${parts.frameIndex}-${parts.detectionIndex}.jpg`;

export const boxIoU = (left: FaceBox, right: FaceBox): number => {
  if (left.width <= 0 || left.height <= 0 || right.width <= 0 || right.height <= 0) return 0;
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.width, right.x + right.width);
  const y2 = Math.min(left.y + left.height, right.y + right.height);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (intersection === 0) return 0;
  const union = left.width * left.height + right.width * right.height - intersection;
  return union <= 0 ? 0 : intersection / union;
};

export interface ExemplarPlanObservation extends ExemplarCandidate {
  personId: string;
  frameTsS: number | null;
  media: FaceObservation['media'];
  bbox: FaceBox;
}

export interface ExemplarBackfillItem {
  obsId: string;
  fingerprint: string;
  personId: string;
  frameIndex: number;
  detectionIndex: number;
  frameTsS: number | null;
  media: FaceObservation['media'];
  bbox: FaceBox;
}

export interface ExemplarBackfillPlan {
  items: ExemplarBackfillItem[];
  personsWithoutExemplar: number;
  observationsUnaddressable: number;
}

export const planExemplarBackfill = (
  observations: readonly ExemplarPlanObservation[],
): ExemplarBackfillPlan => {
  const byPerson = new Map<string, ExemplarPlanObservation[]>();
  for (const observation of observations) {
    const bucket = byPerson.get(observation.personId);
    if (bucket === undefined) byPerson.set(observation.personId, [observation]);
    else bucket.push(observation);
  }

  const items: ExemplarBackfillItem[] = [];
  let personsWithoutExemplar = 0;
  let observationsUnaddressable = 0;

  for (const members of byPerson.values()) {
    const selected = selectExemplars(members);
    if (!selected.some((observation) => observation.cropPath !== null)) personsWithoutExemplar += 1;
    for (const observation of selected) {
      if (observation.cropPath !== null) continue;
      const parsed = parseFaceObsId(observation.obsId);
      if (parsed === null || (observation.media === 'video' && observation.frameTsS === null)) {
        observationsUnaddressable += 1;
        continue;
      }
      items.push({
        obsId: observation.obsId,
        fingerprint: observation.fingerprint,
        personId: observation.personId,
        frameIndex: parsed.frameIndex,
        detectionIndex: parsed.detectionIndex,
        frameTsS: observation.frameTsS,
        media: observation.media,
        bbox: observation.bbox,
      });
    }
  }

  items.sort((left, right) =>
    left.fingerprint.localeCompare(right.fingerprint)
    || left.frameIndex - right.frameIndex
    || left.detectionIndex - right.detectionIndex);

  return { items, personsWithoutExemplar, observationsUnaddressable };
};

export const faceBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  sourceWidth: z.number().int().positive().optional(),
  sourceHeight: z.number().int().positive().optional(),
});
export type FaceBox = z.output<typeof faceBoxSchema>;

export const facePointSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type FacePoint = z.output<typeof facePointSchema>;

export const faceLandmarksSchema = z.object({
  leftEye: facePointSchema,
  rightEye: facePointSchema,
  nose: facePointSchema,
  leftMouth: facePointSchema,
  rightMouth: facePointSchema,
});
export type FaceLandmarks = z.output<typeof faceLandmarksSchema>;

const embeddingSchema = z.array(z.number());

const matchesKindDimension = (kind: SubjectKind, embedding: readonly number[]): boolean =>
  embedding.length === EMBEDDING_DIM_BY_KIND[kind];

export const subjectEmbeddingSchema = (kind: SubjectKind): z.ZodType<number[]> =>
  embeddingSchema.length(EMBEDDING_DIM_BY_KIND[kind]);

export const personSchema = z.object({
  personId: z.string().min(1),
  displayName: z.string().min(1).nullable(),
  kind: subjectKindSchema,
  createdAt: z.iso.datetime(),
  centroid: embeddingSchema,
  exemplarCount: z.number().int().nonnegative(),
}).refine((person) => matchesKindDimension(person.kind, person.centroid), {
  path: ['centroid'],
  message: 'Centroid length does not match the subject kind',
});
export type Person = z.output<typeof personSchema>;

export const faceObservationSchema = z.object({
  obsId: z.string().min(1),
  fingerprint: z.string().min(1),
  kind: subjectKindSchema,
  species: petSpeciesSchema.nullable().optional(),
  frameTsS: z.number().nonnegative().nullable(),
  bbox: faceBoxSchema,
  embedding: embeddingSchema,
  quality: z.number(),
  personId: z.string().min(1).nullable(),
  cropPath: z.string().min(1).nullable(),
  media: z.enum(['video', 'photo']).default('video'),
}).refine((observation) => matchesKindDimension(observation.kind, observation.embedding), {
  path: ['embedding'],
  message: 'Embedding length does not match the subject kind',
}).refine((observation) => (observation.kind === 'pet') === ((observation.species ?? null) !== null), {
  path: ['species'],
  message: 'Species is required for a pet and forbidden for a face',
});
export type FaceObservation = z.output<typeof faceObservationSchema>;

export interface SimilarityTransform {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

export const passesFaceQuality = (candidate: { score: number; boxPx: number }): boolean =>
  candidate.score >= FACE_QUALITY.minScore && candidate.boxPx >= FACE_QUALITY.minBoxPx;

export const dotProduct = (left: readonly number[], right: readonly number[]): number => {
  let sum = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) sum += (left[index] ?? 0) * (right[index] ?? 0);
  return sum;
};

export const magnitude = (vector: readonly number[]): number => Math.sqrt(dotProduct(vector, vector));

export const cosineSimilarity = (left: readonly number[], right: readonly number[]): number => {
  const denominator = magnitude(left) * magnitude(right);
  if (denominator === 0) return 0;
  return dotProduct(left, right) / denominator;
};

export const normalizeEmbedding = (vector: readonly number[]): number[] => {
  const norm = magnitude(vector);
  if (norm === 0) return vector.map(() => 0);
  return vector.map((value) => value / norm);
};

export const updateCentroid = (
  centroid: readonly number[],
  exemplarCount: number,
  embedding: readonly number[],
): number[] => {
  if (exemplarCount <= 0) return normalizeEmbedding(embedding);
  const mean = centroid.map((value, index) => (value * exemplarCount + (embedding[index] ?? 0)) / (exemplarCount + 1));
  return normalizeEmbedding(mean);
};

export interface PersonCentroid {
  personId: string;
  centroid: readonly number[];
}

export type FaceAssignment =
  | { decision: 'assign'; personId: string; similarity: number; margin: number }
  | { decision: 'review'; personId: string; similarity: number; margin: number }
  | { decision: 'unassigned'; similarity: number; margin: number };

export const classifyFace = (
  embedding: readonly number[],
  people: readonly PersonCentroid[],
  kind: SubjectKind = 'face',
): FaceAssignment => {
  const profile = CLUSTERING_PROFILES[kind];
  const ranked = people
    .map((person) => ({ personId: person.personId, similarity: cosineSimilarity(embedding, person.centroid) }))
    .sort((left, right) => right.similarity - left.similarity);

  const best = ranked[0];
  if (best === undefined) return { decision: 'unassigned', similarity: 0, margin: 0 };

  const runnerUp = ranked[1]?.similarity ?? 0;
  const margin = best.similarity - runnerUp;

  if (best.similarity >= profile.autoAssignSimilarity && margin >= profile.autoAssignMargin) {
    return { decision: 'assign', personId: best.personId, similarity: best.similarity, margin };
  }
  if (best.similarity >= profile.reviewBandMin) {
    return { decision: 'review', personId: best.personId, similarity: best.similarity, margin };
  }
  return { decision: 'unassigned', similarity: best.similarity, margin };
};

type UnitVector = Float32Array;

const toUnitVector = (vector: readonly number[]): UnitVector => Float32Array.from(normalizeEmbedding(vector));

const unitDot = (left: UnitVector, right: UnitVector): number => {
  let sum = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) sum += (left[index] ?? 0) * (right[index] ?? 0);
  return sum;
};

const unitDistance = (left: UnitVector, right: UnitVector): number => {
  let sum = 0;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    sum += delta * delta;
  }
  return Math.sqrt(sum);
};

interface SeedPool {
  profile: SubjectClusteringProfile;
  units: readonly UnitVector[];
  compatible: (left: number, right: number) => boolean;
  available: (index: number) => boolean;
  supporterCounts: Int32Array;
  similarNeighbours: (number[] | null)[];
}

const MAX_TRACKED_SEED_NEIGHBOURS = 256;

const createSeedPool = (
  profile: SubjectClusteringProfile,
  units: readonly UnitVector[],
  compatible: (left: number, right: number) => boolean,
  available: (index: number) => boolean,
): SeedPool => ({
  profile,
  units,
  compatible,
  available,
  supporterCounts: new Int32Array(units.length),
  similarNeighbours: units.map(() => []),
});

const supports = (pool: SeedPool, candidate: number, other: number): boolean =>
  candidate !== other && pool.compatible(candidate, other)
  && unitDot(pool.units[candidate] ?? new Float32Array(), pool.units[other] ?? new Float32Array())
    >= pool.profile.newClusterSimilarity;

const rememberNeighbour = (pool: SeedPool, candidate: number, other: number): void => {
  const neighbours = pool.similarNeighbours[candidate];
  if (neighbours === null || neighbours === undefined) return;
  if (neighbours.length < MAX_TRACKED_SEED_NEIGHBOURS) neighbours.push(other);
  else pool.similarNeighbours[candidate] = null;
};

function* countSupporters(pool: SeedPool, indices: readonly number[]): Generator<'identities', void> {
  for (let position = 0; position < indices.length; position += 1) {
    const candidate = indices[position] ?? 0;
    const unit = pool.units[candidate] ?? new Float32Array();
    for (let otherPosition = position + 1; otherPosition < indices.length; otherPosition += 1) {
      const other = indices[otherPosition] ?? 0;
      if (unitDot(unit, pool.units[other] ?? new Float32Array()) < pool.profile.newClusterSimilarity) continue;
      rememberNeighbour(pool, candidate, other);
      rememberNeighbour(pool, other, candidate);
      if (pool.compatible(candidate, other)) pool.supporterCounts[candidate] = (pool.supporterCounts[candidate] ?? 0) + 1;
      if (pool.compatible(other, candidate)) pool.supporterCounts[other] = (pool.supporterCounts[other] ?? 0) + 1;
    }
    yield 'identities';
  }
}

function* withdrawSupporter(
  pool: SeedPool,
  remaining: () => readonly number[],
  withdrawn: number,
): Generator<'identities', void> {
  const neighbours = pool.similarNeighbours[withdrawn] ?? null;
  const affected = neighbours ?? remaining().filter((index) => supports(pool, index, withdrawn));
  for (const index of affected) {
    if (!pool.available(index) || !pool.compatible(index, withdrawn)) continue;
    pool.supporterCounts[index] = (pool.supporterCounts[index] ?? 0) - 1;
  }
  if (neighbours === null) yield 'identities';
}

const mostSupportedCandidate = (pool: SeedPool, indices: readonly number[], attempted: ReadonlySet<number>): number | undefined => {
  let best: number | undefined;
  for (const index of indices) {
    if (!pool.available(index) || attempted.has(index)) continue;
    if (best === undefined || (pool.supporterCounts[index] ?? 0) > (pool.supporterCounts[best] ?? 0)) best = index;
  }
  return best;
};

const groupAroundAnchor = (pool: SeedPool, indices: readonly number[], anchor: number): number[] => {
  const anchorUnit = pool.units[anchor] ?? new Float32Array();
  const supporters = indices
    .filter((index) => pool.available(index) && supports(pool, anchor, index))
    .map((index) => ({ index, similarity: unitDot(anchorUnit, pool.units[index] ?? new Float32Array()) }))
    .sort((left, right) => right.similarity - left.similarity || left.index - right.index);
  const group = [anchor];
  for (const supporter of supporters) {
    const coherent = group.every((member) => member === anchor || supports(pool, member, supporter.index));
    if (coherent) group.push(supporter.index);
  }
  return group;
};

function* pickClusterSeed(pool: SeedPool, indices: readonly number[]): Generator<'identities', number[]> {
  const attempted = new Set<number>();
  for (;;) {
    const anchor = mostSupportedCandidate(pool, indices, attempted);
    if (anchor === undefined || (pool.supporterCounts[anchor] ?? 0) + 1 < pool.profile.newClusterMinObservations) return [];
    const group = groupAroundAnchor(pool, indices, anchor);
    if (group.length >= pool.profile.newClusterMinObservations) return group.sort((left, right) => left - right);
    attempted.add(anchor);
    yield 'identities';
  }
}

const drainSteps = <T>(steps: Generator<unknown, T>): T => {
  let step = steps.next();
  while (step.done !== true) step = steps.next();
  return step.value;
};

export const findNewClusterSeed = (
  embeddings: readonly (readonly number[])[],
  compatible: (left: number, right: number) => boolean = () => true,
  kind: SubjectKind = 'face',
): number[] => {
  const indices = embeddings.map((_embedding, index) => index);
  const pool = createSeedPool(CLUSTERING_PROFILES[kind], embeddings.map(toUnitVector), compatible, () => true);
  return drainSteps((function* () {
    yield* countSupporters(pool, indices);
    return yield* pickClusterSeed(pool, indices);
  })());
};

const meanEmbedding = (embeddings: readonly (readonly number[])[], dimension: number): number[] => {
  const totals = Array.from({ length: dimension }, () => 0);
  if (embeddings.length === 0) return totals;
  for (const embedding of embeddings) {
    embedding.forEach((value, index) => {
      const current = totals[index];
      if (current !== undefined) totals[index] = current + value;
    });
  }
  return normalizeEmbedding(totals.map((value) => value / embeddings.length));
};

export interface SubjectSighting {
  fingerprint?: string | undefined;
  media?: FaceObservation['media'] | undefined;
  species?: PetSpecies | null | undefined;
}

export interface SubjectTraits {
  photos: Set<string>;
  species: Set<PetSpecies>;
}

const NO_TRAITS: SubjectTraits = { photos: new Set(), species: new Set() };

const traitsOf = (profile: SubjectClusteringProfile, sighting: SubjectSighting): SubjectTraits =>
  !profile.separatesByPhotoAndSpecies
    ? NO_TRAITS
    : {
        photos: new Set(sighting.media === 'photo' && sighting.fingerprint !== undefined ? [sighting.fingerprint] : []),
        species: new Set(sighting.species === null || sighting.species === undefined ? [] : [sighting.species]),
      };

export const areDistinctAnimals = (left: SubjectTraits, right: SubjectTraits): boolean => {
  const [fewer, more] = left.photos.size <= right.photos.size ? [left.photos, right.photos] : [right.photos, left.photos];
  for (const photo of fewer) if (more.has(photo)) return true;
  for (const species of left.species) if (right.species.size > 0 && !right.species.has(species)) return true;
  return false;
};

const absorbTraits = (target: SubjectTraits, source: SubjectTraits): void => {
  for (const photo of source.photos) target.photos.add(photo);
  for (const species of source.species) target.species.add(species);
};

export const dominantSpecies = (sightings: readonly { species?: PetSpecies | undefined }[]): PetSpecies | null => {
  let dominant: { species: PetSpecies; count: number } | null = null;
  for (const species of PET_SPECIES) {
    const count = sightings.filter((sighting) => sighting.species === species).length;
    if (count > (dominant?.count ?? 0)) dominant = { species, count };
  }
  return dominant?.species ?? null;
};

export const animalTraitsByPerson = (observations: readonly FaceObservationSummary[]): Map<string, SubjectTraits> => {
  const sightings = new Map<string, FaceObservationSummary[]>();
  for (const observation of observations) {
    if (observation.personId === null) continue;
    const known = sightings.get(observation.personId);
    if (known === undefined) sightings.set(observation.personId, [observation]);
    else known.push(observation);
  }
  return new Map([...sightings].map(([personId, members]) => {
    const species = dominantSpecies(members);
    return [personId, {
      photos: new Set(members.filter((member) => member.media === 'photo').map((member) => member.fingerprint)),
      species: new Set(species === null ? [] : [species]),
    }];
  }));
};

export interface IdentityCandidate extends SubjectSighting {
  obsId: string;
  embedding: readonly number[];
  quality: number;
}

export interface IdentityPerson {
  personId: string;
  centroid: readonly number[];
  exemplarCount: number;
  memberObsIds: readonly string[];
  photoFingerprints?: readonly string[] | undefined;
  species?: PetSpecies | null | undefined;
}

export type IdentityTarget =
  | { kind: 'existing'; personId: string }
  | { kind: 'created'; index: number };

export type IdentityStep =
  | { kind: 'create'; index: number; memberObsIds: string[]; centroid: number[] }
  | { kind: 'assign'; obsId: string; target: IdentityTarget };

interface IdentityGroup {
  target: IdentityTarget;
  centroid: number[];
  unit: UnitVector;
  exemplarCount: number;
  members: Set<string>;
  traits: SubjectTraits;
  drift: number;
  refreshedAtDrift: number;
}

interface TrackedSimilarity {
  similarity: number;
  drift: number;
}

interface PlannedCandidate {
  obsId: string;
  embedding: readonly number[];
  unit: UnitVector;
  partners: ReadonlySet<string> | undefined;
  traits: SubjectTraits;
  nearGroups: Map<number, TrackedSimilarity>;
}

// Similarity to a centroid moves by at most the centroid's drift, so an untracked group stays below
// trackingFloor + refreshDrift (< autoAssign − 2·margin) and cannot change an assign decision before its refresh.
const IDENTITY_TRACKING = {
  trackingFloor: 0.2,
  refreshDrift: 0.15,
} as const;

export function* planIdentityAssignmentSteps(
  pool: readonly IdentityCandidate[],
  people: readonly IdentityPerson[],
  cannotLink: readonly (readonly [string, string])[],
  kind: SubjectKind = 'face',
): Generator<'identities', IdentityStep[]> {
  const profile = CLUSTERING_PROFILES[kind];
  const blocked = new Map<string, Set<string>>();
  for (const [left, right] of cannotLink) {
    blocked.set(left, (blocked.get(left) ?? new Set<string>()).add(right));
    blocked.set(right, (blocked.get(right) ?? new Set<string>()).add(left));
  }
  const groups: IdentityGroup[] = [...people]
    .sort((left, right) => left.personId.localeCompare(right.personId))
    .map((person) => ({
      target: { kind: 'existing', personId: person.personId },
      centroid: [...person.centroid],
      unit: toUnitVector(person.centroid),
      exemplarCount: person.exemplarCount,
      members: new Set(person.memberObsIds),
      traits: {
        photos: new Set(person.photoFingerprints ?? []),
        species: new Set(person.species === null || person.species === undefined ? [] : [person.species]),
      },
      drift: 0,
      refreshedAtDrift: 0,
    }));
  const candidates: PlannedCandidate[] = [...pool]
    .filter((candidate) => candidate.quality >= profile.identityMinScore)
    .sort((left, right) => right.quality - left.quality || left.obsId.localeCompare(right.obsId))
    .map((candidate) => ({
      obsId: candidate.obsId,
      embedding: candidate.embedding,
      unit: toUnitVector(candidate.embedding),
      partners: blocked.get(candidate.obsId),
      traits: traitsOf(profile, candidate),
      nearGroups: new Map(),
    }));
  const assigned = new Uint8Array(candidates.length);
  const indices = candidates.map((_candidate, index) => index);
  const steps: IdentityStep[] = [];
  let createdCount = 0;
  let seedPool: SeedPool | undefined;

  const unassignedIndices = (): number[] => indices.filter((index) => assigned[index] === 0);

  const blocks = (group: IdentityGroup, candidate: PlannedCandidate): boolean => {
    if (areDistinctAnimals(group.traits, candidate.traits)) return true;
    if (candidate.partners === undefined) return false;
    for (const partner of candidate.partners) if (group.members.has(partner)) return true;
    return false;
  };

  function* refreshGroup(groupIndex: number): Generator<'identities', void> {
    const group = groups[groupIndex];
    if (group === undefined) return;
    for (const index of indices) {
      const candidate = candidates[index];
      if (assigned[index] === 1 || candidate === undefined) continue;
      const similarity = unitDot(candidate.unit, group.unit);
      if (similarity >= IDENTITY_TRACKING.trackingFloor || candidate.nearGroups.has(groupIndex)) {
        candidate.nearGroups.set(groupIndex, { similarity, drift: group.drift });
      }
    }
    group.refreshedAtDrift = group.drift;
    yield 'identities';
  }

  function* markAssigned(members: readonly number[]): Generator<'identities', void> {
    for (const member of members) assigned[member] = 1;
    if (seedPool === undefined) return;
    for (const member of members) yield* withdrawSupporter(seedPool, unassignedIndices, member);
  }

  const bestGroupFor = (candidate: PlannedCandidate): number | undefined => {
    let best: number | undefined;
    let bestSimilarity = Number.NEGATIVE_INFINITY;
    let runnerUp = Number.NEGATIVE_INFINITY;
    for (const [groupIndex, tracked] of candidate.nearGroups) {
      const group = groups[groupIndex];
      if (group === undefined || blocks(group, candidate)) continue;
      if (tracked.drift !== group.drift) {
        tracked.similarity = unitDot(candidate.unit, group.unit);
        tracked.drift = group.drift;
      }
      const { similarity } = tracked;
      if (best === undefined || similarity > bestSimilarity || (similarity === bestSimilarity && groupIndex < best)) {
        runnerUp = bestSimilarity;
        best = groupIndex;
        bestSimilarity = similarity;
      } else if (similarity > runnerUp) {
        runnerUp = similarity;
      }
    }
    const clears = bestSimilarity >= profile.autoAssignSimilarity
      && bestSimilarity - runnerUp >= profile.autoAssignMargin;
    return clears ? best : undefined;
  };

  function* assignPass(): Generator<'identities', boolean> {
    let progressed = false;
    for (const index of indices) {
      const candidate = candidates[index];
      if (assigned[index] === 1 || candidate === undefined) continue;
      const groupIndex = bestGroupFor(candidate);
      const group = groupIndex === undefined ? undefined : groups[groupIndex];
      if (groupIndex === undefined || group === undefined) continue;
      group.centroid = updateCentroid(group.centroid, group.exemplarCount, candidate.embedding);
      const unit = toUnitVector(group.centroid);
      group.drift += unitDistance(group.unit, unit);
      group.unit = unit;
      group.exemplarCount += 1;
      group.members.add(candidate.obsId);
      absorbTraits(group.traits, candidate.traits);
      steps.push({ kind: 'assign', obsId: candidate.obsId, target: group.target });
      progressed = true;
      yield* markAssigned([index]);
      if (group.drift - group.refreshedAtDrift >= IDENTITY_TRACKING.refreshDrift) yield* refreshGroup(groupIndex);
    }
    yield 'identities';
    return progressed;
  }

  function* seedPass(): Generator<'identities', boolean> {
    const usable = unassignedIndices();
    if (usable.length < profile.newClusterMinObservations) return false;
    if (seedPool === undefined) {
      seedPool = createSeedPool(
        profile,
        candidates.map((candidate) => candidate.unit),
        (left, right) => {
          const leftCandidate = candidates[left];
          const rightCandidate = candidates[right];
          return leftCandidate !== undefined && rightCandidate !== undefined
            && rightCandidate.partners?.has(leftCandidate.obsId) !== true
            && !areDistinctAnimals(leftCandidate.traits, rightCandidate.traits);
        },
        (index) => assigned[index] === 0,
      );
      yield* countSupporters(seedPool, usable);
    }
    const seed = yield* pickClusterSeed(seedPool, usable);
    if (seed.length === 0) return false;
    const members = seed.flatMap((index) => candidates[index] ?? []);
    const index = createdCount;
    createdCount += 1;
    const centroid = meanEmbedding(members.map((member) => member.embedding), profile.embeddingDim);
    const traits: SubjectTraits = { photos: new Set(), species: new Set() };
    for (const member of members) absorbTraits(traits, member.traits);
    groups.push({
      target: { kind: 'created', index },
      centroid,
      unit: toUnitVector(centroid),
      exemplarCount: members.length,
      members: new Set(members.map((member) => member.obsId)),
      traits,
      drift: 0,
      refreshedAtDrift: 0,
    });
    steps.push({ kind: 'create', index, memberObsIds: members.map((member) => member.obsId), centroid });
    yield* markAssigned(seed);
    yield* refreshGroup(groups.length - 1);
    return true;
  }

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) yield* refreshGroup(groupIndex);
  for (;;) {
    if (yield* assignPass()) continue;
    if (!(yield* seedPass())) break;
  }
  return steps;
}

export const planIdentityAssignments = (
  pool: readonly IdentityCandidate[],
  people: readonly IdentityPerson[],
  cannotLink: readonly (readonly [string, string])[],
  kind: SubjectKind = 'face',
): IdentityStep[] => drainSteps(planIdentityAssignmentSteps(pool, people, cannotLink, kind));

export interface FaceClusterInput extends SubjectSighting {
  obsId: string;
  embedding: readonly number[];
  quality: number;
  boxPx?: number | undefined;
}

export interface FaceCluster {
  personId: string;
  centroid: number[];
  memberObsIds: string[];
}

export interface FaceClusteringOutcome {
  constraintsApplied: { mustLink: number; cannotLink: number };
  constraintConflicts: number;
  constraintsStale: number;
  clusters: FaceCluster[];
  unassignedObsIds: string[];
}

export interface FaceClusteringOptions {
  kind?: SubjectKind | undefined;
  constraints?: { mustLink: readonly (readonly [string, string])[]; cannotLink: readonly (readonly [string, string])[] };
  clusterCutSimilarity?: number | undefined;
  minStrongFraction?: number | undefined;
  onSimilarityBlock?: ((candidatePairs: number) => void) | undefined;
}

const personIdFromSeed = (prefix: string, seedObsId: string, taken: ReadonlySet<string>): string => {
  const base = `${prefix}${seedObsId.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase().slice(0, 32)}`;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
};

interface AgglomerativeCluster {
  constrained: Set<number>;
  id: number;
  members: number[];
  minObsId: string;
  totals: number[];
  traits: SubjectTraits;
}

interface MergeCandidate {
  leftId: number;
  rightId: number;
  score: number;
  strongFraction: number;
  mergedSize: number;
  minRank: number;
}

type NumericArray = Float64Array | Uint32Array | Uint8Array | readonly number[];

const at = (array: NumericArray, index: number): number => array[index] ?? 0;

class MergeHeap {
  private scores: Float64Array;
  private strongFractions: Float64Array;
  private mergedSizes: Uint32Array;
  private minRanks: Uint32Array;
  private leftIds: Uint32Array;
  private rightIds: Uint32Array;
  private length = 0;

  constructor(capacity: number) {
    const initialCapacity = Math.max(16, capacity);
    this.scores = new Float64Array(initialCapacity);
    this.strongFractions = new Float64Array(initialCapacity);
    this.mergedSizes = new Uint32Array(initialCapacity);
    this.minRanks = new Uint32Array(initialCapacity);
    this.leftIds = new Uint32Array(initialCapacity);
    this.rightIds = new Uint32Array(initialCapacity);
  }

  push(candidate: MergeCandidate): void {
    if (this.length === this.scores.length) this.grow();
    const index = this.length;
    this.scores[index] = candidate.score;
    this.strongFractions[index] = candidate.strongFraction;
    this.mergedSizes[index] = candidate.mergedSize;
    this.minRanks[index] = candidate.minRank;
    this.leftIds[index] = candidate.leftId;
    this.rightIds[index] = candidate.rightId;
    this.length += 1;
    this.bubbleUp(index);
  }

  pop(): MergeCandidate | undefined {
    if (this.length === 0) return undefined;
    const first = this.candidateAt(0);
    this.length -= 1;
    if (this.length > 0) {
      this.copy(this.length, 0);
      this.bubbleDown(0);
    }
    return first;
  }

  private grow(): void {
    const capacity = this.scores.length * 2;
    const scores = new Float64Array(capacity);
    scores.set(this.scores);
    this.scores = scores;
    const strongFractions = new Float64Array(capacity);
    strongFractions.set(this.strongFractions);
    this.strongFractions = strongFractions;
    const mergedSizes = new Uint32Array(capacity);
    mergedSizes.set(this.mergedSizes);
    this.mergedSizes = mergedSizes;
    const minRanks = new Uint32Array(capacity);
    minRanks.set(this.minRanks);
    this.minRanks = minRanks;
    const leftIds = new Uint32Array(capacity);
    leftIds.set(this.leftIds);
    this.leftIds = leftIds;
    const rightIds = new Uint32Array(capacity);
    rightIds.set(this.rightIds);
    this.rightIds = rightIds;
  }

  private candidateAt(index: number): MergeCandidate {
    return {
      score: at(this.scores, index),
      strongFraction: at(this.strongFractions, index),
      mergedSize: at(this.mergedSizes, index),
      minRank: at(this.minRanks, index),
      leftId: at(this.leftIds, index),
      rightId: at(this.rightIds, index),
    };
  }

  private bubbleUp(index: number): void {
    let child = index;
    while (child > 0) {
      const parent = Math.floor((child - 1) / 2);
      if (this.compare(child, parent) >= 0) return;
      this.swap(child, parent);
      child = parent;
    }
  }

  private bubbleDown(index: number): void {
    let parent = index;
    while (true) {
      const left = parent * 2 + 1;
      const right = left + 1;
      let best = parent;
      if (left < this.length && this.compare(left, best) < 0) best = left;
      if (right < this.length && this.compare(right, best) < 0) best = right;
      if (best === parent) return;
      this.swap(parent, best);
      parent = best;
    }
  }

  private copy(from: number, to: number): void {
    this.scores[to] = at(this.scores, from);
    this.strongFractions[to] = at(this.strongFractions, from);
    this.mergedSizes[to] = at(this.mergedSizes, from);
    this.minRanks[to] = at(this.minRanks, from);
    this.leftIds[to] = at(this.leftIds, from);
    this.rightIds[to] = at(this.rightIds, from);
  }

  private swapField(field: Float64Array | Uint32Array, left: number, right: number): void {
    const leftValue = at(field, left);
    field[left] = at(field, right);
    field[right] = leftValue;
  }

  private swap(left: number, right: number): void {
    this.swapField(this.scores, left, right);
    this.swapField(this.strongFractions, left, right);
    this.swapField(this.mergedSizes, left, right);
    this.swapField(this.minRanks, left, right);
    this.swapField(this.leftIds, left, right);
    this.swapField(this.rightIds, left, right);
  }

  private compare(left: number, right: number): number {
    return (at(this.scores, right) - at(this.scores, left))
      || (at(this.mergedSizes, right) - at(this.mergedSizes, left))
      || (at(this.minRanks, left) - at(this.minRanks, right))
      || (at(this.leftIds, left) - at(this.leftIds, right))
      || (at(this.rightIds, left) - at(this.rightIds, right));
  }
}

const pairIds = (leftId: number, rightId: number): { leftId: number; rightId: number } =>
  leftId < rightId ? { leftId, rightId } : { leftId: rightId, rightId: leftId };

const isClusterable = (profile: SubjectClusteringProfile, observation: FaceClusterInput): boolean =>
  observation.quality >= profile.identityMinScore
  && (observation.boxPx === undefined || observation.boxPx >= profile.minBoxPx);

interface FacePairSum {
  sum: number;
  count: number;
  strongCount: number;
}

class FacePairSumStore {
  private keyLeft: Uint32Array;
  private keyRight: Uint32Array;
  private sums: Float64Array;
  private counts: Uint32Array;
  private strongCounts: Uint32Array;
  private entries = 0;

  constructor(expectedEntries: number) {
    const capacity = tableCapacityFor(expectedEntries);
    this.keyLeft = new Uint32Array(capacity);
    this.keyRight = new Uint32Array(capacity);
    this.sums = new Float64Array(capacity);
    this.counts = new Uint32Array(capacity);
    this.strongCounts = new Uint32Array(capacity);
  }

  add(leftId: number, rightId: number, sum: number, count: number, strongCount: number): void {
    const slot = this.slotFor(leftId, rightId);
    if (at(this.keyLeft, slot) !== 0) {
      this.sums[slot] = at(this.sums, slot) + sum;
      this.counts[slot] = at(this.counts, slot) + count;
      this.strongCounts[slot] = at(this.strongCounts, slot) + strongCount;
      return;
    }
    this.write(slot, leftId, rightId, sum, count, strongCount);
    if (this.entries * 10 > this.keyLeft.length * 7) this.grow();
  }

  set(leftId: number, rightId: number, sum: number, count: number, strongCount: number): void {
    const slot = this.slotFor(leftId, rightId);
    if (at(this.keyLeft, slot) === 0) {
      this.write(slot, leftId, rightId, sum, count, strongCount);
      if (this.entries * 10 > this.keyLeft.length * 7) this.grow();
      return;
    }
    this.sums[slot] = sum;
    this.counts[slot] = count;
    this.strongCounts[slot] = strongCount;
  }

  get(leftId: number, rightId: number): FacePairSum {
    const slot = this.slotFor(leftId, rightId);
    return at(this.keyLeft, slot) === 0
      ? { sum: 0, count: 0, strongCount: 0 }
      : { sum: at(this.sums, slot), count: at(this.counts, slot), strongCount: at(this.strongCounts, slot) };
  }

  private write(slot: number, leftId: number, rightId: number, sum: number, count: number, strongCount: number): void {
    const ids = pairIds(leftId, rightId);
    this.keyLeft[slot] = ids.leftId + 1;
    this.keyRight[slot] = ids.rightId + 1;
    this.sums[slot] = sum;
    this.counts[slot] = count;
    this.strongCounts[slot] = strongCount;
    this.entries += 1;
  }

  private slotFor(leftId: number, rightId: number): number {
    const ids = pairIds(leftId, rightId);
    let slot = hashPair(ids.leftId, ids.rightId) & (this.keyLeft.length - 1);
    while (true) {
      const left = at(this.keyLeft, slot);
      if (left === 0) return slot;
      if (left === ids.leftId + 1 && at(this.keyRight, slot) === ids.rightId + 1) return slot;
      slot = (slot + 1) & (this.keyLeft.length - 1);
    }
  }

  private grow(): void {
    const oldLeft = this.keyLeft;
    const oldRight = this.keyRight;
    const oldSums = this.sums;
    const oldCounts = this.counts;
    const oldStrongCounts = this.strongCounts;
    this.keyLeft = new Uint32Array(oldLeft.length * 2);
    this.keyRight = new Uint32Array(oldRight.length * 2);
    this.sums = new Float64Array(oldSums.length * 2);
    this.counts = new Uint32Array(oldCounts.length * 2);
    this.strongCounts = new Uint32Array(oldStrongCounts.length * 2);
    this.entries = 0;
    for (let index = 0; index < oldLeft.length; index += 1) {
      const left = at(oldLeft, index);
      if (left === 0) continue;
      this.set(left - 1, at(oldRight, index) - 1, at(oldSums, index), at(oldCounts, index), at(oldStrongCounts, index));
    }
  }
}

const tableCapacityFor = (expectedEntries: number): number => {
  let capacity = 16;
  const target = Math.max(16, Math.ceil(expectedEntries / 0.7));
  while (capacity < target) capacity *= 2;
  return capacity;
};

const hashPair = (leftId: number, rightId: number): number =>
  (Math.imul(leftId + 1, 0x9e3779b1) ^ Math.imul(rightId + 1, 0x85ebca77)) >>> 0;

export const buildFacePairSumStoreForTest = (expectedEntries: number): {
  add: (leftId: number, rightId: number, sum: number, count: number, strongCount: number) => void;
  get: (leftId: number, rightId: number) => FacePairSum;
} => new FacePairSumStore(expectedEntries);

export interface FaceSimilarityEdges {
  leftIds: Uint32Array;
  rightIds: Uint32Array;
  similarities: Float64Array;
  count: number;
}

class FaceSimilarityEdgeBuilder {
  private leftIds: Uint32Array;
  private rightIds: Uint32Array;
  private similarities: Float64Array;
  private length = 0;

  constructor(capacity: number) {
    const initialCapacity = Math.max(16, capacity);
    this.leftIds = new Uint32Array(initialCapacity);
    this.rightIds = new Uint32Array(initialCapacity);
    this.similarities = new Float64Array(initialCapacity);
  }

  append(leftId: number, rightId: number, similarity: number): void {
    if (this.length === this.leftIds.length) this.grow();
    this.leftIds[this.length] = leftId;
    this.rightIds[this.length] = rightId;
    this.similarities[this.length] = similarity;
    this.length += 1;
  }

  build(): FaceSimilarityEdges {
    return {
      leftIds: this.leftIds.slice(0, this.length),
      rightIds: this.rightIds.slice(0, this.length),
      similarities: this.similarities.slice(0, this.length),
      count: this.length,
    };
  }

  private grow(): void {
    const capacity = this.leftIds.length * 2;
    const leftIds = new Uint32Array(capacity);
    leftIds.set(this.leftIds);
    this.leftIds = leftIds;
    const rightIds = new Uint32Array(capacity);
    rightIds.set(this.rightIds);
    this.rightIds = rightIds;
    const similarities = new Float64Array(capacity);
    similarities.set(this.similarities);
    this.similarities = similarities;
  }
}

export interface PreparedFaceClustering {
  ordered: FaceClusterInput[];
  unassignedObsIds: string[];
  unassigned?: readonly FaceClusterInput[] | undefined;
  edges: FaceSimilarityEdges;
}

export const prepareFaceClustering = (
  observations: readonly FaceClusterInput[],
  options: Pick<FaceClusteringOptions, 'kind' | 'onSimilarityBlock'> = {},
): PreparedFaceClustering => finishClusteringSteps(prepareFaceClusteringSteps(observations, options));

function* prepareFaceClusteringSteps(
  observations: readonly FaceClusterInput[],
  options: Pick<FaceClusteringOptions, 'kind' | 'onSimilarityBlock'>,
): Generator<'similarity', PreparedFaceClustering, void> {
  const kind = options.kind ?? 'face';
  const profile = CLUSTERING_PROFILES[kind];
  const allOrdered = [...observations].sort((left, right) => left.obsId.localeCompare(right.obsId));
  const ordered = allOrdered.filter((observation) => isClusterable(profile, observation));
  const unassigned = allOrdered.filter((observation) => !isClusterable(profile, observation));
  const edges = yield* buildFaceSimilarityEdgeSteps(ordered, options.onSimilarityBlock, kind);
  return { ordered, unassigned, unassignedObsIds: unassigned.map((observation) => observation.obsId), edges };
}

export const buildFaceSimilarityEdges = (
  ordered: readonly FaceClusterInput[],
  onSimilarityBlock?: ((candidatePairs: number) => void) | undefined,
): FaceSimilarityEdges => finishClusteringSteps(buildFaceSimilarityEdgeSteps(ordered, onSimilarityBlock));

function* buildFaceSimilarityEdgeSteps(
  ordered: readonly FaceClusterInput[],
  onSimilarityBlock?: ((candidatePairs: number) => void) | undefined,
  kind: SubjectKind = 'face',
): Generator<'similarity', FaceSimilarityEdges, void> {
  const { reviewBandMin } = CLUSTERING_PROFILES[kind];
  let comparisons = 0;
  const builder = new FaceSimilarityEdgeBuilder(ordered.length);
  for (let leftBlockStart = 0; leftBlockStart < ordered.length; leftBlockStart += FACE_CLUSTERING.edgeBlockSize) {
    const leftBlockEnd = Math.min(leftBlockStart + FACE_CLUSTERING.edgeBlockSize, ordered.length);
    for (let rightBlockStart = leftBlockStart; rightBlockStart < ordered.length; rightBlockStart += FACE_CLUSTERING.edgeBlockSize) {
      const rightBlockEnd = Math.min(rightBlockStart + FACE_CLUSTERING.edgeBlockSize, ordered.length);
      onSimilarityBlock?.((leftBlockEnd - leftBlockStart) * (rightBlockEnd - rightBlockStart));
      for (let leftIndex = leftBlockStart; leftIndex < leftBlockEnd; leftIndex += 1) {
        const left = ordered[leftIndex];
        if (left === undefined) continue;
        const firstRight = rightBlockStart === leftBlockStart ? leftIndex + 1 : rightBlockStart;
        for (let rightIndex = firstRight; rightIndex < rightBlockEnd; rightIndex += 1) {
          const right = ordered[rightIndex];
          if (right === undefined) continue;
          comparisons += 1;
          if (comparisons % 512 === 0) yield 'similarity';
          const similarity = cosineSimilarity(left.embedding, right.embedding);
          if (similarity < reviewBandMin) continue;
          builder.append(leftIndex, rightIndex, similarity);
        }
      }
    }
  }
  return builder.build();
}

const pushMergeCandidate = (
  heap: MergeHeap,
  clusters: ReadonlyMap<number, AgglomerativeCluster>,
  pairSums: FacePairSumStore,
  leftId: number,
  rightId: number,
): void => {
  const left = clusters.get(leftId);
  const right = clusters.get(rightId);
  if (left === undefined || right === undefined) return;
  const pairSum = pairSums.get(leftId, rightId);
  if (pairSum.count === 0) return;
  const denominator = left.members.length * right.members.length;
  const score = pairSum.sum / denominator;
  const ids = pairIds(leftId, rightId);
  heap.push({
    ...ids,
    score,
    strongFraction: pairSum.strongCount / denominator,
    mergedSize: left.members.length + right.members.length,
    minRank: Math.min(at(left.members, 0), at(right.members, 0)),
  });
};

const centroidFromMemberTotals = (totals: readonly number[], size: number): number[] =>
  normalizeEmbedding(totals.map((value) => value / size));

export const clusterFaceObservations = (
  observations: readonly FaceClusterInput[],
  options: FaceClusteringOptions = {},
): FaceClusteringOutcome => {
  const prepared = prepareFaceClustering(observations, options);
  return clusterPreparedFaceObservations(prepared, options);
};

export const clusterPreparedFaceObservations = (
  prepared: PreparedFaceClustering,
  options: Omit<FaceClusteringOptions, 'onSimilarityBlock'> = {},
): FaceClusteringOutcome => finishClusteringSteps(clusterPreparedFaceObservationSteps(prepared, options));

export function* clusterFaceObservationSteps(
  observations: readonly FaceClusterInput[],
  options: FaceClusteringOptions = {},
): Generator<'similarity' | 'clustering', FaceClusteringOutcome, void> {
  const prepared = yield* prepareFaceClusteringSteps(observations, options);
  return yield* clusterPreparedFaceObservationSteps(prepared, options);
}

const finishClusteringSteps = <T>(steps: Generator<string, T, void>): T => {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
};

function* clusterPreparedFaceObservationSteps(
  prepared: PreparedFaceClustering,
  options: Omit<FaceClusteringOptions, 'onSimilarityBlock'> = {},
): Generator<'clustering', FaceClusteringOutcome, void> {
  let steps = 0;
  const profile = CLUSTERING_PROFILES[options.kind ?? 'face'];
  const clusterCutSimilarity = options.clusterCutSimilarity ?? profile.clusterCutSimilarity;
  const minStrongFraction = options.minStrongFraction ?? profile.minStrongFraction;
  const ordered = prepared.ordered;
  const unassignedObsIds = [...prepared.unassignedObsIds];

  const indices = new Map(ordered.map((o, i) => [o.obsId, i]));
  const existing = new Set([...indices.keys(), ...unassignedObsIds]);
  const allIndices = new Map([...existing].map((id, i) => [id, i]));
  const parents = Uint32Array.from(existing, (_, i) => i);
  const root = (index: number): number => {
    let current = index;
    while (at(parents, current) !== current) {
      parents[current] = at(parents, at(parents, current));
      current = at(parents, current);
    }
    return current;
  };
  const rootTraits = new Map<number, SubjectTraits>();
  if (profile.separatesByPhotoAndSpecies) {
    for (const observation of [...ordered, ...prepared.unassigned ?? []]) {
      const index = allIndices.get(observation.obsId);
      if (index !== undefined) rootTraits.set(index, traitsOf(profile, observation));
    }
  }
  const constraintsApplied = { mustLink: 0, cannotLink: 0 };
  let constraintsStale = 0;
  let constraintConflicts = 0;
  for (const [a, b] of options.constraints?.mustLink ?? []) {
    if (!existing.has(a) || !existing.has(b)) { constraintsStale += 1; continue; }
    const left = allIndices.get(a);
    const right = allIndices.get(b);
    if (left === undefined || right === undefined) continue;
    const leftRoot = root(left);
    const rightRoot = root(right);
    if (leftRoot !== rightRoot) {
      const leftTraits = rootTraits.get(leftRoot) ?? NO_TRAITS;
      const rightTraits = rootTraits.get(rightRoot) ?? NO_TRAITS;
      if (areDistinctAnimals(leftTraits, rightTraits)) { constraintConflicts += 1; continue; }
      const kept = Math.min(leftRoot, rightRoot);
      parents[Math.max(leftRoot, rightRoot)] = kept;
      if (profile.separatesByPhotoAndSpecies) {
        const joined: SubjectTraits = { photos: new Set(leftTraits.photos), species: new Set(leftTraits.species) };
        absorbTraits(joined, rightTraits);
        rootTraits.set(kept, joined);
      }
    }
    constraintsApplied.mustLink += 1;
  }
  const forbidden = new Map<number, Set<number>>();
  for (const [a, b] of options.constraints?.cannotLink ?? []) {
    if (!existing.has(a) || !existing.has(b)) { constraintsStale += 1; continue; }
    constraintsApplied.cannotLink += 1;
    const left = indices.get(a);
    const right = indices.get(b);
    if (left === undefined || right === undefined) continue;
    if (root(left) === root(right)) { constraintConflicts += 1; continue; }
    const leftSet = forbidden.get(left) ?? new Set<number>();
    leftSet.add(right);
    forbidden.set(left, leftSet);
    const rightSet = forbidden.get(right) ?? new Set<number>();
    rightSet.add(left);
    forbidden.set(right, rightSet);
  }
  const clusters = new Map<number, AgglomerativeCluster>();
  for (let index = 0; index < ordered.length; index += 1) {
    const observation = ordered[index];
    if (observation === undefined) continue;
    const id = root(index);
    const cluster = clusters.get(id);
    if (cluster === undefined) {
      clusters.set(id, { id, members: [index], minObsId: observation.obsId, totals: [...observation.embedding], constrained: new Set(forbidden.has(index) ? [index] : []), traits: rootTraits.get(id) ?? NO_TRAITS });
    } else {
      cluster.members.push(index);
      cluster.totals = cluster.totals.map((value, i) => value + at(observation.embedding, i));
      if (forbidden.has(index)) cluster.constrained.add(index);
    }
  }

  const maxClusterCount = Math.max(1, ordered.length * 2);
  const alive = new Uint8Array(maxClusterCount);
  const neighbours: number[][] = Array.from({ length: maxClusterCount }, () => []);
  for (const id of clusters.keys()) alive[id] = 1;
  const pairSums = new FacePairSumStore(prepared.edges.count + ordered.length);
  const heap = new MergeHeap(prepared.edges.count + ordered.length);
  for (let edgeIndex = 0; edgeIndex < prepared.edges.count; edgeIndex += 1) {
    if (edgeIndex % 512 === 0) yield 'clustering';
    const leftId = root(at(prepared.edges.leftIds, edgeIndex));
    const rightId = root(at(prepared.edges.rightIds, edgeIndex));
    if (leftId === rightId) continue;
    const similarity = at(prepared.edges.similarities, edgeIndex);
    const previous = pairSums.get(leftId, rightId);
    pairSums.set(leftId, rightId, previous.sum + similarity, previous.count + 1, previous.strongCount + (similarity >= clusterCutSimilarity ? 1 : 0));
    if (previous.count === 0) {
      neighbours[leftId]?.push(rightId);
      neighbours[rightId]?.push(leftId);
    }
  }
  for (const leftId of clusters.keys()) for (const rightId of neighbours[leftId] ?? []) {
    if (leftId < rightId) pushMergeCandidate(heap, clusters, pairSums, leftId, rightId);
  }

  let nextClusterId = ordered.length;
  let markerToken = 1;
  const markers = new Uint32Array(maxClusterCount);
  while (true) {
    steps += 1;
    if (steps % 512 === 0) yield 'clustering';
    const candidate = heap.pop();
    if (candidate === undefined || candidate.score < clusterCutSimilarity) break;
    if (at(alive, candidate.leftId) === 0 || at(alive, candidate.rightId) === 0) continue;
    const left = clusters.get(candidate.leftId);
    const right = clusters.get(candidate.rightId);
    if (left === undefined || right === undefined) continue;
    if (areDistinctAnimals(left.traits, right.traits)) continue;
    const constrained = left.constrained.size <= right.constrained.size ? left : right;
    const other = constrained === left ? right : left;
    let blocked = false;
    for (const index of constrained.constrained) {
      for (const endpoint of forbidden.get(index) ?? []) if (other.constrained.has(endpoint)) { blocked = true; break; }
      if (blocked) break;
    }
    if (blocked) continue;
    const currentPairSum = pairSums.get(left.id, right.id);
    const currentDenominator = left.members.length * right.members.length;
    const currentScore = currentPairSum.sum / currentDenominator;
    const currentStrongFraction = currentPairSum.strongCount / currentDenominator;
    if (Math.abs(currentScore - candidate.score) > Number.EPSILON) continue;
    if (Math.abs(currentStrongFraction - candidate.strongFraction) > Number.EPSILON) continue;
    if (left.members.length >= 3 && right.members.length >= 3 && currentStrongFraction < minStrongFraction) continue;

    const members = [...left.members, ...right.members].sort((leftMember, rightMember) =>
      (ordered[leftMember]?.obsId ?? '').localeCompare(ordered[rightMember]?.obsId ?? ''));
    const merged: AgglomerativeCluster = {
      constrained: new Set([...left.constrained, ...right.constrained]),
      id: nextClusterId,
      members,
      minObsId: left.minObsId.localeCompare(right.minObsId) <= 0 ? left.minObsId : right.minObsId,
      totals: left.totals.map((value, index) => value + at(right.totals, index)),
      traits: left.traits,
    };
    if (profile.separatesByPhotoAndSpecies) absorbTraits(merged.traits, right.traits);
    nextClusterId += 1;

    const neighbourIds: number[] = [];
    markerToken += 1;
    for (const id of [...(neighbours[left.id] ?? []), ...(neighbours[right.id] ?? [])]) {
      steps += 1;
      if (steps % 512 === 0) yield 'clustering';
      if (id === left.id || id === right.id || at(alive, id) === 0 || at(markers, id) === markerToken) continue;
      markers[id] = markerToken;
      neighbourIds.push(id);
    }
    clusters.delete(left.id);
    clusters.delete(right.id);
    alive[left.id] = 0;
    alive[right.id] = 0;
    neighbours[left.id] = [];
    neighbours[right.id] = [];
    clusters.set(merged.id, merged);
    alive[merged.id] = 1;

    for (const neighbourId of neighbourIds) {
      steps += 1;
      if (steps % 512 === 0) yield 'clustering';
      const neighbourCluster = clusters.get(neighbourId);
      if (neighbourCluster === undefined) continue;
      const leftPair = pairSums.get(left.id, neighbourId);
      const rightPair = pairSums.get(right.id, neighbourId);
      const mergedSum = leftPair.sum + rightPair.sum;
      const mergedCount = leftPair.count + rightPair.count;
      const mergedStrongCount = leftPair.strongCount + rightPair.strongCount;
      if (mergedCount === 0) continue;
      pairSums.set(merged.id, neighbourId, mergedSum, mergedCount, mergedStrongCount);
      neighbours[neighbourId]?.push(merged.id);
      neighbours[merged.id]?.push(neighbourId);
      pushMergeCandidate(heap, clusters, pairSums, merged.id, neighbourId);
    }
  }

  const taken = new Set<string>();
  const finalClusters: FaceCluster[] = [];
  for (const cluster of [...clusters.values()].sort((left, right) => left.minObsId.localeCompare(right.minObsId))) {
    const memberObsIds = cluster.members
      .map((index) => ordered[index]?.obsId)
      .filter((obsId): obsId is string => obsId !== undefined)
      .sort();
    if (memberObsIds.length < profile.newClusterMinObservations) {
      unassignedObsIds.push(...memberObsIds);
      continue;
    }
    const personId = personIdFromSeed(profile.personIdPrefix, memberObsIds[0] ?? cluster.minObsId, taken);
    taken.add(personId);
    finalClusters.push({
      personId,
      centroid: centroidFromMemberTotals(cluster.totals, cluster.members.length),
      memberObsIds,
    });
  }

  return { clusters: finalClusters, unassignedObsIds: unassignedObsIds.sort(), constraintsApplied, constraintConflicts, constraintsStale };
}

export const shouldMergePeople = (
  left: { centroid: readonly number[]; exemplars: readonly (readonly number[])[] },
  right: { centroid: readonly number[]; exemplars: readonly (readonly number[])[] },
): boolean => {
  if (cosineSimilarity(left.centroid, right.centroid) < FACE_CLUSTERING.autoMergeSimilarity) return false;
  let supportingPairs = 0;
  for (const leftExemplar of left.exemplars) {
    for (const rightExemplar of right.exemplars) {
      if (cosineSimilarity(leftExemplar, rightExemplar) >= FACE_CLUSTERING.autoMergeSimilarity) supportingPairs += 1;
    }
  }
  return supportingPairs >= FACE_CLUSTERING.autoMergeMinPairs;
};

export const estimateSimilarityTransform = (
  source: readonly FacePoint[],
  target: readonly FacePoint[],
): SimilarityTransform => {
  if (source.length !== target.length || source.length === 0) return { a: 1, b: 0, tx: 0, ty: 0 };
  const sourceMean = meanPoint(source);
  const targetMean = meanPoint(target);
  let numeratorA = 0;
  let numeratorB = 0;
  let denominator = 0;
  for (let index = 0; index < source.length; index += 1) {
    const sourcePoint = source[index];
    const targetPoint = target[index];
    if (sourcePoint === undefined || targetPoint === undefined) continue;
    const sx = sourcePoint.x - sourceMean.x;
    const sy = sourcePoint.y - sourceMean.y;
    const tx = targetPoint.x - targetMean.x;
    const ty = targetPoint.y - targetMean.y;
    numeratorA += sx * tx + sy * ty;
    numeratorB += sx * ty - sy * tx;
    denominator += sx * sx + sy * sy;
  }
  if (denominator === 0) return { a: 1, b: 0, tx: targetMean.x - sourceMean.x, ty: targetMean.y - sourceMean.y };
  const a = numeratorA / denominator;
  const b = numeratorB / denominator;
  return {
    a,
    b,
    tx: targetMean.x - a * sourceMean.x + b * sourceMean.y,
    ty: targetMean.y - b * sourceMean.x - a * sourceMean.y,
  };
};

export const applySimilarityTransform = (transform: SimilarityTransform, point: FacePoint): FacePoint => ({
  x: transform.a * point.x - transform.b * point.y + transform.tx,
  y: transform.b * point.x + transform.a * point.y + transform.ty,
});

const meanPoint = (points: readonly FacePoint[]): FacePoint => {
  const sum = points.reduce((accumulator, point) => ({
    x: accumulator.x + point.x,
    y: accumulator.y + point.y,
  }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
};
