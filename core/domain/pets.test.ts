import { describe, expect, it } from 'vitest';

import {
  APP_GLOBAL_CONFIG_KEYS,
  CONFIG_KEYS,
  configValueSchema,
} from './config.js';
import {
  EMBEDDING_DIM_BY_KIND,
  FACE_CLUSTERING,
  FACE_EMBEDDING_DIM,
  PET_CLUSTERING,
  PET_EMBEDDING_DIM,
  PET_ENGINE_VERSION,
  PET_QUALITY,
  PET_SPECIES,
  SUBJECT_KINDS,
  classifyFace,
  clusterFaceObservations,
  faceObservationSchema,
  findNewClusterSeed,
  personSchema,
  petObsId,
  parsePetObsId,
  planIdentityAssignments,
  type FaceClusterInput,
  type IdentityCandidate,
  type PetSpecies,
} from './faces.js';
import {
  FACE_ARTIFACTS,
  FACE_ARTIFACT_IDS,
  FILE_ARTIFACTS,
  FILE_ARTIFACT_IDS,
  PET_ARTIFACTS,
  PET_ARTIFACT_IDS,
  fileArtifactChecksumReason,
  fileArtifactRemedy,
} from './models.js';

const vector = (dimension: number, head: readonly number[]): number[] =>
  Array.from({ length: dimension }, (_, index) => head[index] ?? 0);

const petVector = (...head: number[]): number[] => vector(PET_EMBEDDING_DIM, head);

const petAtCosine = (cosine: number): number[] => petVector(cosine, Math.sqrt(1 - cosine * cosine));

interface PetInput {
  obsId: string;
  embedding: number[];
  fingerprint?: string;
  media?: 'video' | 'photo';
  species?: PetSpecies;
  quality?: number;
}

const pet = (input: PetInput): FaceClusterInput & IdentityCandidate => ({
  obsId: input.obsId,
  embedding: input.embedding,
  quality: input.quality ?? 0.8,
  fingerprint: input.fingerprint ?? input.obsId,
  media: input.media ?? 'photo',
  species: input.species ?? 'dog',
});

const observation = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  obsId: 'file-1:pet:1:1',
  fingerprint: 'file-1',
  kind: 'pet',
  species: 'dog',
  frameTsS: null,
  bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
  embedding: petVector(1),
  quality: 0.8,
  personId: null,
  cropPath: null,
  media: 'photo',
  ...overrides,
});

const person = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  personId: 'pet-1',
  displayName: null,
  kind: 'pet',
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: petVector(1),
  exemplarCount: 1,
  ...overrides,
});

describe('subject kinds', () => {
  it('fixes the calibrated pet constants', () => {
    expect(SUBJECT_KINDS).toEqual(['face', 'pet']);
    expect(PET_SPECIES).toEqual(['dog', 'cat']);
    expect(EMBEDDING_DIM_BY_KIND).toEqual({ face: 128, pet: 384 });
    expect(PET_ENGINE_VERSION).toBe(1);
    expect(PET_QUALITY).toEqual({ minScore: 0.55, minBoxPx: 48 });
    expect(PET_CLUSTERING).toEqual({
      reviewBandMin: 0.2,
      clusterCutSimilarity: 0.35,
      minStrongFraction: 0.3,
      autoAssignSimilarity: 0.6,
      autoAssignMargin: 0.08,
      newClusterSimilarity: 0.35,
      newClusterMinObservations: 2,
    });
  });

  it('accepts each kind only with its own embedding length', () => {
    const faceVector = vector(FACE_EMBEDDING_DIM, [1]);
    expect(faceObservationSchema.safeParse(observation({})).success).toBe(true);
    expect(faceObservationSchema.safeParse(observation({ embedding: faceVector })).success).toBe(false);
    expect(faceObservationSchema.safeParse(observation({ kind: 'face', species: null, embedding: faceVector })).success).toBe(true);
    expect(faceObservationSchema.safeParse(observation({ kind: 'face', species: null })).success).toBe(false);
    expect(personSchema.safeParse(person({})).success).toBe(true);
    expect(personSchema.safeParse(person({ centroid: faceVector })).success).toBe(false);
    expect(personSchema.safeParse(person({ kind: 'face', centroid: faceVector })).success).toBe(true);
    expect(personSchema.safeParse(person({ kind: 'face' })).success).toBe(false);
  });

  it('keeps the species on pets only', () => {
    const face = { kind: 'face', embedding: vector(FACE_EMBEDDING_DIM, [1]) };
    expect(faceObservationSchema.safeParse(observation({ ...face, species: 'dog' })).success).toBe(false);
    expect(faceObservationSchema.safeParse(observation({ ...face, species: undefined })).success).toBe(true);
    expect(faceObservationSchema.safeParse(observation({ species: null })).success).toBe(false);
    expect(faceObservationSchema.safeParse(observation({ species: 'horse' })).success).toBe(false);
  });

  it('round-trips a pet observation id and rejects a face one', () => {
    const obsId = petObsId({ fingerprint: 'ph_abc', frameIndex: 1, detectionIndex: 2 });
    expect(obsId).toBe('ph_abc:pet:1:2');
    expect(parsePetObsId(obsId)).toEqual({ fingerprint: 'ph_abc', frameIndex: 1, detectionIndex: 2 });
    expect(parsePetObsId('ph_abc:face:1:2')).toBeNull();
  });
});

