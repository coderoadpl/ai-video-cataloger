import {
  clusterFaceObservationSteps,
  ok,
  pairDecisionIsActive,
  selectDisplayedExemplars,
  type AppError,
  type FaceClusterInput,
  type FaceObservation,
  type Person,
  type Result,
  type SubjectKind,
} from '@core/domain/index.js';

import type { GlobalCatalogStore, JobExecutionContext, ProcessJobStep } from '../ports.js';
import { cancelled, drainCooperatively, report } from './subject-progress.js';

export interface SubjectReclusterOutput {
  constraintsApplied: { mustLink: number; cannotLink: number };
  constraintConflicts: number;
  constraintsStale: number;
  nameConflicts: number;
  dryRun: boolean;
  observations: number;
  personsBefore: number;
  personsAfter: number;
  observationsReassigned: number;
  observationsAssigned: number;
  observationsUnassigned: number;
  namesCarried: number;
  namesDropped: string[];
  personsWithoutExemplar: number;
  largestClusters: { personId: string; observations: number }[];
  elapsedMs: number;
}

const boxPxOf = ({ kind, bbox }: FaceObservation): number | undefined => {
  if (kind === 'face') return Math.min(bbox.width, bbox.height);
  if (bbox.sourceWidth === undefined || bbox.sourceHeight === undefined) return undefined;
  return Math.min(bbox.width * bbox.sourceWidth, bbox.height * bbox.sourceHeight);
};

