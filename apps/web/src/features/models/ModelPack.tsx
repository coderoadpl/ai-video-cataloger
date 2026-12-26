import { useId, useState, type ReactNode } from 'react';
import { Alert, Box, Button, LinearProgress, Typography } from '@mui/material';

import { ConfirmDialog } from '../../components/ui/dialogs/ConfirmDialog.js';
import { CheckCircleIcon } from '../../components/ui/icons.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { modelPackLicenses, modelPackSizeMib, modelPackState, type ModelPackKind } from './models-model.js';
import { useModelPack } from './use-model-pack.js';

interface ModelPackProps {
  kind: ModelPackKind;
  addLine: AddLogLine;
  framed?: boolean;
  quietWhenMissing?: boolean;
  intervalMs?: number | undefined;
}

const Unbroken = ({ children }: { children: ReactNode }) => (
  <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{children}</Box>
);

export const ModelPack = ({ kind, addLine, framed = false, quietWhenMissing = false, intervalMs }: ModelPackProps) => {
  const dictionary = useDictionary();
  const copy = dictionary.models.pack;
  const title = copy.titles[kind];
  const testId = `model-pack-${kind}`;
  const detailId = useId();
  const pack = useModelPack({ kind, addLine, intervalMs });
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (pack.status === null) {
    return pack.loadError === null || quietWhenMissing ? null : (
      <Alert
        severity="error"
        data-testid={`${testId}-load-error`}
        action={<Button size="small" color="inherit" onClick={pack.retry}>{dictionary.common.retry}</Button>}
      >
        {pack.loadError}
      </Alert>
    );
  }

  const state = modelPackState(pack.status);
  const isDownloading = pack.downloadPercentage !== null;
  const sizeMib = modelPackSizeMib(pack.status.artifacts);
  const installLabel = state === 'damaged' ? copy.reinstall : copy.install;
  const closeConfirm = () => {
    setConfirmOpen(false);
    pack.clearRemoveError();
  };

  return (
    <>
      {quietWhenMissing && state === 'missing' && !isDownloading ? null : (
        <Box
          data-testid={testId}
          data-pack-state={state}
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            columnGap: 1.5,
            rowGap: 1,
            ...(framed ? { p: 1.5, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.paper' } : { mt: 0.5 }),
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flex: '1 1 180px', minWidth: 0 }}>
            {!framed ? null : state === 'installed' ? (
              <CheckCircleIcon fontSize="small" sx={{ color: 'status.completed.main' }} />
            ) : (
              <Box sx={{ width: 18, height: 18, flexShrink: 0, borderRadius: '50%', border: 2, borderColor: 'divider' }} />
            )}
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2">{title}</Typography>
              <Typography variant="caption" id={detailId}>
                <Unbroken>{isDownloading ? dictionary.models.downloading : copy.states[state]}</Unbroken>
                {'\u00a0· '}
                <Unbroken>{copy.size(sizeMib)}</Unbroken>
                {'\u00a0· '}
                <Unbroken>{modelPackLicenses(pack.status.artifacts)}</Unbroken>
              </Typography>
            </Box>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0, ml: 'auto' }}>
            {pack.downloadPercentage !== null ? (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: 150 }}>
                <LinearProgress
                  variant="determinate"
                  value={pack.downloadPercentage}
                  aria-label={copy.downloading(title)}
                  sx={{ flex: 1 }}
                />
                <Typography variant="caption" sx={{ width: 34, textAlign: 'right' }}>
                  {pack.downloadPercentage}%
                </Typography>
              </Box>
            ) : (
              <>
                {state === 'installed' ? null : (
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={pack.install}
                    disabled={pack.isRemoving}
                    aria-label={copy.actionName(installLabel, title)}
                    aria-describedby={detailId}
                    data-testid={`${testId}-install`}
                  >
                    {installLabel}
                  </Button>
                )}
                {kind === 'face' || state === 'missing' ? null : (
                  <Button
                    size="small"
                    color="error"
                    onClick={() => setConfirmOpen(true)}
                    disabled={pack.isRemoving}
                    aria-label={copy.actionName(copy.remove, title)}
                    data-testid={`${testId}-remove`}
                  >
                    {copy.remove}
                  </Button>
                )}
              </>
            )}
          </Box>
          {pack.installError === null ? null : (
            <Alert severity="error" sx={{ width: '100%' }} data-testid={`${testId}-error`}>{pack.installError}</Alert>
          )}
        </Box>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title={copy.removePetsTitle}
        body={copy.removePetsBody(sizeMib)}
        confirmLabel={copy.remove}
        testId={`${testId}-remove-confirm`}
        busy={pack.isRemoving}
        error={pack.removeError}
        onClose={closeConfirm}
        onConfirm={() => {
          void (async () => {
            if (await pack.remove()) closeConfirm();
          })();
        }}
      />
    </>
  );
};
