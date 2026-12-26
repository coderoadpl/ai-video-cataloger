import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Alert, Box, Button, CircularProgress, Dialog, DialogTitle, IconButton, Typography } from '@mui/material';

import { ApiError, type CollectionInput } from '@core/client/index.js';
import type { SubjectKind } from '@core/domain/index.js';

import { actions } from '../../api.js';
import { CancelIcon } from '../../components/ui/icons.js';
import { subjectCopy } from '../../i18n/person-label.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { labelWithCount } from '../../lib/format.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { adjacentFingerprint, ownerPhotoRootFor, type LibraryItem, type LibraryMedia } from './core/index.js';
import { LibraryGrid } from './LibraryGrid.js';
import { LibraryGridSkeleton } from './LibraryGridSkeleton.js';
import { LibraryMediaViewer } from './LibraryMediaViewer.js';
import { usePhotoRoots } from './use-photo-roots.js';

const PAGE_LIMIT = 200;

const messageOf = (error: unknown): string => {
  if (error instanceof ApiError) return error.appError.message;
  if (error instanceof Error) return error.message;
  return String(error);
};

export interface PersonMediaPanelProps {
  kind: SubjectKind;
  personId: string;
  label: string;
  media: LibraryMedia;
  fileCountLabel?: string;
  observationCountLabel?: string;
  onClose: () => void;
  onOpenResult: (folderPath: string, videoPath: string) => void;
  onOpenPhotoInAnalysis: (root: string, fingerprint: string) => void;
  onOpenPet: (personId: string, label: string) => void;
}

export const PersonMediaPanel = ({
  kind,
  personId,
  label,
  media,
  fileCountLabel,
  observationCountLabel,
  onClose,
  onOpenResult,
  onOpenPhotoInAnalysis,
  onOpenPet,
}: PersonMediaPanelProps) => {
  const dictionary = useDictionary();
  const copy = subjectCopy(dictionary, kind);
  const photoRoots = usePhotoRoots({ active: true });
  const [viewerFingerprint, setViewerFingerprint] = useState<string | null>(null);
  const collectionInput = {
    tags: [],
    people: [personId],
    sort: 'captured_desc',
    media,
    hideUnavailable: false,
    limit: PAGE_LIMIT,
  } satisfies CollectionInput;
  const page = useInfiniteQuery(actions.libraryCollectionInfinite(collectionInput));

  const pages = page.data?.pages ?? [];
  const items = [...new Map(
    pages.flatMap((loadedPage) => loadedPage.items).map((item) => [item.fingerprint, item]),
  ).values()];
  const total = pages[0]?.total ?? 0;
  const order = items.map((item) => item.fingerprint);
  const viewerItem = viewerFingerprint === null
    ? null
    : items.find((item) => item.fingerprint === viewerFingerprint) ?? null;

  const openInAnalysis = (item: LibraryItem): void => {
    onClose();
    if (item.media === 'video') {
      if (!item.folder.online) return;
      onOpenResult(item.folder.currentPath, `${item.folder.currentPath}/${item.fileName}`);
      return;
    }
    const root = ownerPhotoRootFor(item.currentPath, photoRoots);
    if (root === null) return;
    onOpenPhotoInAnalysis(root, item.fingerprint);
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg" data-testid="person-media-panel">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h2" component="span" noWrap title={label}>
            {fileCountLabel === undefined ? labelWithCount(label, total) : `${label} (${fileCountLabel})`}
          </Typography>
          {observationCountLabel === undefined ? null : (
            <Typography variant="caption" component="div" color="text.secondary">
              {observationCountLabel}
            </Typography>
          )}
        </Box>
        <IconButton
          aria-label={dictionary.library.viewerClose}
          onClick={onClose}
          data-testid="person-media-close"
        >
          <CancelIcon />
        </IconButton>
      </DialogTitle>
      <Box sx={{ height: 520, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {page.isLoading ? (
          <Box data-testid="person-media-loading" sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <LibraryGridSkeleton />
          </Box>
        ) : page.isError && items.length === 0 ? (
          <EmptyState
            testId="person-media-error"
            title={kind === 'pet' ? dictionary.pets.mediaLoadFailed : dictionary.library.personMediaLoadFailed}
            body={messageOf(page.error)}
            action={(
              <Button variant="outlined" onClick={() => { void page.refetch(); }} data-testid="person-media-retry">
                {dictionary.common.retry}
              </Button>
            )}
          />
        ) : items.length === 0 ? (
          <EmptyState
            testId="person-media-empty"
            title={copy.personMediaEmpty}
            body={copy.personMediaSection}
          />
        ) : (
          <>
            <LibraryGrid
              sections={[{ key: personId, label: copy.personMediaSection, offline: false, offlineReason: null, items }]}
              onOpen={(item) => setViewerFingerprint(item.fingerprint)}
              onOpenInAnalysis={openInAnalysis}
              selectable={false}
            />
            {page.isError ? (
              <Alert severity="error" sx={{ mx: 2 }} data-testid="person-media-page-error">
                {messageOf(page.error)}
              </Alert>
            ) : null}
            {page.hasNextPage ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => { void page.fetchNextPage(); }}
                  disabled={page.isFetchingNextPage}
                  data-testid="person-media-load-more"
                >
                  {page.isFetchingNextPage ? <CircularProgress size={16} /> : dictionary.library.loadMore}
                </Button>
              </Box>
            ) : null}
          </>
        )}
      </Box>
      {viewerItem === null ? null : (
        <LibraryMediaViewer
          item={viewerItem}
          onClose={() => setViewerFingerprint(null)}
          onOpenInAnalysis={() => openInAnalysis(viewerItem)}
          onOpenPet={(petId, petLabel) => {
            onClose();
            onOpenPet(petId, petLabel);
          }}
          onPrevious={
            adjacentFingerprint(order, viewerItem.fingerprint, -1) === null
              ? null
              : () => setViewerFingerprint(adjacentFingerprint(order, viewerItem.fingerprint, -1))
          }
          onNext={
            adjacentFingerprint(order, viewerItem.fingerprint, 1) === null
              ? null
              : () => setViewerFingerprint(adjacentFingerprint(order, viewerItem.fingerprint, 1))
          }
        />
      )}
    </Dialog>
  );
};
