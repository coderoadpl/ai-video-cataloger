import { Box, Chip, Typography } from '@mui/material';

import { personLabel, type LabelledPerson } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';

interface SubjectChipsProps {
  people: ReadonlyArray<LabelledPerson & { personId: string }>;
  testIdPrefix: string;
  onOpenPet?: ((personId: string, label: string) => void) | undefined;
}

export const SubjectChips = ({ people, testIdPrefix, onOpenPet }: SubjectChipsProps) => {
  const dictionary = useDictionary();
  const groups = [
    { kind: 'face', title: dictionary.people.title, testId: `${testIdPrefix}-people`, chipTestId: `${testIdPrefix}-person-chip` },
    { kind: 'pet', title: dictionary.pets.title, testId: `${testIdPrefix}-pets`, chipTestId: `${testIdPrefix}-pet-chip` },
  ] as const;

  return groups.map(({ kind, title, testId, chipTestId }) => {
    const members = people.filter((person) => person.kind === kind);
    if (members.length === 0) return null;
    return (
      <Box key={kind} data-testid={testId}>
        <Typography variant="caption" color="text.secondary">{title}</Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
          {members.map((person) => {
            const label = personLabel(dictionary, person);
            return (
              <Chip
                key={person.personId}
                label={label}
                size="small"
                data-testid={chipTestId}
                {...(kind === 'pet' && onOpenPet !== undefined
                  ? { onClick: () => onOpenPet(person.personId, label) }
                  : {})}
              />
            );
          })}
        </Box>
      </Box>
    );
  });
};
