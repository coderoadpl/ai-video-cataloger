import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Autocomplete,
  Box,
  Button,
  Chip,
  createFilterOptions,
  MenuItem,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
} from '@mui/material';

import type { LibraryFacetsOutput } from '@core/client/index.js';
import type { SubjectKind } from '@core/domain/index.js';

import { MediaFilterToggle } from '../../components/ui/MediaFilterToggle.js';
import { useAutocompleteText } from '../../components/ui/use-autocomplete-text.js';
import { personLabel } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { labelWithCount } from '../../lib/format.js';
import { LibraryDateField } from './LibraryDateField.js';
import { libraryFilterChips, libraryFilterIsEmpty, type LibraryFilterAction, type LibraryFilterChipLabels, type LibraryFilterState } from './core/filter-state.js';
import { isLibrarySort, type LibrarySort } from './core/folder-groups.js';
import { folderOptionLabels, offeredLibraryFolders } from './core/folder-options.js';
import type { LibraryMedia } from './core/media.js';

export type LibraryGroupBy = 'date' | 'folder';

export interface LibraryMediaTotals {
  all: number;
  video: number;
  photo: number;
}

const PLACE_DEBOUNCE_MS = 250;
const OPTION_RENDER_LIMIT = 100;
const CUSTOM_DATE_PRESET = 'custom';

const limitedOptions = createFilterOptions<string>({ limit: OPTION_RENDER_LIMIT });

interface FilterBarProps {
  state: LibraryFilterState;
  dispatch: (action: LibraryFilterAction) => void;
  dateFieldsRevision: number;
  onResetDateFields: () => void;
  onClearFilters: () => void;
  facets: LibraryFacetsOutput;
  chipLabels: LibraryFilterChipLabels;
  groupBy: LibraryGroupBy;
  onGroupByChange: (value: LibraryGroupBy) => void;
  canGroupByFolder: boolean;
  sort: LibrarySort;
  onSortChange: (value: LibrarySort) => void;
  hasQuery: boolean;
  media: LibraryMedia;
  onMediaChange: (value: LibraryMedia) => void;
  mediaTotals: LibraryMediaTotals;
  hideUnavailable: boolean;
  onHideUnavailableChange: (value: boolean) => void;
  hiddenActive: boolean;
  hiddenCount: number;
  onHiddenChange: (value: boolean) => void;
}

interface SubjectFilterFieldProps {
  kind: SubjectKind;
  label: string;
  testId: string;
  state: LibraryFilterState;
  dispatch: (action: LibraryFilterAction) => void;
  people: LibraryFacetsOutput['people'];
}

const SubjectFilterField = ({ kind, label, testId, state, dispatch, people }: SubjectFilterFieldProps) => {
  const dictionary = useDictionary();
  const autocompleteText = useAutocompleteText();
  const members = useMemo(() => people.filter((person) => person.kind === kind), [kind, people]);
  const options = useMemo(() => members.map((person) => person.personId), [members]);
  const membersById = useMemo(() => new Map(members.map((person) => [person.personId, person])), [members]);
  const selected = state.personIds.filter((personId) => state.personKinds[personId] === kind);
  const labelOf = (personId: string): string => {
    const person = membersById.get(personId);
    return person === undefined ? state.personLabels[personId] ?? personId : personLabel(dictionary, person);
  };

  return (
    <Autocomplete
      multiple
      size="small"
      sx={{ minWidth: 200 }}
      options={options}
      filterOptions={limitedOptions}
      {...autocompleteText}
      getOptionLabel={labelOf}
      renderOption={(props, personId) => {
        const { key, ...optionProps } = props;
        return (
          <li key={key} {...optionProps}>
            {labelWithCount(labelOf(personId), membersById.get(personId)?.count ?? 0)}
          </li>
        );
      }}
      value={selected}
      onChange={(_event, next) => {
        for (const personId of next) {
          if (!selected.includes(personId)) {
            dispatch({ type: 'addPerson', personId, displayName: labelOf(personId), kind });
          }
        }
        for (const personId of selected) if (!next.includes(personId)) dispatch({ type: 'removePerson', personId });
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder={label}
          slotProps={{ ...params.slotProps, inputLabel: { shrink: true } }}
          data-testid={testId}
        />
      )}
    />
  );
};

