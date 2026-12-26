import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { ApiError, isTerminalJobStatus } from '@core/client/index.js';
import type { SubjectKind } from '@core/domain/index.js';
import { facesReclusterOutputSchema, type facesPeopleOutputSchema } from '@core/contract/index.js';

import { invalidateAffected } from '../../api-invalidation.js';
import { actions } from '../../api.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { subjectCopy } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { pollJobUntilTerminal, sleep } from '../../lib/poll-job.js';
import { useGuardedCallback, useMountGuard } from '../../components/ui/use-mount-guard.js';
import { SUBJECT_INVALIDATION, isReclusterJobKind, isSubjectJobKind } from './core/index.js';
import { useSubjectIndex } from './use-subject-index.js';

export type FacePerson = z.output<typeof facesPeopleOutputSchema>['people'][number];
export type FacesReclusterReport = z.output<typeof facesReclusterOutputSchema>;

export interface PeopleState {
  enabled: boolean | null;
  artifactsReady: boolean | null;
  isLoading: boolean;
  isBusy: boolean;
  error: string | null;
  mutationError: string | null;
  indexError: string | null;
  dismissMutationError: () => void;
  mergeError: string | null;
  clearMergeError: () => void;
  people: FacePerson[];
  observations: number;
  filesProcessed: number;
  storedPeople: number;
  selectedPersonIds: string[];
  activeJobLabel: string | null;
  jobRunning: boolean;
  jobProgress: { current: number; total: number } | null;
  toggleSelected: (personId: string) => void;
  clearSelected: () => void;
  refresh: () => void;
  installArtifacts: () => void;
  index: () => void;
  rename: (personId: string, displayName: string) => void;
  merge: (input: { toPersonId: string; fromPersonIds: readonly string[] }) => Promise<boolean>;
  forget: (personId: string) => Promise<boolean>;
  purge: () => Promise<boolean>;
  reclusterDryRunReport: FacesReclusterReport | null;
  startReclusterDryRun: () => void;
  confirmRecluster: () => void;
  clearReclusterReport: () => void;
}

interface UsePeopleOptions {
  kind: SubjectKind;
  active: boolean;
  folder: string | null;
  addLine: AddLogLine;
  intervalMs?: number;
}

const messageOf = (error: unknown): string => {
  if (error instanceof ApiError) return error.appError.message;
  if (error instanceof Error) return error.message;
  return String(error);
};

