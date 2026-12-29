import { useEffect, useState, type ReactElement } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import type { scanVideoSchema } from '@core/contract/index.js';

import { actions, bridge } from '../api.js';
import { CatalogSidebar } from '../features/catalog/CatalogSidebar.js';
import { CatalogTree } from '../features/catalog/CatalogTree.js';
import type { CatalogTreeNode } from '../features/catalog/index.web.js';
import { useCatalogWorkspace } from '../features/catalog/use-catalog-workspace.js';
import { renderWithProviders } from '../test/render.js';
import { server } from '../test/server.js';
import { createAppTheme } from '../theme.js';
import { IndexRoute } from './index.js';

type ScanVideo = z.output<typeof scanVideoSchema>;

const theme = createAppTheme('light');
const renderThemed = (ui: ReactElement) =>
  renderWithProviders(<ThemeProvider theme={theme}>{ui}</ThemeProvider>);

const FOLDER = '/movies';
const OTHER_FOLDER = '/movies/trip';
const VIDEO_ROW_HEIGHT = 96;
const FOLDER_ROW_HEIGHT = 40;
const THUMB = '/movies/.ai-video-cataloger/thumbnails/clip.jpg';

const makeVideo = (path: string, overrides: Partial<ScanVideo> = {}): ScanVideo => ({
  path,
  filename: path.split('/').pop() ?? '',
  size: 1024,
  sizeFormatted: '1.0 KB',
  duration: 60,
  durationFormatted: '1:00',
  status: 'completed',
  errorMessage: null,
  contentHash: `hash:${path}`,
  duplicate: null,
  source: { width: 1920, height: 1080, rotation: 0 },
  artifacts: {
    framePaths: null,
    transcriptContent: null,
    transcriptPath: null,
    summary: null,
    summaryPath: null,
    thumbnailPath: THUMB,
    thumbnailMtime: 1000,
    newFilename: null,
  },
  ...overrides,
});

const makeVideoSeries = (folder: string, count: number): ScanVideo[] =>
  Array.from({ length: count }, (_, index) =>
    makeVideo(`${folder}/v-${String(index).padStart(2, '0')}.mp4`),
  );

const makeScanData = (folder: string, videos: ScanVideo[]) => ({
  folder,
  databasePath: `${folder}/.ai-video-cataloger/catalog.db`,
  videos,
  summary: {
    total: videos.length,
    tracked: videos.length,
    pending: 0,
    inProgress: 0,
    completed: videos.length,
    error: 0,
    notTracked: 0,
  },
});

const readinessOk = () => ({
  ready: true,
  analyzer: {
    kind: 'analyzer',
    name: 'Analyzer',
    available: true,
    message: 'ok',
    suggestedAction: null,
    warning: null,
    family: 'local',
    providerId: 'ollama',
    model: 'gemma3:12b',
  },
  transcriber: {
    kind: 'transcriber',
    name: 'Transcriber',
    available: true,
    message: 'ok',
    suggestedAction: null,
    warning: null,
    mode: 'skip',
    model: null,
    engine: null,
    binaryPath: null,
  },
  missingPieces: [],
  suggestedAction: null,
});

const collectionItem = (folder: string, fileName: string) => ({
  media: 'video',
  fingerprint: `fp:${folder}/${fileName}`,
  variantCount: 1,
  fileName,
  finalName: null,
  description: null,
  snippet: '',
  thumbnailPath: THUMB,
  gridThumbnailPath: THUMB,
  tags: [],
  folder: {
    folderId: '11111111-1111-4111-8111-111111111111',
    currentPath: folder,
    displayName: folder.split('/').pop() ?? folder,
    online: true,
  },
  gps: null,
  missing: false,
  capturedAt: null,
  place: null,
  width: 1920,
  height: 1080,
});

interface LayoutController {
  setViewportHeight: (next: number) => void;
  triggerResize: () => void;
}

