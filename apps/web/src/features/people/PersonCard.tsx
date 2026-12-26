import { memo, useState } from 'react';
import {
  Box,
  ButtonBase,
  Card,
  CardContent,
  Checkbox,
  IconButton,
  Menu,
  MenuItem,
  Typography,
} from '@mui/material';

import { MoreVertIcon } from '../../components/ui/icons.js';
import { PlaceholderTile } from '../../components/ui/PlaceholderTile.js';
import { subjectCopy } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { mediaUrl } from '../../lib/media-url.js';
import { personFileCountLabel, type PeopleMedia } from './core/index.js';
import type { FacePerson } from './use-people.js';

interface PersonCardProps {
  person: FacePerson;
  name: string;
  media: PeopleMedia;
  fallbackGlyph: string;
  selected: boolean;
  disabled: boolean;
  mutationsDisabled: boolean;
  lockReason: string | undefined;
  onToggle: (personId: string) => void;
  onRename: (person: FacePerson) => void;
  onForget: (person: FacePerson) => void;
  onOpenInCollection: (person: FacePerson) => void;
  onPreviewFiles: (person: FacePerson) => void;
  onHidePersonFiles: (person: FacePerson) => void;
  onTrashPersonFiles: (person: FacePerson) => void;
}

const PersonCardView = ({
  person,
  name,
  media,
  fallbackGlyph,
  selected,
  disabled,
  mutationsDisabled,
  lockReason,
  onToggle,
  onRename,
  onForget,
  onOpenInCollection,
  onPreviewFiles,
  onHidePersonFiles,
  onTrashPersonFiles,
}: PersonCardProps) => {
  const dictionary = useDictionary();
  const copy = subjectCopy(dictionary, person.kind);
  const exemplarUrl = person.exemplarCropPath === null
    ? null
    : mediaUrl(person.exemplarCropPath, person.exemplarCount);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const cropUrl = exemplarUrl === failedUrl ? null : exemplarUrl;
  const nameLine = <Typography variant="subtitle2" noWrap title={name}>{name}</Typography>;

  return (
  <Card
    variant="outlined"
    className="people-card"
    data-testid="people-card"
    data-person-id={person.personId}
    sx={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
  >
    <Box
      sx={{
        height: 140,
        bgcolor: 'background.default',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
      }}
    >
      <ButtonBase
        data-testid="people-card-media"
        aria-label={copy.previewFiles}
        onClick={() => onPreviewFiles(person)}
        sx={{ width: '100%', height: '100%', display: 'block' }}
      >
        {cropUrl === null ? (
          <PlaceholderTile
            testId="people-card-fallback"
            name={person.personId}
            glyph={fallbackGlyph}
          />
        ) : (
          <Box
            component="img"
            loading="lazy"
            alt={name}
            src={cropUrl}
            onError={() => setFailedUrl(exemplarUrl)}
            sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        )}
      </ButtonBase>
      <Checkbox
        checked={selected}
        disabled={disabled}
        onChange={() => onToggle(person.personId)}
        slotProps={{ input: { 'aria-label': copy.selectPerson(name) } }}
        sx={{
          position: 'absolute',
          top: 4,
          left: 4,
          bgcolor: 'background.paper',
          borderRadius: 1,
          opacity: selected ? 1 : 0,
          pointerEvents: selected ? 'auto' : 'none',
          transition: 'opacity 120ms ease',
          '&:hover': { bgcolor: 'background.paper' },
          '.people-card:hover &': { opacity: 1, pointerEvents: 'auto' },
          '.people-card:focus-within &': { opacity: 1, pointerEvents: 'auto' },
        }}
      />
      <IconButton
        size="small"
        aria-label={copy.moreActions(name)}
        onClick={(event) => setMenuAnchor(event.currentTarget)}
        sx={{ position: 'absolute', top: 4, right: 4, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }}
      >
        <MoreVertIcon fontSize="small" />
      </IconButton>
      <Menu anchorEl={menuAnchor} open={menuAnchor !== null} onClose={() => setMenuAnchor(null)}>
        <MenuItem
          onClick={() => { setMenuAnchor(null); onRename(person); }}
          disabled={disabled || mutationsDisabled}
          title={lockReason}
          data-testid="people-rename"
        >
          {copy.rename}
        </MenuItem>
        <MenuItem
          onClick={() => { setMenuAnchor(null); onForget(person); }}
          disabled={disabled || mutationsDisabled}
          title={lockReason}
          data-testid="people-forget"
          sx={{ color: 'error.main' }}
        >
          {copy.delete}
        </MenuItem>
        <MenuItem
          onClick={() => { setMenuAnchor(null); onOpenInCollection(person); }}
          data-testid="people-search-library"
        >
          {copy.searchInLibrary}
        </MenuItem>
        <MenuItem
          onClick={() => { setMenuAnchor(null); onHidePersonFiles(person); }}
          disabled={disabled || mutationsDisabled}
          title={lockReason}
          data-testid="people-hide-files"
        >
          {copy.hidePersonFiles}
        </MenuItem>
        <MenuItem
          onClick={() => { setMenuAnchor(null); onTrashPersonFiles(person); }}
          disabled={disabled || mutationsDisabled}
          title={lockReason}
          data-testid="people-trash-files"
          sx={{ color: 'error.main' }}
        >
          {copy.trashPersonFiles}
        </MenuItem>
      </Menu>
    </Box>
    <CardContent
      component="button"
      type="button"
      sx={{
        p: 1.25,
        flex: 1,
        cursor: 'pointer',
        display: 'block',
        width: '100%',
        border: 0,
        bgcolor: 'transparent',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'left',
      }}
      onClick={() => onOpenInCollection(person)}
      data-testid="people-card-body"
    >
      {person.kind === 'face' || person.species === undefined ? nameLine : (
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>{nameLine}</Box>
          <Typography variant="caption" sx={{ flexShrink: 0 }}>{dictionary.pets.species[person.species]}</Typography>
        </Box>
      )}
      <Typography variant="caption">{personFileCountLabel(copy, person, media)}</Typography>
    </CardContent>
  </Card>
  );
};

export const PersonCard = memo(PersonCardView);

