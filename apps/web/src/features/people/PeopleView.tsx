import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  Menu,
  MenuItem,
  Radio,
  RadioGroup,
  Snackbar,
  TextField,
  Typography,
} from '@mui/material';

import { ApiError, invalidateLibraryVisibilityConsumers, isTerminalJobStatus } from '@core/client/index.js';
import { libraryTrashSummaryOfDetails } from '@core/contract/index.js';
import type { SubjectKind } from '@core/domain/index.js';

import { actions } from '../../api.js';
import { CardGridSkeleton } from '../../components/ui/CardGridSkeleton.js';
import { ConfirmDialog } from '../../components/ui/dialogs/ConfirmDialog.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { MoreVertIcon } from '../../components/ui/icons.js';
import { MediaFilterToggle } from '../../components/ui/MediaFilterToggle.js';
import { NoticePanel } from '../../components/ui/NoticePanel.js';
import { PageHeader } from '../../components/ui/PageHeader.js';
import { PlaceholderTile } from '../../components/ui/PlaceholderTile.js';
import { TrashConfirmationDialog, type TrashConfirmationCounts, type TrashConfirmationRoot } from '../../components/ui/dialogs/TrashConfirmationDialog.js';
import type { AddLogLine } from '../../components/ui/use-terminal-log.js';
import { type Dictionary } from '../../i18n/dictionary.js';
import { personLabel, subjectCopy } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatAnalyzerError } from '../../lib/analyzer-error-message.js';
import { mediaUrl } from '../../lib/media-url.js';
import { pollJobUntilTerminal, sleep } from '../../lib/poll-job.js';
import { useGuardedCallback, useMountGuard } from '../../components/ui/use-mount-guard.js';
import { readStorageItem, writeStorageItem } from '../../lib/persistent-storage.js';
import {
  MIN_OBSERVATIONS_DEFAULT,
  defaultMergeTarget,
  isPeopleMinObservations,
  mergeNameChoices,
  mergePlanFor,
  parseSubjectKindChoice,
  peopleForMedium,
  peopleMediaCounts,
  personCountForMedium,
  personFileCountLabel,
  resolveSubjectKind,
  sortPeople,
  type PeopleMedia,
  type PeopleMinObservations,
  type PeopleSort,
} from './core/index.js';
import { PairReview } from './PairReview.js';
import { PeopleHeaderActions } from './PeopleHeaderActions.js';
import { PeopleGrid } from './PeopleGrid.js';
import { PetIndexActions } from './PetIndexActions.js';
import { SubjectKindSwitch, type SubjectCounts } from './SubjectKindSwitch.js';
import { type FacePerson, type FacesReclusterReport, usePeople } from './use-people.js';
import { usePeoplePairs } from './use-people-pairs.js';
import { useSubjectEnabled } from './use-subject-index.js';

export interface PersonMediaRequest {
  kind: SubjectKind;
  personId: string;
  label: string;
  media: PeopleMedia;
  fileCountLabel?: string;
  observationCountLabel?: string;
  onClose: () => void;
}

export interface PeopleViewProps {
  active: boolean;
  folder: string | null;
  addLine: AddLogLine;
  onOpenSettings: () => void;
  onOpenInCollection: (personId: string, label: string, media: PeopleMedia, kind: SubjectKind) => void;
  renderPersonMedia?: ((request: PersonMediaRequest) => ReactNode) | undefined;
  lockReason?: string | undefined;
  intervalMs?: number;
}

interface RenameState {
  person: FacePerson;
  value: string;
}

interface PersonLibraryAction {
  kind: 'hide' | 'trash';
  personId: string;
  name: string;
  skipSharedWithOtherPeople: boolean;
}

const messageOf = (error: unknown): string => {
  if (error instanceof ApiError) return error.appError.message;
  if (error instanceof Error) return error.message;
  return String(error);
};

const SUBJECT_KIND_KEY = 'avc.people.kind';
const SORT_KEYS: Record<SubjectKind, string> = { face: 'avc.people.sort', pet: 'avc.pets.sort' };
const MIN_OBSERVATIONS_KEYS: Record<SubjectKind, string> = {
  face: 'avc.people.minObservations',
  pet: 'avc.pets.minObservations',
};

const isPeopleSort = (value: string | null): value is PeopleSort => value === 'frequent' || value === 'order';

const readSort = (kind: SubjectKind): PeopleSort => {
  const raw = readStorageItem('local', SORT_KEYS[kind]);
  return isPeopleSort(raw) ? raw : 'frequent';
};

const readMinObservations = (kind: SubjectKind): PeopleMinObservations => {
  const parsed = Number(readStorageItem('local', MIN_OBSERVATIONS_KEYS[kind]));
  return Number.isInteger(parsed) && isPeopleMinObservations(parsed) ? parsed : MIN_OBSERVATIONS_DEFAULT[kind];
};

const peopleObservationTotal = (people: readonly FacePerson[]): number =>
  people.reduce((total, person) => total + person.observationCount, 0);

