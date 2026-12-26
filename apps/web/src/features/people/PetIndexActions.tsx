import { Box, Button, Tooltip } from '@mui/material';

import { useDictionary } from '../../i18n/use-dictionary.js';
import { HEADER_ACTION_CONTROL_SX } from '../../theme.js';

interface PetIndexActionsProps {
  indexDisabled: boolean;
  regroupDisabled: boolean;
  indexReason: string | undefined;
  regroupReason: string | undefined;
  onIndex: () => void;
  onRegroup: () => void;
}

export const PetIndexActions = ({
  indexDisabled,
  regroupDisabled,
  indexReason,
  regroupReason,
  onIndex,
  onRegroup,
}: PetIndexActionsProps) => {
  const dictionary = useDictionary();
  const buttons = [
    { testId: 'people-index-pets', label: dictionary.pets.indexFaces, disabled: indexDisabled, reason: indexReason, onClick: onIndex },
    { testId: 'people-regroup-pets', label: dictionary.pets.recluster, disabled: regroupDisabled, reason: regroupReason, onClick: onRegroup },
  ];

  return (
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
      {buttons.map(({ testId, label, disabled, reason, onClick }) => (
        <Tooltip key={testId} title={reason ?? ''}>
          <Box component="span">
            <Button
              variant="outlined"
              size="small"
              sx={HEADER_ACTION_CONTROL_SX}
              disabled={disabled}
              title={reason}
              onClick={onClick}
              data-testid={testId}
            >
              {label}
            </Button>
          </Box>
        </Tooltip>
      ))}
    </Box>
  );
};
