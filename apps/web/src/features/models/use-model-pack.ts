import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError, isTerminalJobStatus } from '@core/client/index.js';

import { invalidateAffected } from '../../api-invalidation.js';
import { actions } from '../../api.js';
import { useSavedToast } from '../../components/ui/SavedToastProvider.js';
import { useGuardedCallback, useMountGuard } from '../../components/ui/use-mount-guard.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { apiErrorMessage } from '../../i18n/api-error-message.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatAnalyzerError } from '../../lib/analyzer-error-message.js';
import { modelPackPercentage, type ModelPackKind, type ModelPackStatus } from './models-model.js';

const PACK_JOBS = {
  face: { jobKind: 'face_artifact_download', change: 'faces' },
  pet: { jobKind: 'pet_artifact_download', change: 'pets' },
} as const;

export interface ModelPackController {
  status: ModelPackStatus | null;
  loadError: string | null;
  retry: () => void;
  downloadPercentage: number | null;
  installError: string | null;
  install: () => void;
  isRemoving: boolean;
  removeError: string | null;
  clearRemoveError: () => void;
  remove: () => Promise<boolean>;
}

export interface UseModelPackOptions {
  kind: ModelPackKind;
  addLine: AddLogLine;
  intervalMs?: number | undefined;
}

export const useModelPack = ({ kind, addLine, intervalMs = 1000 }: UseModelPackOptions): ModelPackController => {
  const dictionary = useDictionary();
  const copy = dictionary.models.pack;
  const title = copy.titles[kind];
  const { jobKind, change } = PACK_JOBS[kind];
  const guard = useMountGuard();
  const log = useGuardedCallback(guard, addLine);
  const showSavedToast = useSavedToast();
  const queryClient = useQueryClient();
  const facePack = useQuery({ ...actions.faceArtifacts, enabled: kind === 'face', refetchOnMount: 'always' });
  const petPack = useQuery({ ...actions.petArtifacts, enabled: kind === 'pet', refetchOnMount: 'always' });
  const pack = kind === 'face' ? facePack : petPack;
  const jobs = useQuery({
    ...actions.jobs,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.jobs.some((job) => job.kind === jobKind && !isTerminalJobStatus(job.status)) === true
        ? intervalMs
        : false,
  });
  const installFaces = useMutation(actions.installFaceArtifacts);
  const installPets = useMutation(actions.installPetArtifacts);
  const removePets = useMutation(actions.removePetArtifacts);

  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [followedJobId, setFollowedJobId] = useState<string | null>(null);
  const [settledJobId, setSettledJobId] = useState<string | null>(null);
  const announcedJobId = useRef<string | null>(null);

  const packJobs = (jobs.data?.jobs ?? []).filter((job) => job.kind === jobKind);
  const runningJobId = packJobs.find((job) => !isTerminalJobStatus(job.status))?.jobId ?? null;
  const followed = packJobs.find((job) => job.jobId === (runningJobId ?? followedJobId)) ?? null;
  const finished = followed !== null && isTerminalJobStatus(followed.status) ? followed : null;
  const finishedJobId = finished?.jobId ?? null;
  const failure = finished === null || finished.status === 'completed' || finished.status === 'cancelled'
    ? null
    : copy.installFailed(formatAnalyzerError(finished.error?.message ?? dictionary.models.terminal.unknownError, dictionary.errors));
  const succeeded = finished?.status === 'completed';

  useEffect(() => {
    if (runningJobId !== null) setFollowedJobId(runningJobId);
  }, [runningJobId]);

  useEffect(() => {
    if (finishedJobId === null || announcedJobId.current === finishedJobId) return;
    announcedJobId.current = finishedJobId;
    if (succeeded) {
      log(copy.installed(title), 'success');
      showSavedToast(copy.installed(title));
    } else if (failure !== null) {
      log(`${title}: ${failure}`, 'error');
    }
    void invalidateAffected(queryClient, change).then(() => setSettledJobId(finishedJobId));
  }, [change, copy, failure, finishedJobId, log, queryClient, showSavedToast, succeeded, title]);

  const messageFor = useCallback(
    (error: unknown): string =>
      error instanceof ApiError && error.appError.code === 'conflict' ? copy.inUse : apiErrorMessage(error, dictionary),
    [copy, dictionary],
  );

  const install = () => {
    setIsStarting(true);
    setStartError(null);
    setFollowedJobId(null);
    log(copy.installing(title), 'info');
    void (async () => {
      try {
        const accepted = await (kind === 'face' ? installFaces : installPets).mutateAsync({ force: false });
        await jobs.refetch();
        if (guard.isMounted()) setFollowedJobId(accepted.jobId);
      } catch (error) {
        if (!guard.isMounted()) return;
        const message = messageFor(error);
        log(`${title}: ${message}`, 'error');
        setStartError(message);
        await jobs.refetch();
      } finally {
        if (guard.isMounted()) setIsStarting(false);
      }
    })();
  };

  const remove = async (): Promise<boolean> => {
    setRemoveError(null);
    try {
      await removePets.mutateAsync({ force: true });
      await invalidateAffected(queryClient, change);
      if (!guard.isMounted()) return true;
      log(copy.removed(title), 'success');
      showSavedToast(copy.removed(title));
      return true;
    } catch (error) {
      if (!guard.isMounted()) return false;
      const message = messageFor(error);
      log(`${title}: ${message}`, 'error');
      setRemoveError(message);
      return false;
    }
  };

  const isDownloading = isStarting || runningJobId !== null || (succeeded && finishedJobId !== settledJobId);

  return {
    status: pack.data ?? null,
    loadError: pack.error === null ? null : apiErrorMessage(pack.error, dictionary),
    retry: () => { void pack.refetch(); },
    downloadPercentage: isDownloading ? modelPackPercentage(followed?.progress ?? null, pack.data?.artifacts ?? []) : null,
    installError: isDownloading ? null : startError ?? failure,
    install,
    isRemoving: removePets.isPending,
    removeError,
    clearRemoveError: () => setRemoveError(null),
    remove,
  };
};
