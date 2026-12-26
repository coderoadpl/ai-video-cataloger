import { type ReactNode } from 'react';
import { Box, ToggleButton, ToggleButtonGroup } from '@mui/material';

import type { SubjectKind } from '@core/domain/index.js';

import { useDictionary } from '../../i18n/use-dictionary.js';
import { labelWithCount } from '../../lib/format.js';
import { HEADER_ACTION_CONTROL_SX } from '../../theme.js';

export type SubjectCounts = Record<SubjectKind, number | null>;

interface SubjectToolbarProps {
  value: SubjectKind;
  counts: SubjectCounts;
  onChange: (kind: SubjectKind) => void;
  actions: ReactNode;
}

export const SubjectToolbar = ({ value, counts, onChange, actions }: SubjectToolbarProps) => {
  const dictionary = useDictionary();
  const label = (kind: SubjectKind, title: string): string => {
    const count = counts[kind];
    return count === null ? title : labelWithCount(title, count);
  };

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
      <ToggleButtonGroup
        size="small"
        exclusive
        sx={HEADER_ACTION_CONTROL_SX}
        value={value}
        aria-label={dictionary.pets.switchLabel}
        onChange={(_event, next: SubjectKind | null) => { if (next !== null) onChange(next); }}
        data-testid="people-kind-switch"
      >
        <ToggleButton value="face" data-testid="people-kind-face">{label('face', dictionary.people.title)}</ToggleButton>
        <ToggleButton value="pet" data-testid="people-kind-pet">{label('pet', dictionary.pets.title)}</ToggleButton>
      </ToggleButtonGroup>
      {actions}
    </Box>
  );
};
