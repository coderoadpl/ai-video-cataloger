import { Alert, Box, Button, Tooltip } from '@mui/material';

import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatAnalyzerError } from '../../lib/analyzer-error-message.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { useSubjectIndex } from './use-subject-index.js';

interface FacesIndexActionProps {
  active: boolean;
  folder: string | null;
  addLine: AddLogLine;
  lockReason?: string | undefined;
  hasIndexableMedia: boolean;
}

export const FacesIndexAction = ({ active, folder, addLine, lockReason, hasIndexableMedia }: FacesIndexActionProps) => {
  const dictionary = useDictionary();
  const facesIndex = useSubjectIndex({ kind: 'face', active, folder, addLine });
  const mutationsBlocked = lockReason !== undefined;
  const indexableMediaMissing = folder !== null && !hasIndexableMedia;
  const facesOff = facesIndex.enabled === false;
  const disabledTitle = lockReason
    ?? (facesOff ? dictionary.people.indexFacesFacesOff : undefined)
    ?? (indexableMediaMissing ? dictionary.people.indexFacesNoIndexableMedia : undefined);
  const disabled = folder === null
    || facesIndex.isBusy
    || facesIndex.enabled !== true
    || facesIndex.artifactsReady !== true
    || mutationsBlocked
    || indexableMediaMissing;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
      <Tooltip title={disabledTitle ?? ''}>
        <Box component="span" sx={{ width: '100%' }}>
          <Button
            variant="outlined"
            size="small"
            fullWidth
            disabled={disabled}
            title={disabledTitle}
            onClick={facesIndex.index}
            data-testid="people-index"
          >
            {dictionary.people.indexFaces}
          </Button>
        </Box>
      </Tooltip>
      {facesIndex.actionError === null ? null : (
        <Alert severity="error" data-testid="people-index-error">
          {formatAnalyzerError(facesIndex.actionError, dictionary.errors)}
        </Alert>
      )}
    </Box>
  );
};