export const PeopleView = ({ active, ...props }: PeopleViewProps) => {
  const [choice, setChoice] = useState(() => parseSubjectKindChoice(readStorageItem('local', SUBJECT_KIND_KEY)));
  const facesEnabled = useSubjectEnabled({ kind: 'face', active });
  const petsStatus = useQuery({ ...actions.petsStatus, enabled: active });
  const petsAvailable = petsStatus.data !== undefined && (petsStatus.data.enabled || petsStatus.data.petCount > 0);
  const kind = resolveSubjectKind({ choice, facesEnabled: facesEnabled !== false, petsAvailable });
  const people = useQuery({ ...actions.facesPeople, enabled: active && petsAvailable && facesEnabled === true });
  const pets = useQuery({ ...actions.petsPeople, enabled: active && petsAvailable });
  const switcher: SubjectSwitcher | null = petsAvailable
    ? {
        counts: {
          face: facesEnabled === true ? people.data?.people.length ?? null : null,
          pet: pets.data?.people.length ?? null,
        },
        onChange: (next) => {
          const nextChoice = { kind: next, facesEnabled: facesEnabled === true };
          setChoice(nextChoice);
          writeStorageItem('local', SUBJECT_KIND_KEY, JSON.stringify(nextChoice));
        },
      }
    : null;
  const undecided = petsStatus.isLoading && (facesEnabled === false || choice?.kind === 'pet');

  return (
    <>
      <SubjectView {...props} kind="face" active={active && kind === 'face'} undecided={undecided} switcher={switcher} />
      {petsAvailable
        ? <SubjectView {...props} kind="pet" active={active && kind === 'pet'} undecided={false} switcher={switcher} />
        : null}
    </>
  );
};

interface SubjectSwitcher {
  counts: SubjectCounts;
  onChange: (kind: SubjectKind) => void;
}

interface SubjectViewProps extends PeopleViewProps {
  kind: SubjectKind;
  undecided: boolean;
  switcher: SubjectSwitcher | null;
}

