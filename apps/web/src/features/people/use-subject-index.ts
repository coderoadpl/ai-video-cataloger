import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { z } from 'zod';

import { ApiError, isTerminalJobStatus } from '@core/client/index.js';
import type { configGetOutputSchema } from '@core/contract/index.js';
import type { SubjectKind } from '@core/domain/index.js';

import { invalidateAffected } from '../../api-invalidation.js';
import { actions } from '../../api.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { subjectCopy } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatAnalyzerError } from '../../lib/analyzer-error-message.js';
import { pollJobUntilTerminal, sleep } from '../../lib/poll-job.js';
import { useGuardedCallback, useMountGuard } from '../../components/ui/use-mount-guard.js';
import { SUBJECT_INVALIDATION } from './core/index.js';

const enabledValue = (value: string | undefined): boolean | null => {
  if (value === undefined) return null;
  const normalized = value.toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === '1';
};

const messageOf = (error: unknown): string => {
  if (error instanceof ApiError) return error.appError.message;
  if (error instanceof Error) return error.message;
  return String(error);
};

const enabledIn = (config: z.output<typeof configGetOutputSchema> | undefined, kind: SubjectKind): boolean | null =>
  enabledValue(config !== undefined && 'effective' in config
    ? config.effective[kind === 'pet' ? 'pets_enabled' : 'faces_enabled']
    : undefined);

export const useSubjectEnabled = ({ kind, active }: { kind: SubjectKind; active: boolean }): boolean | null => {
  const config = useQuery({ ...actions.config({}), enabled: active });
  return enabledIn(config.data, kind);
};

interface UseSubjectIndexOptions {
  kind: SubjectKind;
  active: boolean;
  folder: string | null;
  addLine: AddLogLine;
  intervalMs?: number;
}

export interface SubjectIndexState {
  enabled: boolean | null;
  artifactsReady: boolean | null;
  isLoading: boolean;
  isBusy: boolean;
  error: string | null;
  actionError: string | null;
  clearActionError: () => void;
  index: () => void;
}

export const useSubjectIndex = ({
  kind,
  active,
  folder,
  addLine,
  intervalMs = 1000,
}: UseSubjectIndexOptions): SubjectIndexState => {
  const guard = useMountGuard();
  const log = useGuardedCallback(guard, addLine);
  const queryClient = useQueryClient();
  const dictionary = useDictionary();
  const config = useQuery({ ...actions.config({}), enabled: active });
  const enabled = enabledIn(config.data, kind);
  const faceArtifacts = useQuery({ ...actions.faceArtifacts, enabled: active && kind === 'face' && enabled === true });
  const petArtifacts = useQuery({ ...actions.petArtifacts, enabled: active && kind === 'pet' && enabled === true });
  const artifacts = kind === 'pet' ? petArtifacts : faceArtifacts;
  const indexFaces = useMutation(actions.facesIndex);
  const indexPets = useMutation(actions.petsIndex);
  const startIndex = kind === 'pet' ? indexPets.mutateAsync : indexFaces.mutateAsync;
  const [activeJobLabel, setActiveJobLabel] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const index = useCallback(() => {
    if (folder === null || activeJobLabel !== null) return;
    const copy = subjectCopy(dictionary, kind);
    setActiveJobLabel(copy.indexingFacesLog);
    setActionError(null);
    log(copy.indexingFacesLog, 'info');
    const fail = (error: { code?: string; message: string }) => {
      const failure = error.code === 'drive_root_empty'
        ? copy.indexFacesNoIndexableMedia
        : formatAnalyzerError(error.message, dictionary.errors);
      const message = failure.length === 0 ? copy.indexFacesFailedLog : `${copy.indexFacesFailedLog}: ${failure}`;
      log(message, 'error');
      setActionError(message);
    };
    void (async () => {
      try {
        const job = await startIndex({ root: folder });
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
          log(copy.indexUpdatedLog, 'success');
          await invalidateAffected(queryClient, SUBJECT_INVALIDATION[kind]);
        } else {
          fail(final.error ?? { message: '' });
        }
      } catch (error) {
        if (guard.isMounted()) fail({ message: messageOf(error) });
      } finally {
        if (guard.isMounted()) setActiveJobLabel(null);
      }
    })();
  }, [activeJobLabel, log, dictionary, folder, startIndex, intervalMs, kind, queryClient, guard]);

  const error = config.error !== null
    ? messageOf(config.error)
    : artifacts.error !== null ? messageOf(artifacts.error) : null;

  return {
    enabled,
    artifactsReady: artifacts.data?.ready ?? null,
    isLoading: active && (config.isLoading || (enabled === true && artifacts.isLoading)),
    isBusy: activeJobLabel !== null,
    error,
    actionError,
    clearActionError: () => setActionError(null),
    index,
  };
};