const installLayoutStub = (initialHeight: number): {
  controller: LayoutController;
  restore: () => void;
} => {
  let currentHeight = initialHeight;
  const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return currentHeight;
    },
  });

  class StubResizeObserver implements ResizeObserver {
    private readonly entry: { callback: ResizeObserverCallback; targets: Set<Element> };

    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, targets: new Set() };
      observers.add(this.entry);
    }

    observe(target: Element): void {
      this.entry.targets.add(target);
    }

    unobserve(target: Element): void {
      this.entry.targets.delete(target);
    }

    disconnect(): void {
      this.entry.targets.clear();
      observers.delete(this.entry);
    }
  }

  globalThis.ResizeObserver = StubResizeObserver;

  return {
    controller: {
      setViewportHeight: (next: number) => {
        currentHeight = next;
      },
      triggerResize: () => {
        for (const entry of observers) {
          if (entry.targets.size > 0) entry.callback([], new StubResizeObserver(() => undefined));
        }
      },
    },
    restore: () => {
      globalThis.ResizeObserver = originalResizeObserver;
      if (originalClientHeight !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
      }
    },
  };
};

const paddingTopOf = (element: HTMLElement): number => {
  const parsed = Number.parseFloat(window.getComputedStyle(element).paddingTop);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
};

const expectRowVisible = (list: HTMLElement, offsetTop: number, rowHeight: number): void => {
  const padTop = paddingTopOf(list);
  const rowTop = padTop + offsetTop;
  const rowBottom = rowTop + rowHeight;
  expect(list.scrollTop).toBeLessThanOrEqual(rowTop);
  expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(rowBottom);
};

const mockFolderBridge = (initialFolder: string | null) => {
  let currentFolder = initialFolder;
  vi.spyOn(bridge.folder, 'getCurrent').mockImplementation(() => Promise.resolve(currentFolder));
  vi.spyOn(bridge.folder, 'getRecent').mockImplementation(() =>
    Promise.resolve(currentFolder === null ? [] : [currentFolder]),
  );
  vi.spyOn(bridge.folder, 'setCurrent').mockImplementation((folderPath: string) => {
    currentFolder = folderPath;
    return Promise.resolve();
  });
};

const stubCollectionAndCommon = (items: ReturnType<typeof collectionItem>[]) => {
  server.use(
    http.get('/api/readiness', () => HttpResponse.json({ ok: true, data: readinessOk() })),
    http.get('/api/catalog-tree', ({ request }) => {
      const folder = new URL(request.url).searchParams.get('folder') ?? FOLDER;
      return HttpResponse.json({
        ok: true,
        data: {
          root: folder,
          folders: [],
          pendingTotal: 0,
          processedTotal: 0,
          videoTotal: 0,
          hasUnknownPending: false,
        },
      });
    }),
    http.get('/api/photos/tree', () => HttpResponse.json({ ok: true, data: { media: 'photo', roots: [] } })),
    http.get('/api/photos/list', () => HttpResponse.json({
      ok: true,
      data: { media: 'photo', root: null, total: 0, offset: 0, items: [] },
    })),
    http.get('/api/library/collection', () => HttpResponse.json({
      ok: true,
      data: {
        query: null,
        media: 'all',
        limit: 200,
        total: items.length,
        videoTotal: items.length,
        photoTotal: 0,
        mediaTotals: { all: items.length, video: items.length, photo: 0 },
        count: items.length,
        items,
        nextCursor: null,
      },
    })),
    http.get('/api/library/facets', () => HttpResponse.json({
      ok: true,
      data: {
        tags: [],
        people: [],
        places: [],
        years: [],
        folders: [],
        counts: { total: items.length, withGps: 0, withoutCaptureDate: items.length, missing: 0, offlineFolders: 0 },
      },
    })),
  );
};

interface WorkspaceHarnessApi {
  revealKey: (key: string) => void;
  followRenamedSelection: (oldPath: string, newPath: string) => void;
  setFolder: (folder: string | null) => void;
  setShowTree: (showTree: boolean) => void;
}

