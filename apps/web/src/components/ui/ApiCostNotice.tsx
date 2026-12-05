import { Alert } from '@mui/material';

import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatUsd } from '../../lib/format.js';

export const ApiCostNotice = ({
  estimatedCostUsd,
  rateMaxFrames,
  testId,
}: {
  estimatedCostUsd: number | null;
  rateMaxFrames?: number | undefined;
  testId: string;
}) => {
  const { locale, settingsModal } = useDictionary();
  const cost = estimatedCostUsd === null ? null : formatUsd(estimatedCostUsd, locale);
  const message = cost === null
    ? settingsModal.apiCostUsageCharged
    : rateMaxFrames === undefined ? settingsModal.apiCostEstimate(cost) : settingsModal.apiCostRateEstimate(cost, rateMaxFrames);

  return <Alert severity="info" data-testid={testId}>{message}</Alert>;
};
