import { useState, type ReactNode } from 'react';
import { Box, Button, FormControlLabel, Switch, Typography } from '@mui/material';

import { ConfirmDialog } from '../../components/ui/dialogs/ConfirmDialog.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { usePetData } from './use-pet-data.js';

interface PetsSettingsProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  children?: ReactNode;
}

export const PetsSettings = ({ enabled, onChange, children }: PetsSettingsProps) => {
  const dictionary = useDictionary();
  const petData = usePetData();
  const [purgeOpen, setPurgeOpen] = useState(false);
  const closePurge = () => {
    setPurgeOpen(false);
    petData.clearPurgeError();
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }} data-testid="settings-pets">
      <Typography variant="subtitle2">{dictionary.settingsModal.petsSectionTitle}</Typography>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            data-testid="pets-enabled-switch"
            onChange={(event) => onChange(event.target.checked)}
          />
        }
        label={dictionary.settingsModal.petsEnableLabel}
      />
      <Typography variant="caption">{dictionary.settingsModal.petsHelper}</Typography>
      <Typography variant="caption" data-testid="pets-disable-helper">
        {dictionary.settingsModal.petsDisableHelper}
      </Typography>
      {children}
      {petData.exists ? (
        <Box sx={{ mt: 0.5 }}>
          <Button
            color="error"
            variant="outlined"
            size="small"
            onClick={() => setPurgeOpen(true)}
            data-testid="pets-purge"
          >
            {dictionary.settingsModal.petsPurge}
          </Button>
        </Box>
      ) : null}
      <ConfirmDialog
        open={purgeOpen}
        title={dictionary.settingsModal.petsPurge}
        body={dictionary.settingsModal.petsPurgeBody}
        confirmLabel={dictionary.people.deleteAll}
        testId="pets-purge-confirm"
        busy={petData.isPurging}
        error={petData.purgeError}
        onClose={closePurge}
        onConfirm={() => {
          void (async () => {
            if (await petData.purge()) closePurge();
          })();
        }}
      />
    </Box>
  );
};