export const usePeople = ({
  kind,
  active,
  folder,
  addLine,
  intervalMs = 1000,
}: UsePeopleOptions): PeopleState => {
  const guard = useMountGuard();
  const log = useGuardedCallback(guard, addLine);
  const queryClient = useQueryClient();
  const dictionary = useDictionary();
  const copy = useMemo(() => subjectCopy(dictionary, kind), [dictionary, kind]);
  const subjectIndex = useSubjectIndex({ kind, active, folder, addLine, intervalMs });
  const enabled = subjectIndex.enabled;
  const artifactsReady = subjectIndex.artifactsReady;
  const reachable = active && (kind === 'pet' || enabled === true);
  const jobs = useQuery({
    ...actions.jobs,
    enabled: reachable,
    refetchInterval: intervalMs,
  });
  const runningJob = (jobs.data?.jobs ?? []).find(
    (job) => isSubjectJobKind(kind, job.kind) && !isTerminalJobStatus(job.status),
  );
  const jobRunning = runningJob !== undefined;
  const refetchInterval = jobRunning ? intervalMs : false;
  const facesStatus = useQuery({ ...actions.facesStatus, enabled: reachable && kind === 'face', refetchInterval });
  const petsStatus = useQuery({ ...actions.petsStatus, enabled: reachable && kind === 'pet', refetchInterval });
  const status = kind === 'pet' ? petsStatus : facesStatus;
  const facesPeople = useQuery({ ...actions.facesPeople, enabled: reachable && kind === 'face', refetchInterval });
  const petsPeople = useQuery({ ...actions.petsPeople, enabled: reachable && kind === 'pet', refetchInterval });
  const people = kind === 'pet' ? petsPeople : facesPeople;

  const installMutation = useMutation(actions.installFaceArtifacts);
  const renameMutation = useMutation(actions.facesName);
  const mergeMutation = useMutation(actions.facesMerge);
  const forgetMutation = useMutation(actions.facesForget);
  const purgeMutation = useMutation(actions.facesPurge);
  const reclusterFaces = useMutation(actions.facesRecluster);
  const reclusterPets = useMutation(actions.petsRecluster);
  const reclusterMutation = kind === 'pet' ? reclusterPets : reclusterFaces;
  const target = useMemo(() => kind === 'pet' ? { kind } : {}, [kind]);

  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [activeJobLabel, setActiveJobLabel] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [reclusterDryRunReport, setReclusterDryRunReport] = useState<FacesReclusterReport | null>(null);
  const isBusy = activeJobLabel !== null
    || subjectIndex.isBusy
    || renameMutation.isPending
    || mergeMutation.isPending
    || forgetMutation.isPending
    || purgeMutation.isPending
    || reclusterMutation.isPending;

  const invalidate = useCallback(async () => {
    await invalidateAffected(queryClient, SUBJECT_INVALIDATION[kind]);
  }, [kind, queryClient]);

  const jobWasRunning = useRef(false);
  useEffect(() => {
    const finished = jobWasRunning.current && !jobRunning;
    jobWasRunning.current = jobRunning;
    if (finished) void invalidate();
  }, [jobRunning, invalidate]);

  const runJob = useCallback(
    (accepted: Promise<{ jobId: string }>, label: string, success: string, failure: string) => {
      if (activeJobLabel !== null) return;
      setActiveJobLabel(label);
      setMutationError(null);
      log(label, 'info');
      void (async () => {
        try {
          const job = await accepted;
          const final = await pollJobUntilTerminal(job.jobId, {
            intervalMs,
            delay: sleep,
            fetchJob: (jobId) => queryClient.fetchQuery(actions.job({ jobId })),
            isTerminal: (snapshot) => isTerminalJobStatus(snapshot.status),
            shouldStop: () => !guard.isMounted(),
            signal: guard.signal(),
          });
          if (!guard.isMounted()) return;
          if (final.status === 'completed') {
            log(success, 'success');
            await invalidate();
          } else {
            const message = `${failure}: ${final.error?.message ?? 'unknown error'}`;
            log(message, 'error');
            setMutationError(message);
          }
        } catch (error) {
          if (guard.isMounted()) {
            const message = `${failure}: ${messageOf(error)}`;
            log(message, 'error');
            setMutationError(message);
          }
        } finally {
          if (guard.isMounted()) setActiveJobLabel(null);
        }
      })();
    },
    [activeJobLabel, log, intervalMs, invalidate, queryClient, guard],
  );

  const installArtifacts = useCallback(() => {
    runJob(
      installMutation.mutateAsync({ force: false }),
      copy.installingModelsLog,
      copy.modelsInstalledLog,
      copy.installModelsFailedLog,
    );
  }, [copy, installMutation, runJob]);

  const mutateAndRefresh = useCallback(
    async (operation: Promise<unknown>, success: string, failure: string): Promise<boolean> => {
      setMutationError(null);
      try {
        await operation;
        if (!guard.isMounted()) return false;
        log(success, 'success');
        setSelectedPersonIds([]);
        return true;
      } catch (error) {
        if (!guard.isMounted()) return false;
        const applied = error instanceof ApiError && z.object({ applied: z.literal(true) }).safeParse(error.appError.details).success;
        const message = applied ? `${success}. ${messageOf(error)}` : messageOf(error);
        if (applied) setSelectedPersonIds([]);
        log(`${failure}: ${message}`, 'error');
        setMutationError(`${failure}: ${message}`);
        return false;
      } finally {
        await invalidate();
      }
    },
    [log, invalidate, guard],
  );

  const rename = useCallback(
    (personId: string, displayName: string) => {
      void mutateAndRefresh(
        renameMutation.mutateAsync({ personId, displayName, ...target }),
        copy.renamedGroupingLog(displayName),
        copy.renameGroupingFailedLog,
      );
    },
    [copy, mutateAndRefresh, renameMutation, target],
  );

  const merge = useCallback(
    async ({ toPersonId, fromPersonIds }: { toPersonId: string; fromPersonIds: readonly string[] }): Promise<boolean> => {
      setMergeError(null);
      for (const fromPersonId of fromPersonIds) {
        try {
          await mergeMutation.mutateAsync({ fromPersonId, toPersonId, ...target });
        } catch (error) {
          if (!guard.isMounted()) return false;
          const message = `${copy.mergeGroupingsFailedLog}: ${messageOf(error)}`;
          log(message, 'error');
          setMergeError(message);
          await invalidate();
          return false;
        }
      }
      if (!guard.isMounted()) return false;
      log(copy.mergedGroupingsLog, 'success');
      setSelectedPersonIds([]);
      await invalidate();
      return true;
    },
    [log, copy, invalidate, mergeMutation, guard, target],
  );

  const forget = useCallback(
    (personId: string) => mutateAndRefresh(
      forgetMutation.mutateAsync({ personId, force: true, ...target }),
      copy.deletedGroupingLog,
      copy.deleteGroupingFailedLog,
    ),
    [copy, forgetMutation, mutateAndRefresh, target],
  );

  const purge = useCallback(() => mutateAndRefresh(
    purgeMutation.mutateAsync({ force: true }),
    copy.deletedAllFaceDataLog,
    copy.deleteAllFaceDataFailedLog,
  ), [copy, mutateAndRefresh, purgeMutation]);

  const startReclusterDryRun = useCallback(() => {
    if (activeJobLabel !== null) return;
    const label = copy.reclusterDryRunLog;
    setActiveJobLabel(label);
    setMutationError(null);
    setReclusterDryRunReport(null);
    log(label, 'info');
    void (async () => {
      try {
        const job = await reclusterMutation.mutateAsync({ dryRun: true });
        const final = await pollJobUntilTerminal(job.jobId, {
          intervalMs,
          delay: sleep,
          fetchJob: (jobId) => queryClient.fetchQuery(actions.job({ jobId })),
          isTerminal: (snapshot) => isTerminalJobStatus(snapshot.status),
          shouldStop: () => !guard.isMounted(),
          signal: guard.signal(),
        });
        if (!guard.isMounted()) return;
        if (final.status !== 'completed') {
          const message = `${copy.reclusterDryRunFailedLog}: ${final.error?.message ?? 'unknown error'}`;
          log(message, 'error');
          setMutationError(message);
          return;
        }
        const parsed = facesReclusterOutputSchema.safeParse(final.result);
        if (!parsed.success) {
          const message = `${copy.reclusterDryRunFailedLog}: ${copy.reclusterReportUnavailable}`;
          log(message, 'error');
          setMutationError(message);
          return;
        }
        setReclusterDryRunReport(parsed.data);
        log(copy.reclusterDryRunReadyLog, 'success');
        await invalidate();
      } catch (error) {
        if (guard.isMounted()) {
          const message = `${copy.reclusterDryRunFailedLog}: ${messageOf(error)}`;
          log(message, 'error');
          setMutationError(message);
        }
      } finally {
        if (guard.isMounted()) setActiveJobLabel(null);
      }
    })();
  }, [activeJobLabel, log, copy, intervalMs, invalidate, queryClient, reclusterMutation, guard]);

  const confirmRecluster = useCallback(() => {
    setReclusterDryRunReport(null);
    runJob(
      reclusterMutation.mutateAsync({ dryRun: false }),
      copy.reclusterLog,
      copy.reclusteredLog,
      copy.reclusterFailedLog,
    );
  }, [copy, reclusterMutation, runJob]);

  const toggleSelected = useCallback((personId: string) => {
    setSelectedPersonIds((current) =>
      current.includes(personId)
        ? current.filter((selected) => selected !== personId)
        : [...current, personId]);
  }, []);

  const error = useMemo(() => {
    if (subjectIndex.error !== null) return subjectIndex.error;
    for (const query of [status, people]) {
      if (query.error !== null) return messageOf(query.error);
    }
    return null;
  }, [subjectIndex.error, people, status]);

  const progress = runningJob?.progress ?? null;
  const petCounts = petsStatus.data;

  return {
    enabled,
    artifactsReady,
    isLoading: active && (
      subjectIndex.isLoading
      || (reachable && (status.isLoading || people.isLoading))
    ),
    isBusy,
    error,
    mutationError,
    indexError: kind === 'pet' ? subjectIndex.actionError : null,
    dismissMutationError: () => {
      setMutationError(null);
      subjectIndex.clearActionError();
    },
    mergeError,
    clearMergeError: () => setMergeError(null),
    people: people.data?.people ?? [],
    observations: (kind === 'pet' ? petCounts?.observationCount : facesStatus.data?.observations) ?? 0,
    filesProcessed: petCounts === undefined ? 0 : petCounts.videosProcessed + petCounts.photosProcessed,
    storedPeople: (kind === 'pet' ? petCounts?.petCount : facesStatus.data?.people) ?? 0,
    selectedPersonIds,
    activeJobLabel: activeJobLabel ?? (jobRunning || (kind === 'pet' && subjectIndex.isBusy)
      ? kind === 'pet' && isReclusterJobKind(runningJob?.kind ?? '') ? copy.reclusterLog : copy.indexingFacesLog
      : null),
    jobRunning,
    jobProgress: progress?.current === undefined || progress.total === undefined
      ? null
      : { current: progress.current, total: progress.total },
    toggleSelected,
    clearSelected: () => setSelectedPersonIds([]),
    refresh: () => {
      void status.refetch();
      void people.refetch();
    },
    installArtifacts,
    index: subjectIndex.index,
    rename,
    merge,
    forget,
    purge,
    reclusterDryRunReport,
    startReclusterDryRun,
    confirmRecluster,
    clearReclusterReport: () => setReclusterDryRunReport(null),
  };
};
