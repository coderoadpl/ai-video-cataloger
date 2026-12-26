import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { invalidateAffected } from '../../api-invalidation.js';
import { actions } from '../../api.js';
import { useSavedToast } from '../../components/ui/SavedToastProvider.js';
import { useMountGuard } from '../../components/ui/use-mount-guard.js';
import { apiErrorMessage } from '../../i18n/api-error-message.js';
import { useDictionary } from '../../i18n/use-dictionary.js';

export interface PetData {
  exists: boolean;
  isPurging: boolean;
  purgeError: string | null;
  clearPurgeError: () => void;
  purge: () => Promise<boolean>;
}

export const usePetData = (): PetData => {
  const dictionary = useDictionary();
  const guard = useMountGuard();
  const showSavedToast = useSavedToast();
  const queryClient = useQueryClient();
  const status = useQuery(actions.petsStatus);
  const purgeMutation = useMutation(actions.petsPurge);
  const [purgeError, setPurgeError] = useState<string | null>(null);

  const purge = async (): Promise<boolean> => {
    setPurgeError(null);
    try {
      await purgeMutation.mutateAsync({ force: true });
      if (guard.isMounted()) showSavedToast(dictionary.settingsModal.petsPurged);
      return true;
    } catch (error) {
      if (guard.isMounted()) setPurgeError(`${dictionary.settingsModal.petsPurgeFailed}: ${apiErrorMessage(error, dictionary)}`);
      return false;
    } finally {
      await invalidateAffected(queryClient, 'pets');
    }
  };

  return {
    exists: status.data !== undefined && (status.data.petCount > 0 || status.data.observationCount > 0),
    isPurging: purgeMutation.isPending,
    purgeError,
    clearPurgeError: () => setPurgeError(null),
    purge,
  };
};