const FilterBarView = ({
  state,
  dispatch,
  dateFieldsRevision,
  onResetDateFields,
  onClearFilters,
  facets,
  chipLabels,
  groupBy,
  onGroupByChange,
  canGroupByFolder,
  sort,
  onSortChange,
  hasQuery,
  media,
  onMediaChange,
  mediaTotals,
  hideUnavailable,
  onHideUnavailableChange,
  hiddenActive,
  hiddenCount,
  onHiddenChange,
}: FilterBarProps) => {
  const dictionary = useDictionary();
  const autocompleteText = useAutocompleteText();
  const [placeInput, setPlaceInput] = useState(state.place ?? '');

  useEffect(() => {
    if (placeInput === (state.place ?? '')) return undefined;
    const handle = window.setTimeout(
      () => dispatch({ type: 'setPlace', place: placeInput.trim().length === 0 ? null : placeInput }),
      PLACE_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(handle);
  }, [placeInput, state.place, dispatch]);

  useEffect(() => {
    if (state.place === null) setPlaceInput('');
  }, [state.place]);

  const thisYear = new Date().getFullYear();
  const presets = useMemo(() => [
    { value: String(thisYear), label: dictionary.library.filterDatePresetThisYear },
    { value: String(thisYear - 1), label: dictionary.library.filterDatePresetLastYear },
    ...facets.years
      .filter((year) => year.year !== String(thisYear) && year.year !== String(thisYear - 1))
      .map((year) => ({ value: year.year, label: labelWithCount(year.year, year.count) })),
  ], [facets.years, thisYear, dictionary.library.filterDatePresetThisYear, dictionary.library.filterDatePresetLastYear]);

  const tagOptions = useMemo(() => facets.tags.map((tag) => tag.name), [facets.tags]);
  const tagCounts = useMemo(() => new Map(facets.tags.map((tag) => [tag.name, tag.count])), [facets.tags]);
  const hasPets = facets.people.some((person) => person.kind === 'pet')
    || state.personIds.some((personId) => state.personKinds[personId] === 'pet');
  const placeOptions = useMemo(() => facets.places.map((place) => place.name), [facets.places]);
  const placeCounts = useMemo(() => new Map(facets.places.map((place) => [place.name, place.count])), [facets.places]);
  const offeredFolders = useMemo(
    () => offeredLibraryFolders(facets.folders, {
      media,
      selectedFolderId: state.folderId,
      hiddenActive,
    }),
    [facets.folders, media, state.folderId, hiddenActive],
  );
  const folderLabels = useMemo(() => folderOptionLabels(offeredFolders), [offeredFolders]);
  const folderOptions = useMemo(() => {
    const options = offeredFolders.map((folder) => folder.folderId);
    if (state.folderId !== null && !options.includes(state.folderId)) {
      options.push(state.folderId);
    }
    return options;
  }, [offeredFolders, state.folderId]);
  const foldersById = useMemo(
    () => new Map(facets.folders.map((folder) => [folder.folderId, folder])),
    [facets.folders],
  );
  const labelOfFolder = useCallback(
    (folderId: string): string =>
      folderLabels.get(folderId) ?? (folderId === state.folderId && state.folderLabel !== null ? state.folderLabel : folderId),
    [folderLabels, state.folderId, state.folderLabel],
  );
  const resolvedChipLabels = useMemo<LibraryFilterChipLabels>(() => ({
    ...chipLabels,
    folderDisplayName: chipLabels.folderDisplayName ?? ((folderId: string) => folderLabels.get(folderId) ?? null),
  }), [chipLabels, folderLabels]);
  const chips = libraryFilterChips(state, resolvedChipLabels);
  const activePreset = state.from === null && state.to === null
    ? ''
    : presets.find((entry) => state.from === `${entry.value}-01-01` && state.to === `${entry.value}-12-31`)?.value
      ?? CUSTOM_DATE_PRESET;

  const applyPreset = (year: string) => {
    if (year === CUSTOM_DATE_PRESET) return;
    onResetDateFields();
    if (year.length === 0) {
      dispatch({ type: 'setDateRange', from: null, to: null });
      return;
    }
    dispatch({ type: 'setDateRange', from: `${year}-01-01`, to: `${year}-12-31` });
  };

  return (
    <Stack spacing={1} data-testid="library-filter-bar">
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1.75 }}>
        <Autocomplete
          multiple
          size="small"
          sx={{ minWidth: 200 }}
          options={tagOptions}
          filterOptions={limitedOptions}
          {...autocompleteText}
          getOptionLabel={(tag) => tag}
          renderOption={(props, tag) => {
            const { key, ...optionProps } = props;
            return <li key={key} {...optionProps}>{labelWithCount(tag, tagCounts.get(tag) ?? 0)}</li>;
          }}
          value={state.tags}
          onChange={(_event, next) => {
            for (const tag of next) if (!state.tags.includes(tag)) dispatch({ type: 'addTag', tag });
            for (const tag of state.tags) if (!next.includes(tag)) dispatch({ type: 'removeTag', tag });
          }}
          renderInput={(params) => (
            <TextField
              {...params}
              label={dictionary.library.filterTags}
              placeholder={dictionary.library.filterTags}
              slotProps={{ ...params.slotProps, inputLabel: { shrink: true } }}
              data-testid="library-filter-tags"
            />
          )}
        />
        <SubjectFilterField
          kind="face"
          label={dictionary.library.filterPeople}
          testId="library-filter-people"
          state={state}
          dispatch={dispatch}
          people={facets.people}
        />
        {hasPets ? (
          <SubjectFilterField
            kind="pet"
            label={dictionary.pets.title}
            testId="library-filter-pets"
            state={state}
            dispatch={dispatch}
            people={facets.people}
          />
        ) : null}
        <Autocomplete
          freeSolo
          size="small"
          sx={{ minWidth: 200 }}
          options={placeOptions}
          filterOptions={limitedOptions}
          {...autocompleteText}
          renderOption={(props, name) => {
            const { key, ...optionProps } = props;
            return <li key={key} {...optionProps}>{labelWithCount(name, placeCounts.get(name) ?? 0)}</li>;
          }}
          inputValue={placeInput}
          onInputChange={(_event, next) => setPlaceInput(next)}
          renderInput={(params) => (
            <TextField
              {...params}
              label={dictionary.library.filterPlace}
              placeholder={dictionary.library.filterPlace}
              slotProps={{ ...params.slotProps, inputLabel: { shrink: true } }}
              data-testid="library-filter-place"
            />
          )}
        />
        <Autocomplete
          size="small"
          sx={{ minWidth: 200 }}
          options={folderOptions}
          filterOptions={limitedOptions}
          {...autocompleteText}
          getOptionLabel={labelOfFolder}
          renderOption={(props, folderId) => {
            const { key, ...optionProps } = props;
            const folder = foldersById.get(folderId);
            return <li key={key} {...optionProps}>{labelWithCount(labelOfFolder(folderId), folder?.count ?? 0)}</li>;
          }}
          value={state.folderId}
          onChange={(_event, next) => {
            dispatch({ type: 'setFolder', folderId: next, displayName: next === null ? null : labelOfFolder(next) });
          }}
          renderInput={(params) => (
            <TextField
              {...params}
              label={dictionary.library.filterFolder}
              placeholder={dictionary.library.filterFolder}
              slotProps={{ ...params.slotProps, inputLabel: { shrink: true } }}
              data-testid="library-filter-folder"
            />
          )}
        />
        <LibraryDateField
          label={dictionary.library.filterFrom}
          value={state.from}
          onChange={(from) => dispatch({ type: 'setDateRange', from, to: state.to })}
          dictionary={dictionary}
          resetRevision={dateFieldsRevision}
          testId="library-filter-from"
        />
        <LibraryDateField
          label={dictionary.library.filterTo}
          value={state.to}
          onChange={(to) => dispatch({ type: 'setDateRange', from: state.from, to })}
          dictionary={dictionary}
          resetRevision={dateFieldsRevision}
          testId="library-filter-to"
        />
        <TextField
          size="small"
          select
          label={dictionary.library.filterDatePreset}
          value={activePreset}
          onChange={(event) => applyPreset(event.target.value)}
          data-testid="library-filter-date-preset"
          sx={{ minWidth: 150 }}
        >
          <MenuItem value="">{dictionary.library.filterDatePresetAny}</MenuItem>
          {presets.map((entry) => (
            <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>
          ))}
          {activePreset === CUSTOM_DATE_PRESET ? (
            <MenuItem value={CUSTOM_DATE_PRESET}>{dictionary.library.filterDatePresetCustom}</MenuItem>
          ) : null}
        </TextField>
        <TextField
          size="small"
          select
          label={dictionary.library.filterHasGps}
          value={state.hasGps === null ? 'any' : state.hasGps ? 'with' : 'without'}
          onChange={(event) => {
            const value = event.target.value;
            dispatch({ type: 'setHasGps', hasGps: value === 'any' ? null : value === 'with' });
          }}
          data-testid="library-filter-has-gps"
          sx={{ minWidth: 140 }}
        >
          <MenuItem value="any">{dictionary.library.filterHasGpsAny}</MenuItem>
          <MenuItem value="with">{dictionary.library.filterHasGpsWith}</MenuItem>
          <MenuItem value="without">{dictionary.library.filterHasGpsWithout}</MenuItem>
        </TextField>
      </Stack>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        {chips.map((chip) => (
          <Chip
            key={chip.id}
            label={chip.label}
            size="small"
            data-testid={`library-chip-${chip.id}`}
            onDelete={() => {
              if (chip.remove.type === 'setDateRange') onResetDateFields();
              dispatch(chip.remove);
            }}
          />
        ))}
        {libraryFilterIsEmpty(state) ? null : (
          <Button
            size="small"
            variant="outlined"
            onClick={onClearFilters}
            data-testid="library-filter-clear-all"
          >
            {dictionary.library.filterClearAll}
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Tooltip title={dictionary.library.hideUnavailableTooltip}>
          <ToggleButton
            size="small"
            value="hideUnavailable"
            selected={hideUnavailable}
            onChange={() => onHideUnavailableChange(!hideUnavailable)}
            data-testid="library-hide-unavailable"
          >
            {dictionary.library.hideUnavailable}
          </ToggleButton>
        </Tooltip>
        <ToggleButton
          size="small"
          value="hidden"
          selected={hiddenActive}
          onChange={() => onHiddenChange(!hiddenActive)}
          data-testid="library-hidden-filter"
        >
          {labelWithCount(dictionary.library.hiddenFilter, hiddenCount)}
        </ToggleButton>
        <MediaFilterToggle
          value={media}
          counts={mediaTotals}
          onChange={onMediaChange}
          groupTestId="library-media-filter"
          optionTestIdPrefix="library-media"
        />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }} data-testid="library-arrangement-cluster">
        <ToggleButtonGroup
          size="small"
          exclusive
          value={groupBy}
          onChange={(_event, next: LibraryGroupBy | null) => { if (next !== null) onGroupByChange(next); }}
          data-testid="library-group-by"
        >
          <ToggleButton value="date" data-testid="library-group-by-date">{dictionary.library.groupByDate}</ToggleButton>
          <Tooltip title={canGroupByFolder ? '' : dictionary.library.groupByFolderUnavailableTooltip}>
            <span>
              <ToggleButton value="folder" data-testid="library-group-by-folder" disabled={!canGroupByFolder}>
                {dictionary.library.groupByFolder}
              </ToggleButton>
            </span>
          </Tooltip>
        </ToggleButtonGroup>
        <Tooltip title={hasQuery && media === 'all' ? dictionary.library.sortRelevanceUnavailableTooltip : ''}>
          <TextField
            size="small"
            select
            label={dictionary.library.sortLabel}
            value={sort}
            onChange={(event) => { if (isLibrarySort(event.target.value)) onSortChange(event.target.value); }}
            data-testid="library-sort"
            sx={{ minWidth: 150 }}
          >
            <MenuItem value="captured_desc">{dictionary.library.sortCapturedDesc}</MenuItem>
            <MenuItem value="captured_asc">{dictionary.library.sortCapturedAsc}</MenuItem>
            <MenuItem value="name_asc">{dictionary.library.sortNameAsc}</MenuItem>
            {hasQuery && media !== 'all' ? <MenuItem value="relevance">{dictionary.library.sortRelevance}</MenuItem> : null}
          </TextField>
        </Tooltip>
        </Box>
      </Stack>
    </Stack>
  );
};

export const FilterBar = memo(FilterBarView);