export const runSubjectReclusterPass = async (
  deps: { globalCatalog: GlobalCatalogStore },
  subject: { kind: SubjectKind; clusteringStep: ProcessJobStep; doneStep: ProcessJobStep },
  input: { dryRun: boolean },
  progress?: JobExecutionContext,
): Promise<Result<SubjectReclusterOutput, AppError>> => {
  const { kind } = subject;
  const startedAt = Date.now();
  const observations = await deps.globalCatalog.listFaceObservations({ kind });
  if (!observations.ok) return observations;
  const peopleBefore = await deps.globalCatalog.listPeople(kind);
  if (!peopleBefore.ok) return peopleBefore;

  const started = await report(progress, {
    step: subject.clusteringStep,
    percentage: 0,
    total: Math.max(observations.value.length, 1),
    data: { dryRun: input.dryRun, observations: observations.value.length },
  });
  if (!started.ok) return started;

  const preCancellation = cancelled(progress);
  if (!preCancellation.ok) return preCancellation;

  const clusterInputs: FaceClusterInput[] = observations.value.map((observation) => ({
    obsId: observation.obsId,
    embedding: observation.embedding,
    quality: observation.quality,
    boxPx: boxPxOf(observation),
    fingerprint: observation.fingerprint,
    media: observation.media,
    species: observation.species,
  }));
  const decisions = await deps.globalCatalog.listPeoplePairDecisions(kind);
  if (!decisions.ok) return decisions;
  const active = decisions.value.filter((d) => pairDecisionIsActive(d, new Date().toISOString()));
  const mustLink: [string, string][] = active.filter((d) => d.decision === 'same').map((d) => [d.obsAId, d.obsBId]);
  const cannotLink: [string, string][] = active.filter((d) => d.decision === 'different').map((d) => [d.obsAId, d.obsBId]);
  const clustered = await drainCooperatively(
    clusterFaceObservationSteps(clusterInputs, { kind, constraints: { mustLink, cannotLink } }),
    progress,
    (phase) => report(progress, { step: subject.clusteringStep, data: { phase } }),
  );
  if (!clustered.ok) return clustered;
  const outcome = clustered.value;

  const postCancellation = cancelled(progress);
  if (!postCancellation.ok) return postCancellation;

  const namedPeople = new Map(peopleBefore.value.filter((p) => p.displayName !== null).map((p) => [p.personId, p]));
  const oldMembers = new Map<string, string[]>();
  const oldOwners = new Map(observations.value.map((o) => [o.obsId, o.personId]));
  for (const observation of observations.value) {
    if (observation.personId === null) continue;
    const members = oldMembers.get(observation.personId) ?? [];
    members.push(observation.obsId);
    oldMembers.set(observation.personId, members);
  }
  const carried = new Set<string>();
  const newNames = new Map<string, string>();
  let nameConflicts = 0;
  for (const cluster of outcome.clusters) {
    const members = new Set(cluster.memberObsIds);
    const owners = new Set(cluster.memberObsIds.flatMap((id) => {
      const owner = oldOwners.get(id);
      return owner == null ? [] : [owner];
    }));
    const namedOwners = [...owners].filter((id) => namedPeople.has(id));
    if (namedOwners.length > 1) { nameConflicts += 1; continue; }
    const owner = namedOwners[0];
    if (owner === undefined || owners.size !== 1 || !(oldMembers.get(owner) ?? []).every((id) => members.has(id))) continue;
    const name = namedPeople.get(owner)?.displayName;
    if (name == null) continue;
    carried.add(owner);
    newNames.set(cluster.personId, name);
  }
  const namesDropped = [...namedPeople.values()].filter((p) => !carried.has(p.personId))
    .flatMap((p) => p.displayName === null ? [] : [p.displayName]).sort();

  const nowIso = new Date().toISOString();
  const people: Person[] = outcome.clusters.map((cluster) => ({
    personId: cluster.personId,
    displayName: newNames.get(cluster.personId) ?? null,
    kind,
    createdAt: nowIso,
    centroid: cluster.centroid,
    exemplarCount: cluster.memberObsIds.length,
  }));
  const assignments: { obsId: string; personId: string | null }[] = [
    ...outcome.clusters.flatMap((cluster) => cluster.memberObsIds.map((obsId) => ({ obsId, personId: cluster.personId }))),
    ...outcome.unassignedObsIds.map((obsId) => ({ obsId, personId: null })),
  ];

  const observationByObsId = new Map(observations.value.map((observation) => [observation.obsId, observation]));
  const personsWithoutExemplar = outcome.clusters.filter((cluster) => {
    const members = cluster.memberObsIds
      .map((obsId) => observationByObsId.get(obsId))
      .filter((observation): observation is FaceObservation => observation !== undefined);
    return selectDisplayedExemplars(members).length === 0;
  }).length;

  let observationsReassigned: number;
  if (input.dryRun) {
    const before = new Map(observations.value.map((observation) => [observation.obsId, observation.personId]));
    observationsReassigned = assignments.filter((assignment) => before.get(assignment.obsId) !== assignment.personId).length;
  } else {
    const replaced = await deps.globalCatalog.replaceFaceClustering({ kind, people, assignments });
    if (!replaced.ok) return replaced;
    observationsReassigned = replaced.value.observationsReassigned;
    const flushed = await deps.globalCatalog.flush();
    if (!flushed.ok) return flushed;
  }

  const output: SubjectReclusterOutput = {
    dryRun: input.dryRun,
    observations: observations.value.length,
    personsBefore: peopleBefore.value.length,
    personsAfter: people.length,
    observationsReassigned,
    observationsAssigned: outcome.clusters.reduce((sum, cluster) => sum + cluster.memberObsIds.length, 0),
    observationsUnassigned: outcome.unassignedObsIds.length,
    constraintsApplied: outcome.constraintsApplied,
    constraintConflicts: outcome.constraintConflicts,
    constraintsStale: outcome.constraintsStale,
    nameConflicts,
    namesCarried: carried.size,
    namesDropped,
    personsWithoutExemplar,
    largestClusters: outcome.clusters
      .map((cluster) => ({ personId: cluster.personId, observations: cluster.memberObsIds.length }))
      .sort((left, right) => right.observations - left.observations || left.personId.localeCompare(right.personId))
      .slice(0, 5),
    elapsedMs: Date.now() - startedAt,
  };

  const done = await report(progress, { step: subject.doneStep, percentage: 100, data: { ...output } });
  if (!done.ok) return done;
  return ok(output);
};
