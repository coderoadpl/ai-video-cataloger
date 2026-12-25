import { describe, expect, it } from 'vitest';

import { scaledTimeout } from '../../test/helpers/gate-timeout.js';
import {
  FACE_CLUSTERING,
  FACE_EMBEDDING_DIM,
  FACE_IDENTITY_MIN_SCORE,
  classifyFace,
  cosineSimilarity,
  findNewClusterSeed,
  normalizeEmbedding,
  planIdentityAssignmentSteps,
  planIdentityAssignments,
  updateCentroid,
  type IdentityCandidate,
  type IdentityPerson,
  type IdentityStep,
  type IdentityTarget,
} from './faces.js';

const referenceFindNewClusterSeed = (
  embeddings: readonly (readonly number[])[],
  compatible: (left: number, right: number) => boolean,
): number[] => {
  const ranked = embeddings
    .map((candidate, index) => ({
      index,
      supporters: embeddings
        .flatMap((other, otherIndex) =>
          otherIndex === index || !compatible(index, otherIndex) ? [] : [{ otherIndex, similarity: cosineSimilarity(candidate, other) }])
        .filter((supporter) => supporter.similarity >= FACE_CLUSTERING.newClusterSimilarity)
        .sort((left, right) => right.similarity - left.similarity || left.otherIndex - right.otherIndex),
    }))
    .sort((left, right) => right.supporters.length - left.supporters.length || left.index - right.index);
  for (const candidate of ranked) {
    if (candidate.supporters.length + 1 < FACE_CLUSTERING.newClusterMinObservations) break;
    const group = [candidate.index];
    for (const supporter of candidate.supporters) {
      const coherent = group.every((member) =>
        compatible(member, supporter.otherIndex) && cosineSimilarity(embeddings[member] ?? [], embeddings[supporter.otherIndex] ?? [])
          >= FACE_CLUSTERING.newClusterSimilarity);
      if (coherent) group.push(supporter.otherIndex);
    }
    if (group.length >= FACE_CLUSTERING.newClusterMinObservations) return [...group].sort((l, r) => l - r);
  }
  return [];
};

const referenceMean = (embeddings: readonly (readonly number[])[]): number[] => {
  const totals = Array.from({ length: FACE_EMBEDDING_DIM }, () => 0);
  for (const embedding of embeddings) embedding.forEach((value, index) => { totals[index] = (totals[index] ?? 0) + value; });
  return normalizeEmbedding(totals.map((value) => value / embeddings.length));
};

interface ReferenceGroup {
  key: string;
  target: IdentityTarget;
  centroid: number[];
  exemplarCount: number;
  members: Set<string>;
}