describe('pet rebuild clustering', () => {
  it('groups at the pet cut where the face cut would split', () => {
    const inputs = [
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1) }),
      pet({ obsId: 'b:pet:1:1', embedding: petAtCosine(0.45) }),
    ];
    const pets = clusterFaceObservations(inputs, { kind: 'pet' });
    expect(pets.clusters.map((cluster) => cluster.memberObsIds)).toEqual([['a:pet:1:1', 'b:pet:1:1']]);
    expect(pets.clusters[0]?.personId).toBe('pet-a-pet-1-1');
    expect(pets.clusters[0]?.centroid).toHaveLength(PET_EMBEDDING_DIM);
    expect(clusterFaceObservations(inputs).clusters).toEqual([]);
  });

  it('accepts a detection between the pet and the face score floor', () => {
    const inputs = [
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1), quality: 0.6 }),
      pet({ obsId: 'b:pet:1:1', embedding: petVector(1), quality: 0.56 }),
      pet({ obsId: 'c:pet:1:1', embedding: petVector(1), quality: 0.5 }),
    ];
    const outcome = clusterFaceObservations(inputs, { kind: 'pet' });
    expect(outcome.clusters.map((cluster) => cluster.memberObsIds)).toEqual([['a:pet:1:1', 'b:pet:1:1']]);
    expect(outcome.unassignedObsIds).toEqual(['c:pet:1:1']);
  });

  it('never joins two detections of one photo, even through a third observation', () => {
    const outcome = clusterFaceObservations([
      pet({ obsId: 'p1:pet:1:1', fingerprint: 'p1', embedding: petVector(1) }),
      pet({ obsId: 'p1:pet:1:2', fingerprint: 'p1', embedding: petVector(1) }),
      pet({ obsId: 'p2:pet:1:1', fingerprint: 'p2', embedding: petVector(1) }),
      pet({ obsId: 'p3:pet:1:1', fingerprint: 'p3', embedding: petVector(1) }),
    ], { kind: 'pet' });
    for (const cluster of outcome.clusters) {
      expect(cluster.memberObsIds.filter((obsId) => obsId.startsWith('p1:'))).not.toHaveLength(2);
    }
    expect(outcome.clusters.length).toBeGreaterThan(0);
    expect(outcome.constraintsApplied).toEqual({ mustLink: 0, cannotLink: 0 });
    expect(outcome.constraintConflicts).toBe(0);
  });

  it('joins detections of one video, where frames repeat the same animal', () => {
    const outcome = clusterFaceObservations([
      pet({ obsId: 'v:pet:1:1', fingerprint: 'v', media: 'video', embedding: petVector(1) }),
      pet({ obsId: 'v:pet:2:1', fingerprint: 'v', media: 'video', embedding: petVector(1) }),
    ], { kind: 'pet' });
    expect(outcome.clusters).toHaveLength(1);
  });

  it('never joins a dog with a cat', () => {
    const outcome = clusterFaceObservations([
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'b:pet:1:1', embedding: petVector(1), species: 'cat' }),
      pet({ obsId: 'c:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'd:pet:1:1', embedding: petVector(1), species: 'cat' }),
    ], { kind: 'pet' });
    expect(outcome.clusters.map((cluster) => cluster.memberObsIds)).toEqual([
      ['a:pet:1:1', 'c:pet:1:1'],
      ['b:pet:1:1', 'd:pet:1:1'],
    ]);
  });

  it('lets the automatic rule win over a contradicting same decision and reports the conflict', () => {
    const outcome = clusterFaceObservations([
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'b:pet:1:1', embedding: petVector(1), species: 'cat' }),
    ], { kind: 'pet', constraints: { mustLink: [['a:pet:1:1', 'b:pet:1:1']], cannotLink: [] } });
    expect(outcome.clusters).toEqual([]);
    expect(outcome.constraintConflicts).toBe(1);
    expect(outcome.constraintsApplied.mustLink).toBe(0);
  });

  it('honours the rule through an observation too weak to be clustered itself', () => {
    const outcome = clusterFaceObservations([
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'b:pet:1:1', embedding: petVector(1), species: 'dog', quality: 0.1 }),
      pet({ obsId: 'c:pet:1:1', embedding: petVector(1), species: 'cat' }),
    ], {
      kind: 'pet',
      constraints: { mustLink: [['a:pet:1:1', 'b:pet:1:1'], ['b:pet:1:1', 'c:pet:1:1']], cannotLink: [] },
    });
    expect(outcome.clusters).toEqual([]);
    expect(outcome.constraintConflicts).toBe(1);
  });

  it('leaves faces on one photo free to group', () => {
    const face = (obsId: string): FaceClusterInput => ({
      obsId, embedding: vector(FACE_EMBEDDING_DIM, [1]), quality: 0.9, fingerprint: 'p1', media: 'photo', species: null,
    });
    const outcome = clusterFaceObservations([face('p1:face:1:1'), face('p1:face:1:2')]);
    expect(outcome.clusters).toHaveLength(1);
    expect(outcome.clusters[0]?.personId).toBe('person-p1-face-1-1');
  });
});