const WorkspaceHarness = ({
  initialFolder,
  onReady,
}: {
  initialFolder: string | null;
  onReady: (api: WorkspaceHarnessApi) => void;
}) => {
  const [folder, setFolder] = useState<string | null>(initialFolder);
  const [showTree, setShowTree] = useState(false);
  const workspace = useCatalogWorkspace(folder);
  const { revealKey, followRenamedSelection } = workspace;
  useEffect(() => {
    onReady({
      revealKey,
      followRenamedSelection,
      setFolder,
      setShowTree,
    });
  }, [followRenamedSelection, onReady, revealKey]);
  return (
    <>
      <output data-testid="details-path">{workspace.selected?.path ?? 'none'}</output>
      <CatalogSidebar
        folder={folder}
        catalog={workspace.catalog}
        tree={workspace.tree}
        showTree={showTree}
        registerVideos={workspace.videoRegistry.register}
      />
    </>
  );
};

describe('Open in Analysis and canonical reveal scrolling', () => {
  let layout: LayoutController;
  let restoreLayout: () => void;

  beforeEach(() => {
    window.localStorage.clear();
    const stub = installLayoutStub(385);
    layout = stub.controller;
    restoreLayout = stub.restore;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreLayout();
  });

  it('opens a video from Collection with no false empty state while scanning, scrolls it into view, and keeps it visible when the list shrinks from 385 to 357 px', async () => {
    window.localStorage.setItem('avc.mode', 'library');
    mockFolderBridge(FOLDER);

    let releaseScan: (() => void) | undefined;
    const scanPending = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    const tripVideos = makeVideoSeries(OTHER_FOLDER, 20);
    const targetFile = 'v-19.mp4';

    stubCollectionAndCommon([collectionItem(OTHER_FOLDER, targetFile)]);
    server.use(
      http.get('/api/scan', async ({ request }) => {
        const url = new URL(request.url);
        const folder = url.searchParams.get('folder') ?? '';
        const cached = url.searchParams.get('cached') === 'true';
        if (folder === OTHER_FOLDER) {
          if (cached) return HttpResponse.json({ ok: true, data: makeScanData(OTHER_FOLDER, []) });
          await scanPending;
          return HttpResponse.json({ ok: true, data: makeScanData(OTHER_FOLDER, tripVideos) });
        }
        return HttpResponse.json({ ok: true, data: makeScanData(folder, []) });
      }),
    );

    const { queryClient } = renderThemed(<IndexRoute />);

    const tile = await screen.findByRole('option', { name: targetFile });
    fireEvent.contextMenu(tile);
    fireEvent.click(await screen.findByTestId('library-tile-menu-open-analysis'));

    const cachedKey = actions.scan({ folder: OTHER_FOLDER, cached: true }).queryKey;
    await waitFor(() => expect(queryClient.getQueryState(cachedKey)?.status).toBe('success'));

    expect(screen.getByText('Scanning folder…')).toBeDefined();
    expect(screen.queryByText('No videos found')).toBeNull();
    expect(screen.getByTestId('details-skeleton')).toBeDefined();
    expect(screen.queryByTestId('analysis-empty-state')).toBeNull();

    releaseScan?.();

    const targetRow = await waitFor(() => {
      const row = document.querySelector(`[data-testid="video-item"][data-video-filename="${targetFile}"]`);
      expect(row).not.toBeNull();
      return row;
    });
    expect(targetRow?.className ?? '').toContain('Mui-selected');

    const list = screen.getByRole('list');
    expectRowVisible(list, 19 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);

    // Simulate the browser's programmatic scroll event before the list shrinks.
    fireEvent.scroll(list);
    const scrollBeforeShrink = list.scrollTop;

    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });

    expect(list.scrollTop).toBeGreaterThan(scrollBeforeShrink);
    expectRowVisible(list, 19 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
  });

  it('scrolls to the canonical video when clicking Go to original on a duplicate', async () => {
    window.localStorage.setItem('avc.mode', 'analysis');
    window.localStorage.setItem('avc.analysisMedia', 'videos');
    mockFolderBridge(FOLDER);

    const videos = makeVideoSeries(FOLDER, 20);
    const canonicalPath = `${FOLDER}/v-18.mp4`;
    videos[0] = makeVideo(`${FOLDER}/v-00.mp4`, {
      contentHash: 'shared-hash',
      duplicate: { canonicalPath },
    });
    videos[18] = makeVideo(canonicalPath, { contentHash: 'shared-hash' });

    stubCollectionAndCommon([]);
    server.use(
      http.get('/api/scan', () => HttpResponse.json({ ok: true, data: makeScanData(FOLDER, videos) })),
    );

    renderThemed(<IndexRoute />);

    fireEvent.click(await screen.findByText('v-00.mp4'));
    const list = screen.getByRole('list');
    expect(list.scrollTop).toBe(0);

    fireEvent.click(await screen.findByTestId('duplicate-canonical-button'));

    await waitFor(() => {
      const canonicalRow = document.querySelector('[data-testid="video-item"][data-video-filename="v-18.mp4"]');
      expect(canonicalRow?.className).toContain('Mui-selected');
    });
    expectRowVisible(list, 18 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
  });

  it('scrolls again when opening the same video from Collection a second time after manual scroll', async () => {
    window.localStorage.setItem('avc.mode', 'library');
    mockFolderBridge(FOLDER);

    const videos = makeVideoSeries(FOLDER, 20);
    const targetFile = 'v-17.mp4';
    stubCollectionAndCommon([collectionItem(FOLDER, targetFile)]);
    server.use(
      http.get('/api/scan', () => HttpResponse.json({ ok: true, data: makeScanData(FOLDER, videos) })),
    );

    renderThemed(<IndexRoute />);

    fireEvent.contextMenu(await screen.findByRole('option', { name: targetFile }));
    fireEvent.click(await screen.findByTestId('library-tile-menu-open-analysis'));

    const list = await screen.findByRole('list');
    await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0));
    expectRowVisible(list, 17 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);

    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(list.scrollTop).toBe(0);

    fireEvent.click(screen.getByTestId('mode-library'));
    fireEvent.contextMenu(await screen.findByRole('option', { name: targetFile }));
    fireEvent.click(await screen.findByTestId('library-tile-menu-open-analysis'));

    const listAgain = await screen.findByRole('list');
    await waitFor(() => expect(listAgain.scrollTop).toBeGreaterThan(0));
    expectRowVisible(listAgain, 17 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
  });

  it('follows a rename while a reveal request is waiting, and keeps the user scroll position on rename after reveal or row click', async () => {
    let phase: 'initial' | 'renamed-wait' | 'renamed-after' = 'initial';
    server.use(
      http.get('/api/scan', () => {
        if (phase === 'initial') {
          return HttpResponse.json({ ok: true, data: makeScanData(FOLDER, makeVideoSeries(FOLDER, 5)) });
        }
        if (phase === 'renamed-wait') {
          const videos = [...makeVideoSeries(FOLDER, 18), makeVideo(`${FOLDER}/z-renamed.mp4`)];
          return HttpResponse.json({ ok: true, data: makeScanData(FOLDER, videos) });
        }
        const videos = [...makeVideoSeries(FOLDER, 24), makeVideo(`${FOLDER}/zz-later.mp4`)];
        return HttpResponse.json({ ok: true, data: makeScanData(FOLDER, videos) });
      }),
    );

    let api: WorkspaceHarnessApi | null = null;
    const { queryClient } = renderThemed(
      <WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />,
    );

    const list = await screen.findByRole('list');

    act(() => {
      api?.revealKey(`${FOLDER}/pending-old.mp4`);
    });
    expect(list.scrollTop).toBe(0);

    act(() => {
      api?.followRenamedSelection(`${FOLDER}/pending-old.mp4`, `${FOLDER}/z-renamed.mp4`);
    });
    phase = 'renamed-wait';
    await queryClient.invalidateQueries({ queryKey: actions.scan({ folder: FOLDER }).queryKey.slice(0, 1) });

    await waitFor(() => {
      const row = document.querySelector('[data-testid="video-item"][data-video-filename="z-renamed.mp4"]');
      expect(row?.className ?? '').toContain('Mui-selected');
    });
    expectRowVisible(list, 18 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);

    list.scrollTop = 64;
    fireEvent.scroll(list);

    act(() => {
      api?.followRenamedSelection(`${FOLDER}/z-renamed.mp4`, `${FOLDER}/zz-later.mp4`);
    });
    phase = 'renamed-after';
    await queryClient.invalidateQueries({ queryKey: actions.scan({ folder: FOLDER }).queryKey.slice(0, 1) });
    await waitFor(() => expect(screen.getByTestId('details-path').textContent).toBe(`${FOLDER}/zz-later.mp4`));
    expect(list.scrollTop).toBe(64);

    fireEvent.click(await screen.findByText('v-00.mp4'));
    list.scrollTop = 120;
    fireEvent.scroll(list);
    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });
    expect(list.scrollTop).toBe(120);
  });

  it('keeps a reveal of a file that is not listed yet while another video is selected', async () => {
    let includeTarget = false;
    server.use(
      http.get('/api/scan', () => HttpResponse.json({
        ok: true,
        data: makeScanData(FOLDER, makeVideoSeries(FOLDER, includeTarget ? 20 : 5)),
      })),
    );

    let api: WorkspaceHarnessApi | null = null;
    const { queryClient } = renderThemed(
      <WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />,
    );

    fireEvent.click(await screen.findByText('v-00.mp4'));
    act(() => {
      api?.revealKey(`${FOLDER}/v-19.mp4`);
    });

    includeTarget = true;
    await queryClient.invalidateQueries({ queryKey: actions.scan({ folder: FOLDER }).queryKey.slice(0, 1) });

    await waitFor(() => {
      const row = document.querySelector('[data-testid="video-item"][data-video-filename="v-19.mp4"]');
      expect(row?.className ?? '').toContain('Mui-selected');
    });
    expectRowVisible(screen.getByRole('list'), 19 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
  });

  it('does not pull the user back when the tree replaces the list after a manual scroll', async () => {
    stubCollectionAndCommon([]);
    server.use(
      http.get('/api/scan', () => HttpResponse.json({ ok: true, data: makeScanData(FOLDER, makeVideoSeries(FOLDER, 20)) })),
    );
    let api: WorkspaceHarnessApi | null = null;
    renderThemed(<WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />);
    await screen.findByText('v-00.mp4');

    act(() => {
      api?.revealKey(`${FOLDER}/v-18.mp4`);
    });
    const list = screen.getByRole('list');
    expect(list.scrollTop).toBeGreaterThan(0);
    act(() => {
      api?.setShowTree(true);
    });
    const treeList = await screen.findByTestId('catalog-tree-scroll');
    expectRowVisible(treeList, FOLDER_ROW_HEIGHT + 18 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);

    fireEvent.wheel(treeList, { deltaY: -400 });
    act(() => {
      api?.setShowTree(false);
    });
    expect(screen.getByRole('list').scrollTop).toBe(0);
  });

  it('keeps the details of a renamed video open until the rescan, and drops them once the file is gone', async () => {
    let phase: 'initial' | 'renamed' | 'deleted' = 'initial';
    server.use(
      http.get('/api/scan', () => {
        const videos = makeVideoSeries(FOLDER, 5);
        if (phase === 'renamed') videos[1] = makeVideo(`${FOLDER}/better-name.mp4`);
        if (phase === 'deleted') videos.splice(1, 1);
        return HttpResponse.json({ ok: true, data: makeScanData(FOLDER, videos) });
      }),
    );
    let api: WorkspaceHarnessApi | null = null;
    const { queryClient } = renderThemed(
      <WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />,
    );
    fireEvent.click(await screen.findByText('v-01.mp4'));

    act(() => {
      api?.followRenamedSelection(`${FOLDER}/v-01.mp4`, `${FOLDER}/better-name.mp4`);
    });
    expect(screen.getByTestId('details-path').textContent).toBe(`${FOLDER}/v-01.mp4`);
    expect(document.querySelector('[data-video-filename="v-01.mp4"]')?.className).toContain('Mui-selected');

    phase = 'renamed';
    await queryClient.invalidateQueries({ queryKey: actions.scan({ folder: FOLDER }).queryKey.slice(0, 1) });
    await waitFor(() => expect(screen.getByTestId('details-path').textContent).toBe(`${FOLDER}/better-name.mp4`));

    phase = 'deleted';
    await queryClient.invalidateQueries({ queryKey: actions.scan({ folder: FOLDER }).queryKey.slice(0, 1) });
    await waitFor(() => expect(screen.getByTestId('details-path').textContent).toBe('none'));
  });

  it('opens the folder of an original that lives outside the current one', async () => {
    window.localStorage.setItem('avc.mode', 'analysis');
    window.localStorage.setItem('avc.analysisMedia', 'videos');
    mockFolderBridge(FOLDER);
    const elsewhere = '/archive/2024';
    const duplicate = makeVideo(`${FOLDER}/copy.mp4`, { duplicate: { canonicalPath: `${elsewhere}/v-17.mp4` } });
    stubCollectionAndCommon([]);
    server.use(
      http.get('/api/scan', ({ request }) => {
        const folder = new URL(request.url).searchParams.get('folder') ?? '';
        const videos = folder === elsewhere ? makeVideoSeries(elsewhere, 20) : [duplicate];
        return HttpResponse.json({ ok: true, data: makeScanData(folder, videos) });
      }),
    );
    renderThemed(<IndexRoute />);

    fireEvent.click(await screen.findByText('copy.mp4'));
    fireEvent.click(await screen.findByTestId('duplicate-canonical-button'));

    await waitFor(() => {
      const row = document.querySelector('[data-testid="video-item"][data-video-filename="v-17.mp4"]');
      expect(row?.className ?? '').toContain('Mui-selected');
    });
    expectRowVisible(screen.getByRole('list'), 17 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
  });

  it('reports a failed scan in the tree instead of an empty root folder', async () => {
    stubCollectionAndCommon([]);
    server.use(
      http.get('/api/scan', ({ request }) => (
        new URL(request.url).searchParams.get('cached') === 'true'
          ? HttpResponse.json({ ok: true, data: makeScanData(FOLDER, []) })
          : HttpResponse.json({ ok: false, error: { code: 'internal', message: 'disk unplugged' } }, { status: 500 })
      )),
    );
    let api: WorkspaceHarnessApi | null = null;
    renderThemed(<WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />);
    act(() => {
      api?.setShowTree(true);
    });

    await screen.findByTestId('catalog-tree-scroll');
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
  });

  it('clears a waiting reveal request when the folder changes', async () => {
    const folderBVideos = makeVideoSeries(OTHER_FOLDER, 20);
    server.use(
      http.get('/api/scan', ({ request }) => {
        const folder = new URL(request.url).searchParams.get('folder') ?? '';
        if (folder === OTHER_FOLDER) {
          return HttpResponse.json({ ok: true, data: makeScanData(OTHER_FOLDER, folderBVideos) });
        }
        return HttpResponse.json({ ok: true, data: makeScanData(FOLDER, makeVideoSeries(FOLDER, 3)) });
      }),
    );

    let api: WorkspaceHarnessApi | null = null;
    const { queryClient } = renderThemed(
      <WorkspaceHarness initialFolder={FOLDER} onReady={(next) => { api = next; }} />,
    );

    await screen.findByText('v-00.mp4');
    act(() => {
      api?.revealKey(`${OTHER_FOLDER}/v-19.mp4`);
    });

    act(() => {
      api?.setFolder(OTHER_FOLDER);
    });

    const otherScanKey = actions.scan({ folder: OTHER_FOLDER, cached: false }).queryKey;
    await waitFor(() => expect(queryClient.getQueryState(otherScanKey)?.status).toBe('success'));
    const list = screen.getByRole('list');
    expect(list.scrollTop).toBe(0);
  });

  it('scrolls CatalogTree in whole-tree scope so a requested video below the fold is visible', () => {
    const rootVideos = makeVideoSeries('/drive', 20);
    const treeRoot: CatalogTreeNode = {
      path: '/drive',
      name: 'drive',
      relativePath: '',
      depth: 0,
      videos: rootVideos,
      pendingCount: 0,
      processedCount: rootVideos.length,
      directPendingCount: 0,
      directProcessedCount: rootVideos.length,
      children: [],
    };
    const targetPath = '/drive/v-18.mp4';

    renderThemed(
      <CatalogTree
        root={treeRoot}
        rootVideos={rootVideos}
        selectedKey={targetPath}
        revealRequest={{ key: targetPath, token: 1 }}
        analyzingPath={null}
        onSelect={vi.fn()}
        registerVideos={vi.fn()}
      />,
    );

    const treeList = screen.getByTestId('catalog-tree-scroll');
    // Row 0 is the root folder header (40px); video index 18 sits below it.
    expectRowVisible(treeList, FOLDER_ROW_HEIGHT + 18 * VIDEO_ROW_HEIGHT, VIDEO_ROW_HEIGHT);
    const targetRow = document.querySelector('[data-testid="video-item"][data-video-filename="v-18.mp4"]');
    expect(targetRow?.className ?? '').toContain('Mui-selected');
  });

  it('expands the collapsed subfolder that holds the requested video and scrolls to it', async () => {
    const rootVideos = makeVideoSeries('/drive', 6);
    const subVideos = makeVideoSeries('/drive/sub', 10);
    const targetPath = '/drive/sub/v-08.mp4';
    server.use(
      http.get('/api/catalog-tree/folder', () =>
        HttpResponse.json({ ok: true, data: { videos: subVideos } }),
      ),
    );
    const treeRoot: CatalogTreeNode = {
      path: '/drive',
      name: 'drive',
      relativePath: '',
      depth: 0,
      videos: rootVideos,
      pendingCount: 0,
      processedCount: 16,
      directPendingCount: 0,
      directProcessedCount: 6,
      children: [{
        path: '/drive/sub',
        name: 'sub',
        relativePath: 'sub',
        depth: 1,
        videos: [],
        directVideoCount: 10,
        videoCount: 10,
        pendingCount: 0,
        processedCount: 10,
        directPendingCount: 0,
        directProcessedCount: 10,
        children: [],
      }],
    };

    renderThemed(
      <CatalogTree
        root={treeRoot}
        rootVideos={rootVideos}
        selectedKey={targetPath}
        revealRequest={{ key: targetPath, token: 1 }}
        analyzingPath={null}
        onSelect={vi.fn()}
        registerVideos={vi.fn()}
      />,
    );

    const treeList = screen.getByTestId('catalog-tree-scroll');
    await waitFor(() => {
      const targetRow = document.querySelector('[data-testid="video-item"][data-video-filename="v-08.mp4"]');
      expect(targetRow?.className ?? '').toContain('Mui-selected');
    });
    // Root header (40) + 6 root videos (6*96) + sub header (40) + 8 subfolder videos (8*96).
    const expectedOffset = FOLDER_ROW_HEIGHT + 6 * VIDEO_ROW_HEIGHT + FOLDER_ROW_HEIGHT + 8 * VIDEO_ROW_HEIGHT;
    expectRowVisible(treeList, expectedOffset, VIDEO_ROW_HEIGHT);
  });
});