const referencePlan = (
  pool: readonly IdentityCandidate[],
  people: readonly IdentityPerson[],
  cannotLink: readonly (readonly [string, string])[],
): IdentityStep[] => {
  const blocked = new Map<string, Set<string>>();
  for (const [left, right] of cannotLink) {
    blocked.set(left, (blocked.get(left) ?? new Set<string>()).add(right));
    blocked.set(right, (blocked.get(right) ?? new Set<string>()).add(left));
  }
  const groups: ReferenceGroup[] = [...people]
    .sort((left, right) => left.personId.localeCompare(right.personId))
    .map((person) => ({
      key: `existing:${person.personId}`,
      target: { kind: 'existing', personId: person.personId },
      centroid: [...person.centroid],
      exemplarCount: person.exemplarCount,
      members: new Set(person.memberObsIds),
    }));
  const pending = [...pool]
    .filter((candidate) => candidate.quality >= FACE_IDENTITY_MIN_SCORE)
    .sort((left, right) => right.quality - left.quality || left.obsId.localeCompare(right.obsId));
  const assigned = new Set<string>();
  const steps: IdentityStep[] = [];
  const blocks = (obsIds: Iterable<string>, obsId: string): boolean => {
    const partners = blocked.get(obsId);
    if (partners === undefined) return false;
    for (const member of obsIds) if (partners.has(member)) return true;
    return false;
  };
  const assignPass = (): boolean => {
    let progressed = false;
    for (const candidate of pending) {
      if (assigned.has(candidate.obsId)) continue;
      const eligible = groups.filter((group) => !blocks(group.members, candidate.obsId));
      const decision = classifyFace(candidate.embedding, eligible.map((group) => ({ personId: group.key, centroid: group.centroid })));
      if (decision.decision !== 'assign') continue;
      const group = eligible.find((entry) => entry.key === decision.personId);
      if (group === undefined) continue;
      group.centroid = updateCentroid(group.centroid, group.exemplarCount, candidate.embedding);
      group.exemplarCount += 1;
      group.members.add(candidate.obsId);
      assigned.add(candidate.obsId);
      steps.push({ kind: 'assign', obsId: candidate.obsId, target: group.target });
      progressed = true;
    }
    return progressed;
  };
  const seedPass = (): boolean => {
    const usable = pending.filter((candidate) => !assigned.has(candidate.obsId));
    if (usable.length < FACE_CLUSTERING.newClusterMinObservations) return false;
    const seed = referenceFindNewClusterSeed(usable.map((candidate) => candidate.embedding), (left, right) => {
      const a = usable[left];
      const b = usable[right];
      return a !== undefined && b !== undefined && !blocks([a.obsId], b.obsId);
    });
    if (seed.length === 0) return false;
    const members = seed.flatMap((index) => usable[index] ?? []);
    const index = groups.filter((group) => group.target.kind === 'created').length;
    const centroid = referenceMean(members.map((member) => member.embedding));
    groups.push({
      key: `created:${String(index)}`,
      target: { kind: 'created', index },
      centroid,
      exemplarCount: members.length,
      members: new Set(members.map((member) => member.obsId)),
    });
    for (const member of members) assigned.add(member.obsId);
    steps.push({ kind: 'create', index, memberObsIds: members.map((member) => member.obsId), centroid });
    return true;
  };
  for (;;) {
    if (assignPass()) continue;
    if (!seedPass()) break;
  }
  return steps;
};

const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};

const gaussian = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(Math.max(random(), Number.EPSILON))) * Math.cos(2 * Math.PI * random());

const randomUnit = (random: () => number): number[] =>
  normalizeEmbedding(Array.from({ length: FACE_EMBEDDING_DIM }, () => gaussian(random)));

interface SyntheticLibrary {
  identityCentres: number[][];
  pool: IdentityCandidate[];
  identityOf: Map<string, number>;
}

const syntheticLibrary = (
  seed: number,
  identities: number,
  facesPerIdentity: number,
  spread: number,
  strays = 0,
): SyntheticLibrary => {
  const random = seededRandom(seed);
  const identityCentres = Array.from({ length: identities }, () => randomUnit(random));
  const noiseScale = spread / Math.sqrt(FACE_EMBEDDING_DIM);
  const identityOf = new Map<string, number>();
  const pool: IdentityCandidate[] = [];
  identityCentres.forEach((centre, identity) => {
    for (let face = 0; face < facesPerIdentity; face += 1) {
      const obsId = `obs-${String(identity).padStart(4, '0')}-${String(face).padStart(3, '0')}`;
      identityOf.set(obsId, identity);
      pool.push({
        obsId,
        embedding: centre.map((value) => (value + gaussian(random) * noiseScale) * (0.5 + random())),
        quality: 0.7 + random() * 0.3,
      });
    }
  });
  for (let stray = 0; stray < strays; stray += 1) {
    pool.push({ obsId: `stray-${String(stray).padStart(4, '0')}`, embedding: randomUnit(random), quality: 0.75 + random() * 0.25 });
  }
  const shuffled = pool
    .map((candidate) => ({ candidate, order: random() }))
    .sort((left, right) => left.order - right.order)
    .map((entry) => entry.candidate);
  return { identityCentres, pool: shuffled, identityOf };
};