describe('pet incremental assignment', () => {
  const rex = {
    personId: 'pet-rex',
    centroid: petVector(1),
    exemplarCount: 3,
    memberObsIds: ['known:pet:1:1'],
    photoFingerprints: ['known'],
    species: 'dog' as const,
  };

  it('assigns from 0.60 and leaves the band below it unassigned', () => {
    const steps = (cosine: number) => planIdentityAssignments([pet({ obsId: 'x:pet:1:1', embedding: petAtCosine(cosine) })], [rex], [], 'pet');
    expect(steps(0.61)).toEqual([{ kind: 'assign', obsId: 'x:pet:1:1', target: { kind: 'existing', personId: 'pet-rex' } }]);
    expect(steps(0.59)).toEqual([]);
  });

  it('refuses a runner-up closer than the pet margin', () => {
    const rival = { ...rex, personId: 'pet-azor', centroid: petAtCosine(0.9), memberObsIds: [], photoFingerprints: [] };
    expect(planIdentityAssignments([pet({ obsId: 'x:pet:1:1', embedding: petVector(1) })], [rex, rival], [], 'pet')).toHaveLength(1);
    const close = { ...rival, centroid: petAtCosine(0.95) };
    expect(planIdentityAssignments([pet({ obsId: 'x:pet:1:1', embedding: petVector(1) })], [rex, close], [], 'pet')).toEqual([]);
  });

  it('keeps a second animal of a known photo and the other species out of the identity', () => {
    const samePhoto = pet({ obsId: 'known:pet:1:2', fingerprint: 'known', embedding: petVector(1) });
    const cat = pet({ obsId: 'c:pet:1:1', embedding: petVector(1), species: 'cat' });
    expect(planIdentityAssignments([samePhoto], [rex], [], 'pet')).toEqual([]);
    expect(planIdentityAssignments([cat], [rex], [], 'pet')).toEqual([]);
  });

  it('assigns only one of two detections of a new photo to one identity', () => {
    const steps = planIdentityAssignments([
      pet({ obsId: 'n:pet:1:1', fingerprint: 'n', embedding: petVector(1) }),
      pet({ obsId: 'n:pet:1:2', fingerprint: 'n', embedding: petVector(1) }),
    ], [rex], [], 'pet');
    expect(steps).toEqual([{ kind: 'assign', obsId: 'n:pet:1:1', target: { kind: 'existing', personId: 'pet-rex' } }]);
  });

  it('founds separate identities for a dog and a cat with identical vectors', () => {
    const steps = planIdentityAssignments([
      pet({ obsId: 'a:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'b:pet:1:1', embedding: petVector(1), species: 'cat' }),
      pet({ obsId: 'c:pet:1:1', embedding: petVector(1), species: 'dog' }),
      pet({ obsId: 'd:pet:1:1', embedding: petVector(1), species: 'cat' }),
    ], [], [], 'pet');
    expect(steps.map((step) => step.kind === 'create' ? step.memberObsIds : step)).toEqual([
      ['a:pet:1:1', 'c:pet:1:1'],
      ['b:pet:1:1', 'd:pet:1:1'],
    ]);
    expect(steps.every((step) => step.kind === 'create' && step.centroid.length === PET_EMBEDDING_DIM)).toBe(true);
  });

  it('classifies and seeds with the pet thresholds only when asked to', () => {
    const people = [{ personId: 'pet-rex', centroid: petVector(1) }];
    expect(classifyFace(petAtCosine(0.55), people, 'pet').decision).toBe('review');
    expect(classifyFace(petAtCosine(0.55), people).decision).toBe('assign');
    expect(classifyFace(petAtCosine(0.25), people, 'pet').decision).toBe('review');
    expect(findNewClusterSeed([petVector(1), petAtCosine(0.4)], () => true, 'pet')).toEqual([0, 1]);
    expect(findNewClusterSeed([petVector(1), petAtCosine(0.4)])).toEqual([]);
    expect(FACE_CLUSTERING.autoAssignSimilarity).toBe(0.5);
  });
});

describe('pet model artifacts and opt-in', () => {
  it('pins both Apache-2.0 models', () => {
    expect(PET_ARTIFACT_IDS.map((id) => FILE_ARTIFACTS[id])).toEqual([
      {
        id: 'pet-detector/dfine-s-coco',
        filename: 'dfine_s_coco.onnx',
        bytes: 41_535_197,
        sha256: 'cd8a49a945feda6d28c6304ae8ae85c2759ba1d78a5a83a22c5ce8db82ef7238',
        url: 'https://huggingface.co/onnx-community/dfine_s_coco-ONNX/resolve/a3cf03147a9b86c78475139115c8ac142577352d/onnx/model.onnx',
        license: 'Apache-2.0',
      },
      {
        id: 'pet-embedder/dinov2-small',
        filename: 'dinov2_small.onnx',
        bytes: 88_532_934,
        sha256: 'f22797eabf810a75e41de68d378541ebea372122b25c4ce3ef25ff618250c20a',
        url: 'https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model.onnx',
        license: 'Apache-2.0',
      },
    ]);
  });

  it('keeps the face pack free of pet models', () => {
    expect([...FACE_ARTIFACT_IDS, ...PET_ARTIFACT_IDS].sort()).toEqual([...FILE_ARTIFACT_IDS].sort());
    expect(FACE_ARTIFACT_IDS.filter((id) => id.startsWith('pet-'))).toEqual([]);
  });

  it('names the pack an artifact belongs to in its remedy and checksum texts', () => {
    expect(PET_ARTIFACTS.map((artifact) => artifact.id)).toEqual([...PET_ARTIFACT_IDS]);
    for (const artifact of PET_ARTIFACTS) {
      expect(fileArtifactRemedy(artifact)).toBe('Run: ai-video-cataloger models pets install --force');
      expect(fileArtifactChecksumReason(artifact)).toBe('SHA-256 checksum does not match the pet model manifest.');
    }
    for (const artifact of FACE_ARTIFACTS) {
      expect(fileArtifactRemedy(artifact)).toBe('Run: ai-video-cataloger models faces install --force');
      expect(fileArtifactChecksumReason(artifact)).toBe('SHA-256 checksum does not match the face model manifest.');
    }
  });

  it('is off by default and app-global', () => {
    expect(configValueSchema.parse({}).pets_enabled).toBe(false);
    expect(CONFIG_KEYS).toContain('pets_enabled');
    expect(APP_GLOBAL_CONFIG_KEYS).toContain('pets_enabled');
  });
});