const SubjectView = ({
  kind,
  undecided,
  switcher,
  active,
  folder,
  addLine,
  onOpenSettings,
  onOpenInCollection,
  renderPersonMedia,
  lockReason,
  intervalMs,
}: SubjectViewProps) => {
  const dictionary = useDictionary();
  const copy = useMemo(() => subjectCopy(dictionary, kind), [dictionary, kind]);
  const sharedCopy = switcher === null ? copy : dictionary.pets;
  const focusOnMount = useCallback((node: HTMLInputElement | null) => node?.focus(), []);
  const queryClient = useQueryClient();
  const guard = useMountGuard();
  const log = useGuardedCallback(guard, addLine);
  const people = usePeople({ kind, active, folder, addLine, ...(intervalMs === undefined ? {} : { intervalMs }) });
  const pairs = usePeoplePairs({ kind, enabled: active && (kind === 'pet' || people.enabled === true) });
  const mutationsBlocked = lockReason !== undefined;
  const [rename, setRename] = useState<RenameState | null>(null);
  const [forgetTarget, setForgetTarget] = useState<FacePerson | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [chosenNamePersonId, setChosenNamePersonId] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [reclusterOpen, setReclusterOpen] = useState(false);
  const [regroupOpen, setRegroupOpen] = useState(false);
  const [media, setMedia] = useState<PeopleMedia>('all');
  const [sort, setSortState] = useState<PeopleSort>(() => readSort(kind));
  const [minObservations, setMinObservationsState] = useState<PeopleMinObservations>(() => readMinObservations(kind));
  const [foldedOpen, setFoldedOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [openPerson, setOpenPerson] = useState<{ personId: string; label: string } | null>(null);
  const [libraryAction, setLibraryAction] = useState<PersonLibraryAction | null>(null);
  const [trashChecked, setTrashChecked] = useState(false);
  const [libraryActionError, setLibraryActionError] = useState<string | null>(null);
  const hideMutation = useMutation(actions.libraryHide);
  const trashMutation = useMutation(actions.libraryTrash);
  const setSort = (next: PeopleSort) => {
    setSortState(next);
    writeStorageItem('local', SORT_KEYS[kind], next);
  };
  const setMinObservations = (next: PeopleMinObservations) => {
    setMinObservationsState(next);
    setFoldedOpen(false);
    writeStorageItem('local', MIN_OBSERVATIONS_KEYS[kind], String(next));
  };

  const selectedIds: ReadonlySet<string> = useMemo(() => new Set(people.selectedPersonIds), [people.selectedPersonIds]);
  const renamePerson = useCallback((person: FacePerson) => {
    setRename({ person, value: personLabel(dictionary, person) });
  }, [dictionary]);
  const openPersonCollection = useCallback((person: FacePerson) => {
    onOpenInCollection(person.personId, personLabel(dictionary, person), media, kind);
  }, [dictionary, kind, media, onOpenInCollection]);
  const previewPerson = useCallback((person: FacePerson) => {
    setOpenPerson({ personId: person.personId, label: personLabel(dictionary, person) });
  }, [dictionary]);
  const hidePersonFiles = useCallback((person: FacePerson) => {
    setLibraryAction({ kind: 'hide', personId: person.personId, name: personLabel(dictionary, person), skipSharedWithOtherPeople: false });
  }, [dictionary]);
  const trashPersonFiles = useCallback((person: FacePerson) => {
    setTrashChecked(false);
    setLibraryAction({ kind: 'trash', personId: person.personId, name: personLabel(dictionary, person), skipSharedWithOtherPeople: true });
  }, [dictionary]);

  const peopleById = useMemo(
    () => new Map(people.people.map((person) => [person.personId, person])),
    [people.people],
  );
  const mediaCounts = useMemo(() => peopleMediaCounts(people.people), [people.people]);
  const visiblePeople = useMemo(() => sortPeople(peopleForMedium(people.people, media), sort, media), [people.people, media, sort]);
  const foldedPeople = useMemo(
    () => visiblePeople.filter((person) => person.displayName === null && person.observationCount < minObservations),
    [minObservations, visiblePeople],
  );
  const primaryPeople = useMemo(
    () => visiblePeople.filter((person) => person.displayName !== null || person.observationCount >= minObservations),
    [minObservations, visiblePeople],
  );
  const gridPeople = foldedOpen ? foldedPeople : primaryPeople;
  const foldedObservationCount = peopleObservationTotal(foldedPeople);
  const openPersonEntry = openPerson === null ? null : peopleById.get(openPerson.personId) ?? null;
  const reclusterConfirmLabel = people.reclusterDryRunReport !== null && people.reclusterDryRunReport.namesDropped.length > 0
    ? copy.reclusterConfirmWithNames(people.reclusterDryRunReport.namesDropped.length)
    : copy.reclusterConfirm;
  const selected = people.selectedPersonIds
    .map((personId) => peopleById.get(personId))
    .filter((person): person is FacePerson => person !== undefined);
  const nameChoices = mergeNameChoices(selected);
  const defaultTargetId = defaultMergeTarget(selected)?.personId ?? null;
  const mergeTargetId = mergeOpen ? chosenNamePersonId ?? defaultTargetId : defaultTargetId;
  const mergePlan = mergeTargetId === null ? null : mergePlanFor(selected, mergeTargetId);
  const canMerge = defaultTargetId !== null && mergePlanFor(selected, defaultTargetId) !== null;
  const libraryActionScope = libraryAction === null
    ? { kind: 'person' as const, personId: 'preview-placeholder', skipSharedWithOtherPeople: false }
    : {
      kind: 'person' as const,
      personId: libraryAction.personId,
      skipSharedWithOtherPeople: libraryAction.skipSharedWithOtherPeople,
    };
  const libraryActionSharedScope = libraryAction === null
    ? libraryActionScope
    : { kind: 'person' as const, personId: libraryAction.personId, skipSharedWithOtherPeople: false };
  const libraryActionPreview = useQuery({
    ...actions.librarySelectionPreview({ scope: libraryActionScope }),
    enabled: active && libraryAction !== null,
  });
  const libraryActionSharedPreview = useQuery({
    ...actions.librarySelectionPreview({ scope: libraryActionSharedScope }),
    enabled: active && libraryAction !== null,
  });
  const libraryActionCounts: TrashConfirmationCounts | null = libraryActionPreview.data === undefined ? null : {
    total: libraryActionPreview.data.total,
    videoCount: libraryActionPreview.data.videoCount,
    photoCount: libraryActionPreview.data.photoCount,
    hiddenCount: libraryActionPreview.data.hiddenCount,
    sharedWithOtherPeople: libraryActionPreview.data.sharedWithOtherPeople,
  };
  const libraryActionRoots: TrashConfirmationRoot[] = libraryActionPreview.data?.roots ?? [];
  const libraryActionPending = libraryActionPreview.isLoading || libraryActionPreview.isFetching
    || libraryActionSharedPreview.isLoading || libraryActionSharedPreview.isFetching;
  const personSummary = libraryAction === null || libraryActionSharedPreview.data === undefined
    ? ''
    : sharedCopy.personSelectionSummary(
      libraryActionSharedPreview.data.total,
      libraryActionSharedPreview.data.sharedWithOtherPeople,
    );
  const personActionSummary = libraryAction === null || libraryActionPreview.data === undefined
    ? ''
    : libraryAction.kind === 'trash'
      ? copy.personTrashActionSummary(libraryActionPreview.data.total)
      : copy.personHideActionSummary(libraryActionPreview.data.total);
  const closeLibraryAction = (): void => {
    setLibraryAction(null);
    setTrashChecked(false);
    setLibraryActionError(null);
  };
  const skipSharedControl = libraryAction === null ? null : (
    <FormControlLabel
      data-testid="people-library-skip-shared"
      control={(
        <Checkbox
          checked={libraryAction.skipSharedWithOtherPeople}
          onChange={(event) => setLibraryAction({
            ...libraryAction,
            skipSharedWithOtherPeople: event.target.checked,
          })}
        />
      )}
      label={sharedCopy.skipSharedWithOtherPeople}
    />
  );
  const runPersonHide = (): void => {
    if (libraryAction === null) return;
    void (async () => {
      try {
        await hideMutation.mutateAsync({ scope: libraryActionScope });
        if (!guard.isMounted()) return;
        log(copy.hiddenPersonFilesLog(libraryAction.name), 'success');
        await invalidateLibraryVisibilityConsumers(queryClient);
        closeLibraryAction();
      } catch (error) {
        if (guard.isMounted()) setLibraryActionError(`${copy.hidePersonFilesFailedLog}: ${messageOf(error)}`);
      }
    })();
  };
  const runPersonTrash = (): void => {
    if (libraryAction === null) return;
    void (async () => {
      try {
        const output = await trashMutation.mutateAsync({ scope: libraryActionScope, confirm: true, dryRun: false });
        if (output.kind === 'job') {
          const final = await pollJobUntilTerminal(output.jobId, {
            intervalMs: intervalMs ?? 1000,
            delay: sleep,
            fetchJob: (jobId) => queryClient.fetchQuery(actions.job({ jobId })),
            isTerminal: (snapshot) => isTerminalJobStatus(snapshot.status),
            shouldStop: () => !guard.isMounted(),
            signal: guard.signal(),
          });
          if (final.status !== 'completed') {
            throw new ApiError(final.error ?? { code: 'internal', message: copy.trashPersonFilesFailedLog });
          }
        }
        if (!guard.isMounted()) return;
        log(copy.trashPersonFilesLog(libraryAction.name), 'success');
        closeLibraryAction();
      } catch (error) {
        if (!guard.isMounted()) return;
        const summary = error instanceof ApiError ? libraryTrashSummaryOfDetails(error.appError.details) : null;
        setLibraryActionError(summary === null
          ? `${copy.trashPersonFilesFailedLog}: ${messageOf(error)}`
          : `${copy.trashPersonFilesFailedLog}: ${dictionary.library.trashIncompleteCounts(summary.filesTrashed, summary.filesFailed, summary.filesNotAttempted)}`);
      } finally {
        if (guard.isMounted()) await invalidateLibraryVisibilityConsumers(queryClient);
      }
    })();
  };

  const visibleSelectedCount = selected.filter(
    (person) => gridPeople.some((visible) => visible.personId === person.personId),
  ).length;
  const hiddenSelectedCount = selected.length - visibleSelectedCount;
  const snackbarError = people.mutationError ?? people.indexError;
  const hasCachedPeople = people.people.length > 0;
  const initialError = people.error !== null && !hasCachedPeople
    ? formatAnalyzerError(people.error, dictionary.errors)
    : null;
  const refreshError = people.error !== null && hasCachedPeople
    ? formatAnalyzerError(people.error, dictionary.errors)
    : null;
  const mediumEmpty = hasCachedPeople && gridPeople.length === 0 && !foldedOpen && media !== 'all';

  const headerActions = (
    <PeopleHeaderActions
      kind={kind}
      minObservations={minObservations}
      onMinObservationsChange={setMinObservations}
      sort={sort}
      onSortChange={setSort}
      mergeDisabled={!canMerge || people.isBusy || mutationsBlocked}
      mergeHintVisible={selected.length === 1}
      onMerge={() => {
        people.clearMergeError();
        setChosenNamePersonId(null);
        setMergeOpen(true);
      }}
      pairPending={pairs.pending}
      pairLimit={pairs.limit}
      pairDisabled={people.isBusy || mutationsBlocked}
      onOpenPairReview={() => {
        setFoldedOpen(false);
        setReviewOpen(true);
        pairs.openSession();
      }}
      lockReason={lockReason}
    />
  );

  const headerScope = reviewOpen
    ? copy.pairReviewScope
    : foldedOpen
      ? copy.otherPeopleScope
      : copy.subtitle;

  const petReason = lockReason
    ?? (people.enabled === false ? dictionary.pets.indexFacesFacesOff : undefined)
    ?? (people.artifactsReady === false ? dictionary.pets.indexNoPack : undefined);
  const petActionsDisabled = people.enabled !== true
    || people.artifactsReady !== true
    || mutationsBlocked
    || people.isBusy
    || people.jobRunning;
  const regroupCanDropNames = people.people.some((person) => person.displayName !== null)
    || people.storedPeople > people.people.length;
  const gridActionsAvailable = kind === 'pet' ? hasCachedPeople : people.enabled === true;
  const openSettingsButton = (
    <Button variant="contained" onClick={onOpenSettings}>{dictionary.common.openSettings}</Button>
  );
  const switcherRow = switcher === null || reviewOpen ? null : (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
      <SubjectKindSwitch
        value={kind}
        counts={switcher.counts}
        onChange={(next) => {
          people.clearSelected();
          setFoldedOpen(false);
          switcher.onChange(next);
        }}
      />
      {kind === 'face' ? null : (
        <PetIndexActions
          indexDisabled={petActionsDisabled || folder === null}
          regroupDisabled={petActionsDisabled || people.observations === 0}
          indexReason={petReason ?? (folder === null ? dictionary.pets.indexNoFolder : undefined)}
          regroupReason={petReason}
          onIndex={people.index}
          onRegroup={() => {
            if (regroupCanDropNames) setRegroupOpen(true);
            else people.confirmRecluster();
          }}
        />
      )}
    </Box>
  );
  const nothingStored = people.observations === 0 && people.people.length === 0;
  const modelsBanner = people.artifactsReady !== false ? null : (
    <Alert
      severity="info"
      data-testid="people-models-banner"
      action={kind === 'pet' ? (
        <Button size="small" color="inherit" onClick={onOpenSettings}>{dictionary.common.openSettings}</Button>
      ) : (
        <Button
          size="small"
          color="inherit"
          onClick={people.installArtifacts}
          disabled={people.isBusy}
          data-testid="people-install-models"
        >
          {copy.installModels}
        </Button>
      )}
    >
      {copy.modelsMissingBanner}
    </Alert>
  );
  const offBanner = kind === 'face' || people.enabled !== false ? null : (
    <Alert
      severity="info"
      data-testid="people-off-banner"
      action={<Button size="small" color="inherit" onClick={onOpenSettings}>{dictionary.common.openSettings}</Button>}
    >
      {dictionary.pets.offBanner}
    </Alert>
  );

  const selectionBar = selected.length === 0 || reviewOpen ? null : (
    <Box
      data-testid="people-selection-bar"
      sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
    >
      <Typography variant="subtitle2" data-testid="people-selection-count">
        {copy.selectionCount(selected.length)}
      </Typography>
      {hiddenSelectedCount === 0 ? null : (
        <Typography variant="caption" data-testid="people-selection-hidden-count">
          {copy.hiddenSelectionCount(hiddenSelectedCount)}
        </Typography>
      )}
      <Button
        size="small"
        variant="outlined"
        onClick={people.clearSelected}
        data-testid="people-clear-selection"
      >
        {copy.clearSelection}
      </Button>
    </Box>
  );

  if (!active) return null;

  return (
    <Box
      sx={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}
      data-testid="people-pairs-query"
      data-query-status={pairs.status}
      data-fetch-status={pairs.fetchStatus}
      data-pending={pairs.status === 'success' && pairs.fetchStatus === 'idle' ? pairs.pending : undefined}
    >
      <PageHeader
        testId="people-header"
        title={copy.title}
        subtitle={(
          <Box component="span" data-testid={foldedOpen || reviewOpen ? 'people-scope' : undefined}>
            {headerScope}
          </Box>
        )}
        {...(!gridActionsAvailable || reviewOpen ? {} : { actions: headerActions })}
      >
        {switcherRow === null ? selectionBar : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {switcherRow}
            {selectionBar}
          </Box>
        )}
      </PageHeader>

      <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, p: 3, gap: 2.5 }}>
      {refreshError === null ? null : (
        <NoticePanel testId="people-refresh-error" message={refreshError} />
      )}
      {people.activeJobLabel === null ? null : (
        <NoticePanel
          testId="people-active-job"
          message={people.activeJobLabel}
          {...(kind === 'face' || people.jobProgress === null ? {} : {
            progress: {
              ...people.jobProgress,
              label: dictionary.pets.fileProgress(people.jobProgress.current, people.jobProgress.total),
            },
          })}
        />
      )}
      {mutationsBlocked && lockReason !== undefined ? (
        <NoticePanel testId="people-read-only" message={lockReason} />
      ) : null}

      {people.isLoading || undecided ? (
        <CardGridSkeleton testId="people-loading" label={copy.loadingPeople} />
      ) : initialError !== null ? (
        <EmptyState
          testId="people-error-state"
          title={copy.loadFailedTitle}
          body={initialError}
          action={(
            <Button variant="outlined" onClick={people.refresh} data-testid="people-retry">
              {dictionary.common.retry}
            </Button>
          )}
        />
      ) : kind === 'face' && people.enabled === false ? (
        <EmptyState
          title={copy.localFaceGroupingOffTitle}
          body={copy.localFaceGroupingOffBody}
          action={openSettingsButton}
          testId="people-disabled-state"
        />
      ) : people.artifactsReady === false && nothingStored ? (
        <EmptyState
          title={copy.modelsMissingTitle}
          body={copy.modelsMissingBody}
          action={kind === 'pet' ? openSettingsButton : (
            <Button
              variant="contained"
              onClick={people.installArtifacts}
              disabled={people.isBusy}
              data-testid="people-install-models"
            >
              {copy.installModels}
            </Button>
          )}
          testId="people-no-models-state"
        />
      ) : kind === 'pet' && !hasCachedPeople && people.filesProcessed > 0 ? (
        <EmptyState
          title={dictionary.pets.nothingFoundTitle}
          body={dictionary.pets.nothingFoundBody}
          action={null}
          testId="people-nothing-found-state"
        />
      ) : nothingStored ? (
        <EmptyState
          title={copy.noFaceGroupingsTitle}
          body={kind === 'pet' && folder !== null ? dictionary.pets.indexOpenFolder : copy.runIndexingInAnalysis}
          action={null}
          testId="people-empty-state"
        />
      ) : reviewOpen ? (
        <>
          {offBanner}
          {modelsBanner}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Button
              variant="outlined"
              size="small"
              onClick={() => setReviewOpen(false)}
              data-testid="people-back-main"
            >
              {copy.backToMainPeople}
            </Button>
          </Box>
          <PairReview
            kind={kind}
            state={pairs}
            disabled={people.isBusy || mutationsBlocked}
            lockReason={lockReason}
            onBack={() => setReviewOpen(false)}
          />
        </>
      ) : (
        <>
          {offBanner}
          {modelsBanner}
          {foldedOpen ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Button
                variant="outlined"
                size="small"
                onClick={() => setFoldedOpen(false)}
                data-testid="people-back-main"
              >
                {copy.backToMainPeople}
              </Button>
            </Box>
          ) : null}
          <MediaFilterToggle
            value={media}
            counts={mediaCounts}
            onChange={(next) => {
              setMedia(next);
              setFoldedOpen(false);
            }}
            groupTestId="people-media-filter"
            optionTestIdPrefix="people-media"
          />
          {kind === 'face' || foldedOpen || gridPeople.length < 2 || gridPeople.every((person) => person.displayName !== null) ? null : (
            <Typography variant="caption" data-testid="people-groups-hint">{dictionary.pets.groupsHint}</Typography>
          )}
          <PeopleGrid>
            {[...gridPeople.map((person) => {
              const name = personLabel(dictionary, person);
              return (
                <PersonCard
                  key={person.personId}
                  person={person}
                  name={name}
                  media={media}
                  fallbackGlyph={person.displayName === null ? String(person.fallbackIndex + 1) : name.charAt(0)}
                  selected={selectedIds.has(person.personId)}
                  disabled={people.isBusy}
                  mutationsDisabled={mutationsBlocked}
                  lockReason={lockReason}
                  onToggle={people.toggleSelected}
                  onRename={renamePerson}
                  onForget={setForgetTarget}
                  onOpenInCollection={openPersonCollection}
                  onPreviewFiles={previewPerson}
                  onHidePersonFiles={hidePersonFiles}
                  onTrashPersonFiles={trashPersonFiles}
                />
              );
            }), foldedOpen || foldedPeople.length === 0 ? null : (
              <OtherPeopleTile
                copy={copy}
                key="other-people"
                peopleCount={foldedPeople.length}
                observationCount={foldedObservationCount}
                onClick={() => setFoldedOpen(true)}
              />
            )]}
          </PeopleGrid>
          {mediumEmpty ? (
            <EmptyState
              testId="people-media-empty"
              title={copy.mediaEmptyTitle}
              body={copy.mediaEmptyBody}
              action={(
                <Button variant="outlined" onClick={() => setMedia('all')} data-testid="people-media-empty-show-all">
                  {copy.showAllMedia}
                </Button>
              )}
            />
          ) : null}
          {kind === 'pet' ? null : (
            <>
              <Divider />
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }} data-testid="people-danger-area">
                <Typography variant="subtitle2">{copy.dangerArea}</Typography>
                <Typography variant="caption">
                  {copy.dangerBody}
                </Typography>
                <Box>
                  <Button
                    color="error"
                    variant="outlined"
                    size="small"
                    disabled={people.isBusy || mutationsBlocked}
                    title={lockReason}
                    onClick={() => setReclusterOpen(true)}
                    data-testid="people-recluster"
                    sx={{ mr: 1 }}
                  >
                    {copy.recluster}
                  </Button>
                  <Button
                    color="error"
                    variant="outlined"
                    size="small"
                    disabled={people.isBusy || mutationsBlocked}
                    title={lockReason}
                    onClick={() => setPurgeOpen(true)}
                    data-testid="people-purge"
                  >
                    {copy.deleteAllFaceData}
                  </Button>
                </Box>
              </Box>
            </>
          )}
        </>
      )}

      <Dialog open={rename !== null} onClose={() => setRename(null)} fullWidth maxWidth="xs">
        <Box
          component="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (rename === null || rename.value.trim().length === 0) return;
            people.rename(rename.person.personId, rename.value.trim());
            setRename(null);
          }}
        >
          <DialogTitle>{copy.renameGrouping}</DialogTitle>
          <DialogContent>
            <TextField
              inputRef={focusOnMount}
              fullWidth
              size="small"
              label={copy.displayName}
              value={rename?.value ?? ''}
              onChange={(event) => {
                const current = rename;
                if (current !== null) setRename({ ...current, value: event.target.value });
              }}
              slotProps={{ htmlInput: { 'data-testid': 'people-rename-input' } }}
            />
          </DialogContent>
          <DialogActions>
            <Button variant="outlined" type="button" onClick={() => setRename(null)}>{dictionary.common.cancel}</Button>
            <Button
              variant="contained"
              type="submit"
              disabled={rename === null || rename.value.trim().length === 0 || people.isBusy || mutationsBlocked}
              title={lockReason}
              data-testid="people-rename-save"
            >
              {dictionary.common.save}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={mergeOpen} onClose={() => setMergeOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{copy.mergeGroupings}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {mergePlan === null ? null : (
            <>
              <DialogContentText data-testid="people-merge-body">
                {copy.mergeBody(selected.length, personLabel(dictionary, mergePlan.target))}
              </DialogContentText>
              <DialogContentText data-testid="people-merge-selected-names">
                {copy.mergeSelectedNames(
                  selected.map((person) => personLabel(dictionary, person)).join(', '),
                )}
              </DialogContentText>
            </>
          )}
          {nameChoices.length < 2 ? null : (
            <FormControl>
              <FormLabel id="people-merge-name-label">{copy.mergeNameChoice}</FormLabel>
              <RadioGroup
                aria-labelledby="people-merge-name-label"
                value={mergeTargetId ?? ''}
                onChange={(event) => setChosenNamePersonId(event.target.value)}
              >
                {nameChoices.map((person) => (
                  <FormControlLabel
                    key={person.personId}
                    value={person.personId}
                    label={personLabel(dictionary, person)}
                    control={<Radio />}
                  />
                ))}
              </RadioGroup>
            </FormControl>
          )}
          {people.mergeError === null ? null : (
            <Alert severity="error" data-testid="people-merge-error">{people.mergeError}</Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setMergeOpen(false)}>{dictionary.common.cancel}</Button>
          <Button
            color="error"
            variant="contained"
            disabled={mergePlan === null || people.isBusy || mutationsBlocked}
            data-testid="people-merge-confirm"
            onClick={() => {
              if (mergePlan === null) return;
              void people
                .merge({
                  toPersonId: mergePlan.target.personId,
                  fromPersonIds: mergePlan.sources.map((person) => person.personId),
                })
                .then((merged) => {
                  if (merged) setMergeOpen(false);
                });
            }}
          >
            {copy.merge}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={forgetTarget !== null}
        title={copy.deleteFaceGrouping}
        body={copy.deleteFaceGroupingBody}
        confirmLabel={copy.delete}
        testId="people-forget-confirm"
        disabled={mutationsBlocked}
        busy={people.isBusy}
        error={people.mutationError}
        onClose={() => setForgetTarget(null)}
        onConfirm={() => {
          if (forgetTarget === null) return;
          void (async () => {
            if (await people.forget(forgetTarget.personId)) setForgetTarget(null);
          })();
        }}
      />

      <Dialog
        open={reclusterOpen}
        onClose={() => {
          setReclusterOpen(false);
          people.clearReclusterReport();
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>{copy.recluster}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <DialogContentText>{copy.reclusterDryRunBody}</DialogContentText>
          <DialogContentText>{copy.reclusterNamesBody}</DialogContentText>
          {people.reclusterDryRunReport === null ? null : (
            <ReclusterReport report={people.reclusterDryRunReport} dictionary={dictionary} />
          )}
        </DialogContent>
        <DialogActions>
          <Button
            variant="outlined"
            onClick={() => {
              setReclusterOpen(false);
              people.clearReclusterReport();
            }}
          >
            {dictionary.common.cancel}
          </Button>
          <Button
            variant="outlined"
            color="error"
            onClick={people.startReclusterDryRun}
            disabled={people.isBusy || mutationsBlocked}
            data-testid="people-recluster-dry-run"
          >
            {copy.reclusterDryRun}
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={() => {
              people.confirmRecluster();
              setReclusterOpen(false);
            }}
            disabled={people.reclusterDryRunReport === null || people.isBusy || mutationsBlocked}
            data-testid="people-recluster-confirm"
          >
            {reclusterConfirmLabel}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={regroupOpen}
        title={dictionary.pets.regroupTitle}
        body={dictionary.pets.regroupBody}
        confirmLabel={dictionary.pets.recluster}
        testId="people-regroup-confirm"
        disabled={petActionsDisabled}
        onClose={() => setRegroupOpen(false)}
        onConfirm={() => {
          setRegroupOpen(false);
          people.confirmRecluster();
        }}
      />

      <ConfirmDialog
        open={purgeOpen}
        title={copy.deleteAllFaceData}
        body={copy.deleteAllFaceDataBody}
        confirmLabel={copy.deleteAll}
        testId="people-purge-confirm"
        disabled={mutationsBlocked}
        busy={people.isBusy}
        error={people.mutationError}
        onClose={() => setPurgeOpen(false)}
        onConfirm={() => {
          void (async () => {
            if (await people.purge()) setPurgeOpen(false);
          })();
        }}
      />

      <Dialog open={libraryAction?.kind === 'hide'} onClose={closeLibraryAction} fullWidth maxWidth="sm">
        <DialogTitle>
          {libraryAction === null ? copy.hidePersonFiles : copy.personSelectionTitle(libraryAction.name)}
        </DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {libraryActionPending ? (
            <DialogContentText>{dictionary.library.trashDialogLoading}</DialogContentText>
          ) : libraryActionPreview.isError ? (
            <Alert severity="error" data-testid="people-library-action-error">{messageOf(libraryActionPreview.error)}</Alert>
          ) : (
            <>
              <DialogContentText data-testid="people-library-action-summary">{personSummary}</DialogContentText>
              <DialogContentText data-testid="people-library-action-scope">{personActionSummary}</DialogContentText>
            </>
          )}
          {skipSharedControl}
          {libraryActionError === null ? null : (
            <Alert severity="error" data-testid="people-library-action-error">{libraryActionError}</Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={closeLibraryAction}>{dictionary.common.cancel}</Button>
          <Button
            variant="contained"
            disabled={libraryActionCounts === null || hideMutation.isPending}
            onClick={runPersonHide}
            data-testid="people-hide-files-confirm"
          >
            {copy.hidePersonConfirm}
          </Button>
        </DialogActions>
      </Dialog>

      <TrashConfirmationDialog
        open={libraryAction?.kind === 'trash'}
        counts={libraryActionCounts}
        roots={libraryActionRoots}
        loading={libraryActionPending}
        error={libraryActionPreview.isError || libraryActionError !== null
          ? libraryActionError ?? messageOf(libraryActionPreview.error)
          : null}
        checked={trashChecked}
        confirming={trashMutation.isPending}
        personSummary={personSummary}
        personActionSummary={personActionSummary}
        skipSharedControl={skipSharedControl}
        onCheckedChange={setTrashChecked}
        onClose={closeLibraryAction}
        onConfirm={runPersonTrash}
      />

      {openPerson === null || renderPersonMedia === undefined
        ? null
        : renderPersonMedia({
          ...openPerson,
          kind,
          media,
          ...(openPersonEntry === null ? {} : {
            fileCountLabel: personFileCountLabel(copy, openPersonEntry, media),
            observationCountLabel: copy.frameObservationCount(personCountForMedium(openPersonEntry, media)),
          }),
          onClose: () => setOpenPerson(null),
        })}

      </Box>

      <Snackbar
        open={snackbarError !== null}
        onClose={people.dismissMutationError}
        autoHideDuration={8000}
      >
        <Alert severity="error" onClose={people.dismissMutationError} data-testid="people-mutation-error">
          {snackbarError}
        </Alert>
      </Snackbar>
    </Box>
  );
};

const ReclusterReport = ({ report, dictionary }: { report: FacesReclusterReport; dictionary: Dictionary }) => (
  <Box data-testid="people-recluster-report" sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
    <ReportMetric label={dictionary.people.reclusterPeopleBefore} value={report.personsBefore} />
    <ReportMetric label={dictionary.people.reclusterPeopleAfter} value={report.personsAfter} />
    <ReportMetric label={dictionary.people.reclusterReassigned} value={report.observationsReassigned} />
    <ReportMetric label={dictionary.people.reclusterUnassigned} value={report.observationsUnassigned} />
    <ReportMetric label={dictionary.people.reclusterWithoutExemplar} value={report.personsWithoutExemplar} />
    <ReportMetric label={dictionary.people.reclusterNamesCarried} value={report.namesCarried} />
    <ReportMetric label={dictionary.people.reclusterMustLink} value={report.constraintsApplied.mustLink} />
    <ReportMetric label={dictionary.people.reclusterCannotLink} value={report.constraintsApplied.cannotLink} />
    <ReportMetric label={dictionary.people.reclusterConstraintConflicts} value={report.constraintConflicts} />
    <ReportMetric label={dictionary.people.reclusterConstraintsStale} value={report.constraintsStale} />
    <ReportMetric label={dictionary.people.reclusterNameConflicts} value={report.nameConflicts} />
    <ReportMetric label={dictionary.people.reclusterNamesDropped} value={report.namesDropped.length} />
    <Box sx={{ gridColumn: '1 / -1' }}>
      <Typography variant="caption" color="text.secondary">{dictionary.people.reclusterLargestClusters}</Typography>
      <Typography variant="body2" data-testid="people-recluster-largest">
        {report.largestClusters.length === 0
          ? dictionary.people.reclusterNoClusters
          : report.largestClusters.map((cluster) => `${cluster.personId}: ${String(cluster.observations)}`).join(', ')}
      </Typography>
    </Box>
  </Box>
);

const ReportMetric = ({ label, value }: { label: string; value: number }) => (
  <Box>
    <Typography variant="caption" color="text.secondary">{label}</Typography>
    <Typography variant="body2">{value}</Typography>
  </Box>
);

const OtherPeopleTile = ({
  copy,
  peopleCount,
  observationCount,
  onClick,
}: {
  copy: Dictionary['people'];
  peopleCount: number;
  observationCount: number;
  onClick: () => void;
}) => (
  <Box
    component="button"
    type="button"
    data-testid="people-other-tile"
    onClick={onClick}
    sx={(theme) => ({
      minHeight: 210,
      border: `1px dashed ${theme.palette.people.otherTileBorder}`,
      borderRadius: `${String(theme.shape.borderRadius)}px`,
      bgcolor: theme.palette.people.otherTileBackground,
      color: theme.palette.people.otherTileText,
      cursor: 'pointer',
      p: 1.5,
      textAlign: 'left',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'flex-end',
      gap: 0.75,
      font: 'inherit',
      '&:hover': {
        bgcolor: theme.palette.people.otherTileHoverBackground,
      },
    })}
  >
    <Typography variant="h2" color="inherit">
      {copy.otherPeopleTile(peopleCount, observationCount)}
    </Typography>
    <Typography variant="caption" sx={(theme) => ({ color: theme.palette.people.otherTileText })}>
      {copy.otherPeopleOpen}
    </Typography>
  </Box>
);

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

const PersonCard = memo(PersonCardView);