const createdGroups = (steps: readonly IdentityStep[]): string[][] => {
  const groups = new Map<number, string[]>();
  for (const step of steps) {
    if (step.kind === 'create') groups.set(step.index, [...step.memberObsIds]);
    else if (step.target.kind === 'created') groups.get(step.target.index)?.push(step.obsId);
  }
  return [...groups.values()];
};

describe('planIdentityAssignments matches the reference planner', () => {
  it.each([
    { name: 'tight identities', seed: 11, identities: 12, faces: 8, spread: 0.7, strays: 6 },
    { name: 'loose identities near the seed threshold', seed: 23, identities: 10, faces: 9, spread: 1.05, strays: 10 },
    { name: 'mixed spread with many strays', seed: 37, identities: 16, faces: 6, spread: 0.9, strays: 30 },
  ])('produces identical steps for $name', ({ seed, identities, faces, spread, strays }) => {
    const { pool } = syntheticLibrary(seed, identities, faces, spread, strays);
    expect(planIdentityAssignments(pool, [], [])).toEqual(referencePlan(pool, [], []));
  });

  it('produces identical steps with existing people, owner constraints and drifting centroids', () => {
    const random = seededRandom(51);
    const { pool, identityCentres } = syntheticLibrary(51, 14, 9, 0.95, 12);
    const people: IdentityPerson[] = identityCentres.slice(0, 5).map((centre, index) => ({
      personId: `person-${String(index)}`,
      centroid: centre.map((value) => value * 3 + gaussian(random) * 0.2),
      exemplarCount: 1 + index,
      memberObsIds: [`old-${String(index)}`],
    }));
    const cannotLink: [string, string][] = [];
    for (let index = 0; index + 1 < pool.length; index += 7) {
      const left = pool[index];
      const right = pool[index + 1];
      if (left !== undefined && right !== undefined) cannotLink.push([left.obsId, right.obsId]);
    }
    const first = pool[0];
    if (first !== undefined) cannotLink.push([first.obsId, 'old-2']);
    const expected = referencePlan(pool, people, cannotLink);
    expect(expected.some((step) => step.kind === 'assign' && step.target.kind === 'existing')).toBe(true);
    expect(planIdentityAssignments(pool, people, cannotLink)).toEqual(expected);
  });

  it('seeds the same group as the reference seed finder under constraints', () => {
    const { pool } = syntheticLibrary(67, 6, 7, 1, 8);
    const embeddings = pool.map((candidate) => [...candidate.embedding]);
    const compatible = (left: number, right: number): boolean => (left + right) % 5 !== 0;
    expect(findNewClusterSeed(embeddings, compatible)).toEqual(referenceFindNewClusterSeed(embeddings, compatible));
  });
});

describe('planIdentityAssignmentSteps at library scale', () => {
  it('founds every identity of several thousand faces in bounded work and yields throughout', () => {
    const identities = 400;
    const facesPerIdentity = 10;
    const { pool, identityOf } = syntheticLibrary(97, identities, facesPerIdentity, 0.8);
    const steps = planIdentityAssignmentSteps(pool, [], []);
    let yields = 0;
    let step = steps.next();
    while (step.done !== true) {
      yields += 1;
      step = steps.next();
    }
    const groups = createdGroups(step.value);
    expect(groups).toHaveLength(identities);
    for (const group of groups) {
      expect(new Set(group.map((obsId) => identityOf.get(obsId))).size).toBe(1);
    }
    const eligible = pool.filter((candidate) => candidate.quality >= FACE_IDENTITY_MIN_SCORE).length;
    expect(groups.flat()).toHaveLength(eligible);
    expect(yields).toBeGreaterThan(eligible);
  }, scaledTimeout(120_000));
});
