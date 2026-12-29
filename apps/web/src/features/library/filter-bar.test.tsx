import { type ReactElement, useReducer } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LibraryFacetsOutput } from '@core/client/index.js';

import { configResponse } from '../../test/config-response.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createAppTheme } from '../../theme.js';
import { FilterBar } from './FilterBar.js';
import { LibraryView } from './LibraryView.js';
import {
  EMPTY_LIBRARY_FILTERS,
  libraryFilterReducer,
  type LibraryFilterChipLabels,
  type LibraryFilterState,
} from './core/filter-state.js';
import type { LibraryVideoItem } from './core/index.js';

const theme = createAppTheme('light');
const renderThemed = (ui: ReactElement) =>
  renderWithProviders(<ThemeProvider theme={theme}>{ui}</ThemeProvider>);

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const ID_3 = '33333333-3333-4333-8333-333333333333';
const ID_MISSING = '44444444-4444-4444-8444-444444444444';

const chipLabels: LibraryFilterChipLabels = {
  hasGps: 'with GPS',
  noGps: 'without GPS',
  person: (displayName) => `Person: ${displayName}`,
  pet: (displayName) => `Pet: ${displayName}`,
  folder: (displayName) => `Folder: ${displayName}`,
  dateRange: (from, to) => `${from} – ${to}`,
  dateFrom: (from) => `from ${from}`,
  dateTo: (to) => `until ${to}`,
  formatDay: (day) => day,
};

const emptyFacets = (folders: LibraryFacetsOutput['folders']): LibraryFacetsOutput => ({
  tags: [],
  people: [],
  places: [],
  years: [],
  folders,
  counts: { total: 0, withGps: 0, withoutCaptureDate: 0, missing: 0, hidden: 0, offlineFolders: 0 },
});

const FilterBarHarness = ({
  initialState,
  facets,
  hiddenActive = false,
}: {
  initialState: LibraryFilterState;
  facets: LibraryFacetsOutput;
  hiddenActive?: boolean;
}) => {
  const [state, dispatch] = useReducer(libraryFilterReducer, initialState);
  return (
    <FilterBar
      state={state}
      dispatch={dispatch}
      dateFieldsRevision={0}
      onResetDateFields={vi.fn()}
      onClearFilters={() => dispatch({ type: 'clearAll' })}
      facets={facets}
      chipLabels={chipLabels}
      groupBy="date"
      onGroupByChange={vi.fn()}
      canGroupByFolder
      sort="captured_desc"
      onSortChange={vi.fn()}
      hasQuery={false}
      media="all"
      onMediaChange={vi.fn()}
      mediaTotals={{ all: 0, video: 0, photo: 0 }}
      hideUnavailable={false}
      onHideUnavailableChange={vi.fn()}
      hiddenActive={hiddenActive}
      hiddenCount={1}
      onHiddenChange={vi.fn()}
    />
  );
};

const folderInput = (): HTMLInputElement => {
  const input = screen.getByTestId('library-filter-folder').querySelector('input');
  if (input === null) throw new Error('missing folder filter input');
  return input;
};

const videoItem = (overrides: Partial<LibraryVideoItem> & { fingerprint: string }): LibraryVideoItem => ({
  media: 'video',
  variantCount: 1,
  fileName: `${overrides.fingerprint}.mp4`,
  finalName: null,
  description: null,
  snippet: '',
  thumbnailPath: null,
  gridThumbnailPath: null,
  tags: [],
  folder: {
    folderId: ID_1,
    currentPath: '/archive/2024/trip/Clips',
    displayName: 'Clips',
    online: true,
    offlineReason: null,
  },
  gps: null,
  missing: false,
  capturedAt: '2026-01-02T10:00:00.000Z',
  place: null,
  width: null,
  height: null,
  ...overrides,
});

const stubLibrary = (folders: LibraryFacetsOutput['folders'], hiddenCount = 1) => {
  const clip = videoItem({ fingerprint: 'fp-1' });
  server.use(
    http.get('/api/library/facets', () => HttpResponse.json({
      ok: true,
      data: {
        ...emptyFacets(folders),
        counts: { total: 1, withGps: 0, withoutCaptureDate: 0, missing: 0, hidden: hiddenCount, offlineFolders: 0 },
      },
    })),
    http.get('/api/library/collection', () => HttpResponse.json({
      ok: true,
      data: {
        query: null,
        media: 'all',
        limit: 200,
        total: 1,
        videoTotal: 1,
        photoTotal: 0,
        mediaTotals: { all: 1, video: 1, photo: 0 },
        count: 1,
        items: [clip],
        nextCursor: null,
      },
    })),
    http.get('/api/tags', () => HttpResponse.json({ ok: true, data: { tags: [] } })),
    http.get('/api/photos/tree', () => HttpResponse.json({ ok: true, data: { media: 'photo', roots: [] } })),
    http.post('/api/thumbnails', () => HttpResponse.json({ ok: true, data: { generated: 0, skipped: 0, failed: 0 } })),
  );
};

