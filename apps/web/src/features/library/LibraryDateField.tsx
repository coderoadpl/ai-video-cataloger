import { useEffect, useState } from 'react';
import { TextField } from '@mui/material';

import type { Dictionary } from '../../i18n/dictionary.js';
import { formatPolishFilterDate, parsePolishFilterDate } from './core/filter-state.js';

interface LibraryDateFieldProps {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  testId: string;
  dictionary: Dictionary;
  resetRevision: number;
}

export const LibraryDateField = ({ label, value, onChange, testId, dictionary, resetRevision }: LibraryDateFieldProps) => {
  const isPolish = dictionary.locale === 'pl';
  const [draft, setDraft] = useState<string | null>(null);
  const [showError, setShowError] = useState(false);

  useEffect(() => {
    setDraft(null);
    setShowError(false);
  }, [value, isPolish, resetRevision]);

  const changeText = (text: string) => {
    if (!isPolish) {
      onChange(text || null);
      return;
    }
    const parsed = parsePolishFilterDate(text);
    if (parsed === null && text.trim().length > 0) {
      setDraft(text);
      return;
    }
    setDraft(null);
    setShowError(false);
    if (parsed !== value) onChange(parsed);
  };

  const invalid = isPolish && showError && draft !== null;
  return (
    <TextField
      size="small"
      label={label}
      type={isPolish ? 'text' : 'date'}
      placeholder={isPolish ? dictionary.library.filterDatePlaceholder : undefined}
      value={isPolish ? draft ?? formatPolishFilterDate(value) : value ?? ''}
      onChange={(event) => changeText(event.target.value)}
      onBlur={() => setShowError(draft !== null)}
      error={invalid}
      helperText={invalid ? dictionary.library.filterDateInvalid : undefined}
      slotProps={{ inputLabel: { shrink: true } }}
      data-testid={testId}
    />
  );
};