describe('Library folder filter', () => {
  beforeEach(() => {
    window.localStorage.clear();
    server.use(http.get('/api/config', () => HttpResponse.json({ ok: true, data: configResponse('en') })));
  });

  it('hides zero-count folders in the normal view and does not qualify unique remaining names', async () => {
    stubLibrary([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/archive/2024/trip/Clips', online: true, count: 2 },
      { folderId: ID_2, displayName: 'Clips', currentPath: '/archive/2025/trip/Clips', online: true, count: 0 },
      { folderId: ID_3, displayName: 'Empty', currentPath: '/archive/Empty', online: true, count: 0 },
    ]);

    renderThemed(<LibraryView active onOpenResult={vi.fn()} onGoToVideos={vi.fn()} />);
    await screen.findAllByTestId('library-tile');

    fireEvent.mouseDown(folderInput());

    expect(await screen.findByRole('option', { name: 'Clips (2)' })).toBeDefined();
    expect(screen.queryByRole('option', { name: /Empty/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /2025\/trip/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /2024\/trip/ })).toBeNull();
  });

  it('keeps the currently selected zero-count folder while hiding other zero-count folders', async () => {
    const facets = emptyFacets([
      { folderId: ID_1, displayName: 'Active', currentPath: '/media/Active', online: true, count: 3 },
      { folderId: ID_2, displayName: 'Archived', currentPath: '/media/Archived', online: true, count: 0 },
      { folderId: ID_3, displayName: 'Unused', currentPath: '/media/Unused', online: true, count: 0 },
    ]);
    const initialState: LibraryFilterState = {
      ...EMPTY_LIBRARY_FILTERS,
      folderId: ID_2,
      folderLabel: 'Archived',
    };

    renderThemed(<FilterBarHarness initialState={initialState} facets={facets} />);

    expect(folderInput().value).toBe('Archived');
    expect(screen.getByTestId(`library-chip-folder:${ID_2}`).textContent).toBe('Folder: Archived');

    fireEvent.mouseDown(folderInput());

    expect(await screen.findByRole('option', { name: 'Active (3)' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Archived (0)' })).toBeDefined();
    expect(screen.queryByRole('option', { name: /Unused/ })).toBeNull();
  });

  it('shows zero-count folders while the hidden view is active and keeps a selected zero-count folder after leaving hidden view', async () => {
    stubLibrary([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/archive/2024/trip/Clips', online: true, count: 2 },
      { folderId: ID_2, displayName: 'Clips', currentPath: '/archive/2025/trip/Clips', online: true, count: 0 },
      { folderId: ID_3, displayName: 'Unused', currentPath: '/archive/Unused', online: true, count: 0 },
    ]);

    renderThemed(<LibraryView active onOpenResult={vi.fn()} onGoToVideos={vi.fn()} />);
    await screen.findAllByTestId('library-tile');

    fireEvent.click(screen.getByTestId('library-hidden-filter'));
    fireEvent.mouseDown(folderInput());

    expect(await screen.findByRole('option', { name: 'Clips — 2024/trip (2)' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Clips — 2025/trip (0)' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Unused (0)' })).toBeDefined();

    fireEvent.click(screen.getByRole('option', { name: 'Clips — 2025/trip (0)' }));
    fireEvent.click(screen.getByTestId('library-hidden-filter'));

    await waitFor(() => expect(folderInput().value).toBe('Clips — 2025/trip'));
    expect(screen.getByTestId(`library-chip-folder:${ID_2}`).textContent).toBe('Folder: Clips — 2025/trip');

    fireEvent.mouseDown(folderInput());
    expect(await screen.findByRole('option', { name: 'Clips — 2025/trip (0)' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Clips — 2024/trip (2)' })).toBeDefined();
    expect(screen.queryByRole('option', { name: /Unused/ })).toBeNull();
  });

  it('shows the same distinguishing label in the dropdown option, selected value and filter chip', async () => {
    stubLibrary([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/archive/2024/trip/Clips', online: true, count: 2 },
      { folderId: ID_2, displayName: 'Clips', currentPath: '/archive/2025/trip/Clips', online: true, count: 4 },
    ]);

    renderThemed(<LibraryView active onOpenResult={vi.fn()} onGoToVideos={vi.fn()} />);
    await screen.findAllByTestId('library-tile');

    fireEvent.mouseDown(folderInput());
    const option2024 = await screen.findByRole('option', { name: 'Clips — 2024/trip (2)' });
    expect(screen.getByRole('option', { name: 'Clips — 2025/trip (4)' })).toBeDefined();

    fireEvent.click(option2024);

    expect(folderInput().value).toBe('Clips — 2024/trip');
    expect(screen.getByTestId(`library-chip-folder:${ID_1}`).textContent).toBe('Folder: Clips — 2024/trip');
  });

  it('finds a colliding folder when typing part of its distinguishing parent path', async () => {
    const user = userEvent.setup();
    stubLibrary([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/archive/2024/trip/Clips', online: true, count: 2 },
      { folderId: ID_2, displayName: 'Clips', currentPath: '/archive/2025/trip/Clips', online: true, count: 4 },
    ]);

    renderThemed(<LibraryView active onOpenResult={vi.fn()} onGoToVideos={vi.fn()} />);
    await screen.findAllByTestId('library-tile');

    const input = folderInput();
    await user.click(input);
    await user.type(input, '2025/trip');

    expect(await screen.findByRole('option', { name: 'Clips — 2025/trip (4)' })).toBeDefined();
    expect(screen.queryByRole('option', { name: /2024\/trip/ })).toBeNull();
  });

  it('updates the selected value and chip when the hidden view or the media filter changes which folders are offered', async () => {
    stubLibrary([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/archive/2024/trip/Clips', online: true, count: 2, media: 'video' },
      { folderId: ID_2, displayName: 'Clips', currentPath: '/archive/2025/trip/Clips', online: true, count: 0, media: 'video' },
      { folderId: ID_3, displayName: 'Clips', currentPath: '/archive/2026/trip/Clips', online: true, count: 5, media: 'photo' },
    ]);
    renderThemed(<LibraryView active onOpenResult={vi.fn()} onGoToVideos={vi.fn()} />);
    await screen.findAllByTestId('library-tile');
    const expectLabel = async (label: string): Promise<void> => {
      await waitFor(() => expect(folderInput().value).toBe(label));
      expect(screen.getByTestId(`library-chip-folder:${ID_1}`).textContent).toBe(`Folder: ${label}`);
    };

    fireEvent.click(screen.getByTestId('library-media-video'));
    fireEvent.mouseDown(folderInput());
    fireEvent.click(await screen.findByRole('option', { name: 'Clips (2)' }));
    await expectLabel('Clips');

    fireEvent.click(screen.getByTestId('library-hidden-filter'));
    await expectLabel('Clips — 2024/trip');
    fireEvent.click(screen.getByTestId('library-hidden-filter'));
    await expectLabel('Clips');

    fireEvent.click(screen.getByTestId('library-media-all'));
    await expectLabel('Clips — 2024/trip');
    fireEvent.click(screen.getByTestId('library-media-video'));
    await expectLabel('Clips');
  });

  it('keeps the stored label of a selected folder missing from the facets, without clashing with an offered namesake', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const facets = emptyFacets([
      { folderId: ID_1, displayName: 'Clips', currentPath: '/media/Clips', online: true, count: 3 },
    ]);
    renderThemed(
      <FilterBarHarness initialState={{ ...EMPTY_LIBRARY_FILTERS, folderId: ID_MISSING, folderLabel: 'Clips' }} facets={facets} />,
    );

    expect(folderInput().value).toBe('Clips');
    fireEvent.mouseDown(folderInput());
    expect(await screen.findByRole('option', { name: 'Clips (3)' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Clips (0)' })).toBeDefined();
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key');
    consoleError.mockRestore();
  });

  it('keeps an already selected folder that is missing from the facets working', async () => {
    const facets = emptyFacets([
      { folderId: ID_1, displayName: 'Active', currentPath: '/media/Active', online: true, count: 3 },
    ]);
    const initialState: LibraryFilterState = {
      ...EMPTY_LIBRARY_FILTERS,
      folderId: ID_MISSING,
      folderLabel: null,
    };

    renderThemed(<FilterBarHarness initialState={initialState} facets={facets} />);

    expect(folderInput().value).toBe(ID_MISSING);
    expect(screen.getByTestId(`library-chip-folder:${ID_MISSING}`).textContent).toBe(`Folder: ${ID_MISSING}`);

    fireEvent.mouseDown(folderInput());
    expect(await screen.findByRole('option', { name: `${ID_MISSING} (0)` })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Active (3)' })).toBeDefined();
  });
});
