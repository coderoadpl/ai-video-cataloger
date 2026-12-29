import { useState, type ReactElement } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { z } from 'zod';
import * as popoverModule from './MapPinPopover.js';

import { en } from '../../i18n/dictionary.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createAppTheme } from '../../theme.js';
import { unproject } from './core/index.js';
import { MapCanvas } from './MapCanvas.js';
import { MapView } from './MapView.js';

const theme = createAppTheme('light');
const renderThemed = (ui: ReactElement) =>
  renderWithProviders(<ThemeProvider theme={theme}>{ui}</ThemeProvider>);

const onlineFolder = {
  folderId: '11111111-1111-4111-8111-111111111111',
  currentPath: '/videos',
  displayName: 'videos',
  online: true,
};

const offlineFolder = {
  ...onlineFolder,
  folderId: '22222222-2222-4222-8222-222222222222',
  currentPath: '/offline-drive',
  displayName: 'offline-drive',
  online: false,
};

interface LocationOverrides {
  fingerprint?: string;
  media?: 'video' | 'photo';
  fileName?: string;
  finalName?: string | null;
  thumbPath?: string | null;
  lat?: number;
  lon?: number;
  missing?: boolean;
  folder?: typeof onlineFolder;
  source?: 'camera' | 'timeline' | 'manual' | null;
  accuracyM?: number | null;
  intervalKind?: 'visit' | 'activity' | 'path' | null;
  place?: { name: string; region: string | null; country: string | null; countryCode: string | null; distanceM: number; dataset: string } | null;
}

const location = (overrides: LocationOverrides = {}) => ({
  fingerprint: 'fp-1',
  media: 'video' as const,
  fileName: 'clip.mp4',
  finalName: null,
  thumbPath: null,
  lat: 50,
  lon: 10,
  missing: false,
  folder: onlineFolder,
  source: 'camera' as const,
  accuracyM: null,
  intervalKind: null,
  place: null,
  ...overrides,
});

const respondWith = (data: unknown) =>
  server.use(http.get('/api/catalog/locations', () => HttpResponse.json({ ok: true, data })));

describe('MapView', () => {
  it('shows the empty state and an honest coverage caption when nothing carries GPS', async () => {
    respondWith({ totalFiles: 3752, locatedFiles: 0, locations: [] });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-empty-state')).toBeDefined());
    expect(screen.getByTestId('map-coverage').textContent).toBe('0 of 3752 catalogued files have location');
    expect(screen.queryByTestId('map-pin')).toBeNull();
  });

  it('shows a coverage caption and pins for a partial catalog', async () => {
    respondWith({
      totalFiles: 3752,
      locatedFiles: 2,
      locations: [
        location({ fingerprint: 'fp-1', lat: 10, lon: 10 }),
        location({ fingerprint: 'fp-2', lat: -30, lon: -60 }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-coverage')).toBeDefined());
    expect(screen.getByTestId('map-coverage').textContent).toBe('2 of 3752 catalogued files have location');
    expect(screen.getAllByTestId('map-pin')).toHaveLength(2);
    expect(screen.queryByTestId('map-cluster')).toBeNull();
  });

  it('clusters nearby pins and separates them on click', async () => {
    respondWith({
      totalFiles: 5,
      locatedFiles: 5,
      locations: [
        location({ fingerprint: 'a', lat: 50.035, lon: 10 }),
        location({ fingerprint: 'b', lat: 50.035, lon: 10.02 }),
        location({ fingerprint: 'c', lat: 50.05, lon: 10 }),
        location({ fingerprint: 'd', lat: 50.05, lon: 10.02 }),
        location({ fingerprint: 'far', lat: 50.3, lon: 10.5 }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-cluster')).toBeDefined());
    expect(screen.getByTestId('map-cluster').getAttribute('aria-label')).toBe('4 items in this area');
    expect(screen.getAllByTestId('map-pin')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('map-cluster'));

    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(4));
    expect(screen.queryByTestId('map-cluster')).toBeNull();
  });

  it('opens a pin popover and routes the open-preview click with the fileName-bearing location, not finalName', async () => {
    const onOpenPreview = vi.fn();
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      locations: [location({ fingerprint: 'fp-1', fileName: 'clip.mp4', finalName: 'renamed.mp4' })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={onOpenPreview} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    fireEvent.click(screen.getByTestId('map-pin'));

    expect(screen.getByTestId('map-pin-coordinates').textContent).toBe('50.0000° N, 10.0000° E');
    fireEvent.click(screen.getByTestId('map-open-video'));
    expect(onOpenPreview).toHaveBeenCalledWith(expect.objectContaining({ fingerprint: 'fp-1', fileName: 'clip.mp4' }));
  });

  it('disables opening a video whose folder is offline and shows the drive-not-connected chip', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      locations: [location({ fingerprint: 'fp-1', folder: offlineFolder })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    fireEvent.click(screen.getByTestId('map-pin'));

    expect(screen.getByText('drive not connected')).toBeDefined();
    expect(screen.getByTestId('map-open-video')).toHaveProperty('disabled', true);
  });

  it('shows an error alert without crashing when the request fails', async () => {
    server.use(http.get('/api/catalog/locations', () => HttpResponse.json(
      { ok: false, error: { code: 'not_found', message: 'boom' } },
      { status: 404 },
    )));

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-error')).toBeDefined());
  });

  it('focuses a pin and consumes the focus request exactly once', async () => {
    const onFocusConsumed = vi.fn();
    respondWith({
      totalFiles: 2,
      locatedFiles: 2,
      locations: [
        location({ fingerprint: 'fp-1', lat: 10, lon: 10 }),
        location({ fingerprint: 'fp-2', lat: -30, lon: -60 }),
      ],
    });

    const rendered = renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={onFocusConsumed} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(2));

    rendered.rerender(
      <QueryClientProvider client={rendered.queryClient}>
        <ThemeProvider theme={theme}>
          <MapView active focusFingerprint="fp-2" onFocusConsumed={onFocusConsumed} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin-coordinates')).toBeDefined());
    expect(onFocusConsumed).toHaveBeenCalledTimes(1);
  });

  it('draws no basemap ring across the whole world at the antimeridian', async () => {
    respondWith({
      totalFiles: 2,
      locatedFiles: 2,
      locations: [
        location({ fingerprint: 'fp-1', lat: 10, lon: 10 }),
        location({ fingerprint: 'fp-2', lat: -30, lon: -60 }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-canvas')).toBeDefined());
    const polygons = [...document.querySelectorAll('polygon')];
    expect(polygons.length).toBeGreaterThan(0);
    const widestStep = Math.max(...polygons.map((polygon) => {
      const xs = (polygon.getAttribute('points') ?? '').split(' ').map((pair) => Number(pair.split(',')[0]));
      return xs.slice(1).reduce((widest, x, index) => Math.max(widest, Math.abs(x - (xs[index] ?? 0))), 0);
    }));
    expect(widestStep).toBeLessThan(400);
  });

  it('does not start a map drag when the press lands on a pin', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      locations: [location({ fingerprint: 'fp-1' })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    const capture = vi.fn();
    HTMLElement.prototype.setPointerCapture = capture;
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
    });

    fireEvent.pointerDown(screen.getByTestId('map-pin'), { pointerId: 1 });
    expect(capture).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByTestId('map-canvas'), { pointerId: 2 });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('shows a loading state before data arrives', async () => {
    server.use(http.get('/api/catalog/locations', async () => {
      await delay(20);
      return HttpResponse.json({ ok: true, data: { totalFiles: 0, locatedFiles: 0, locations: [] } });
    }));

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    expect(screen.getByTestId('map-loading')).toBeDefined();
    await waitFor(() => expect(screen.getByTestId('map-empty-state')).toBeDefined());
  });

  it('draws a hollow pin with an accuracy halo for a timeline-sourced location, never for a camera one', async () => {
    respondWith({
      totalFiles: 2,
      locatedFiles: 2,
      locations: [
        location({ fingerprint: 'fp-camera', source: 'camera' }),
        location({ fingerprint: 'fp-timeline', lat: 20, lon: 20, source: 'timeline', accuracyM: 150, intervalKind: 'visit' }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(2));
    const pins = screen.getAllByTestId('map-pin');
    const approximateFlags = pins.map((pin) => pin.getAttribute('data-approximate'));
    expect(approximateFlags).toContain('true');
    expect(approximateFlags).toContain('false');
    expect(screen.getByTestId('map-pin-accuracy-halo')).toBeDefined();
  });

  it('shows the source badge and place line in the pin popover for an approximate location', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      locations: [location({
        fingerprint: 'fp-1',
        source: 'timeline',
        accuracyM: 150,
        intervalKind: 'visit',
        place: { name: 'Fjordvik', region: null, country: 'Norway', countryCode: 'NO', distanceM: 30, dataset: 'test' },
      })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    fireEvent.click(screen.getByTestId('map-pin'));

    await waitFor(() => expect(screen.getByTestId('map-pin-source-badge')).toBeDefined());
    expect(screen.getByTestId('map-pin-source-badge').textContent).toContain('±150 m');
    expect(screen.getByTestId('map-pin-place').textContent).toBe('Fjordvik · Norway');
  });

  it('shows a second coverage line for photos only when the catalog has any, and the media filter toggles pin sets', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      totalPhotos: 2,
      locatedPhotos: 1,
      locations: [
        location({ fingerprint: 'fp-video', media: 'video', lat: 10, lon: 10 }),
        location({ fingerprint: 'fp-photo', media: 'photo', fileName: 'a.jpg', lat: -30, lon: -60 }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(2));
    expect(screen.getByTestId('map-coverage-photos').textContent).toBe('1 of 2 catalogued photos have location');

    fireEvent.click(screen.getByTestId('map-media-filter-photo'));
    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(1));
    expect(screen.getAllByTestId('map-pin')[0]?.getAttribute('data-media')).toBe('photo');

    fireEvent.click(screen.getByTestId('map-media-filter-video'));
    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(1));
    expect(screen.getAllByTestId('map-pin')[0]?.getAttribute('data-media')).toBe('video');

    fireEvent.click(screen.getByTestId('map-media-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(2));
  });

  it('uses the shared pressed-state media toggle with counts and a localized group name', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      totalPhotos: 2,
      locatedPhotos: 1,
      locations: [
        location({ fingerprint: 'fp-video', media: 'video', lat: 10, lon: 10 }),
        location({ fingerprint: 'fp-photo', media: 'photo', fileName: 'a.jpg', lat: -30, lon: -60 }),
      ],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    const group = await screen.findByTestId('map-media-filter');
    expect(group.getAttribute('aria-label')).toBe(en.map.mediaFilterLabel);
    expect(screen.getByTestId('map-media-filter-all').textContent).toBe('All (2)');
    expect(screen.getByTestId('map-media-filter-photo').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('map-media-filter-photo'));
    await waitFor(() =>
      expect(screen.getByTestId('map-media-filter-photo').getAttribute('aria-pressed')).toBe('true'));
  });

  it('explains a medium with no located files instead of rendering a pinless map', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      totalPhotos: 2,
      locatedPhotos: 0,
      locations: [location({ fingerprint: 'fp-video', media: 'video' })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    fireEvent.click(await screen.findByTestId('map-media-filter-photo'));
    expect(await screen.findByTestId('map-media-empty-state')).toBeDefined();

    fireEvent.click(screen.getByTestId('map-media-empty-show-all'));
    await waitFor(() => expect(screen.getAllByTestId('map-pin')).toHaveLength(1));
  });

  it('does not show the photos coverage line or filter chips when the catalog has no photos', async () => {
    respondWith({
      totalFiles: 1,
      locatedFiles: 1,
      totalPhotos: 0,
      locatedPhotos: 0,
      locations: [location({ fingerprint: 'fp-video' })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    expect(screen.queryByTestId('map-coverage-photos')).toBeNull();
  });

  it('shows a photo pin popover with a Collection action and no open-video button, and routes the click through onOpenPhoto', async () => {
    const onOpenPhoto = vi.fn();
    respondWith({
      totalFiles: 0,
      locatedFiles: 0,
      totalPhotos: 1,
      locatedPhotos: 1,
      locations: [location({ fingerprint: 'fp-photo', media: 'photo', fileName: 'a.jpg' })],
    });

    renderThemed(
      <MapView active focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={onOpenPhoto} />,
    );

    await waitFor(() => expect(screen.getByTestId('map-pin')).toBeDefined());
    fireEvent.click(screen.getByTestId('map-pin'));

    await waitFor(() => expect(screen.getByTestId('map-open-photo')).toBeDefined());
    expect(screen.queryByTestId('map-open-video')).toBeNull();
    fireEvent.click(screen.getByTestId('map-open-photo'));
    expect(onOpenPhoto).toHaveBeenCalledWith('fp-photo');
  });
});

it('CP-06 renders only viewport clusters and keeps complete visible membership', () => {
  const locations = Array.from({ length: 1000 }, (_value, index) => location({ fingerprint: `far-${String(index)}`, lon: -170 + index * 0.3, lat: 40 }));
  locations.push(location({ fingerprint: 'center-a', lon: 0, lat: 0 }), location({ fingerprint: 'center-b', lon: 0, lat: 0 }));
  renderThemed(<MapCanvas locations={locations} initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 4096 }} focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />);
  expect(screen.queryAllByTestId('map-pin')).toHaveLength(0);
  expect(screen.getAllByTestId('map-cluster')).toHaveLength(1);
  expect(screen.getByTestId('map-cluster').textContent).toBe('2');
});


it('keeps the non-modal popover anchored across zoom and closes on close button or Escape', () => {
  const popover = vi.spyOn(popoverModule, 'MapPinPopover');
  onTestFinished(() => popover.mockRestore());
  renderThemed(<MapCanvas locations={[location({ fingerprint: 'fp-1', fileName: 'one.mp4', lat: 0, lon: 10 }), location({ fingerprint: 'fp-2', fileName: 'two.mp4', lat: 0, lon: 18 })]} initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 4 }} focusFingerprint={null} onFocusConsumed={vi.fn()} onOpenPreview={vi.fn()} onOpenPhoto={vi.fn()} />);
  const originalPin = screen.getByLabelText('one.mp4');
  fireEvent.click(originalPin);
  expect(screen.getByTestId('map-pin-popover')).toBeDefined();
  fireEvent.click(screen.getByTestId('map-zoom-out'));
  expect(originalPin.isConnected).toBe(false);
  const props = z.object({
    anchor: z.object({ x: z.number(), y: z.number() }).nullable(),
  }).parse(popover.mock.calls.at(-1)?.[0]);
  expect(props.anchor).not.toBeNull();
  expect(screen.getByTestId('map-pin-coordinates')).toBeDefined();

  fireEvent.click(screen.getByTestId('map-pin-close'));
  expect(screen.queryByTestId('map-pin-popover')).toBeNull();

  fireEvent.click(screen.getByTestId('map-zoom-in'));
  fireEvent.click(screen.getByLabelText('one.mp4'));
  expect(screen.getByTestId('map-pin-popover')).toBeDefined();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('map-pin-popover')).toBeNull();
});

it('clamps MapPinPopover within the canvas bounds when a tall card opens near the upper half', () => {
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 320 });
  onTestFinished(() => {
    if (originalOffsetHeight !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    else Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
  });
  renderThemed(
    <popoverModule.MapPinPopover
      anchor={{ x: 400, y: 240 }}
      canvasSize={{ width: 800, height: 600 }}
      location={location({ media: 'photo', thumbPath: '/var/tmp/thumbs/p1.jpg' })}
      onClose={vi.fn()}
      onOpenPreview={vi.fn()}
      onOpenPhoto={vi.fn()}
    />,
  );
  const popover = screen.getByTestId('map-pin-popover');
  const topPx = Number.parseFloat(popover.style.top);
  expect(topPx).toBeGreaterThanOrEqual(12);
  expect(topPx + 320).toBeLessThanOrEqual(600 - 12);
  expect(popover.style.transform).toBe('translateX(-50%)');
});

describe('MapCanvas wheel zoom', () => {
  const pinPosition = (label: string): { x: number; y: number } => {
    const wrapper = screen.getByLabelText(label).parentElement;
    if (wrapper === null) throw new Error(`Missing pin wrapper for ${label}`);
    return {
      x: Number.parseFloat(wrapper.style.left),
      y: Number.parseFloat(wrapper.style.top),
    };
  };

  const pinDistance = (first: { x: number; y: number }, second: { x: number; y: number }): number =>
    Math.hypot(second.x - first.x, second.y - first.y);

  const renderTwoPinCanvas = (offset = { left: 140, top: 90 }) => {
    renderThemed(
      <MapCanvas
        locations={[
          location({ fingerprint: 'fp-a', fileName: 'north-east.mp4', lat: 20, lon: 40 }),
          location({ fingerprint: 'fp-b', fileName: 'south-west.mp4', lat: -20, lon: -40 }),
        ]}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const canvas = screen.getByTestId('map-canvas');
    const rectSpy = vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: offset.left,
      y: offset.top,
      left: offset.left,
      top: offset.top,
      right: offset.left + 800,
      bottom: offset.top + 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });
    onTestFinished(() => rectSpy.mockRestore());
    return { canvas, offset };
  };

  it('zooms proportionally on a small wheel delta instead of doubling', () => {
    const { canvas, offset } = renderTwoPinCanvas();
    const beforeA = pinPosition('north-east.mp4');
    const beforeB = pinPosition('south-west.mp4');
    const beforeDist = pinDistance(beforeA, beforeB);

    const event = new WheelEvent('wheel', {
      deltaY: -50,
      deltaMode: 0,
      clientX: offset.left + 400,
      clientY: offset.top + 300,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      canvas.dispatchEvent(event);
    });

    const afterDist = pinDistance(pinPosition('north-east.mp4'), pinPosition('south-west.mp4'));
    expect(event.defaultPrevented).toBe(true);
    expect(afterDist / beforeDist).toBeCloseTo(2 ** 0.1, 4);
  });

  it('keeps a pin under the pointer when the map container is offset in the window', () => {
    const { canvas, offset } = renderTwoPinCanvas({ left: 220, top: 130 });
    const beforeA = pinPosition('north-east.mp4');
    const beforeB = pinPosition('south-west.mp4');
    const beforeDist = pinDistance(beforeA, beforeB);

    const event = new WheelEvent('wheel', {
      deltaY: -200,
      deltaMode: 0,
      clientX: offset.left + beforeA.x,
      clientY: offset.top + beforeA.y,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      canvas.dispatchEvent(event);
    });

    const afterA = pinPosition('north-east.mp4');
    const afterB = pinPosition('south-west.mp4');
    expect(afterA.x).toBeCloseTo(beforeA.x, 4);
    expect(afterA.y).toBeCloseTo(beforeA.y, 4);
    expect(pinDistance(afterA, afterB) / beforeDist).toBeCloseTo(2 ** 0.4, 4);
  });

  it('accumulates two wheel events in one batch while keeping the pin under the pointer', () => {
    const { canvas, offset } = renderTwoPinCanvas({ left: 140, top: 90 });
    const beforeA = pinPosition('north-east.mp4');
    const beforeB = pinPosition('south-west.mp4');
    const beforeDist = pinDistance(beforeA, beforeB);

    act(() => {
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -100,
        deltaMode: 0,
        clientX: offset.left + beforeA.x,
        clientY: offset.top + beforeA.y,
        bubbles: true,
        cancelable: true,
      }));
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -150,
        deltaMode: 0,
        clientX: offset.left + beforeA.x,
        clientY: offset.top + beforeA.y,
        bubbles: true,
        cancelable: true,
      }));
    });

    const afterA = pinPosition('north-east.mp4');
    const afterB = pinPosition('south-west.mp4');
    expect(afterA.x).toBeCloseTo(beforeA.x, 4);
    expect(afterA.y).toBeCloseTo(beforeA.y, 4);
    expect(pinDistance(afterA, afterB) / beforeDist).toBeCloseTo(2 ** 0.5, 4);
  });

  it('changes nothing on a horizontal wheel scroll with deltaY 0', () => {
    const { canvas, offset } = renderTwoPinCanvas();
    const beforeA = pinPosition('north-east.mp4');
    const beforeB = pinPosition('south-west.mp4');

    const event = new WheelEvent('wheel', {
      deltaX: 120,
      deltaY: 0,
      deltaMode: 0,
      clientX: offset.left + beforeA.x,
      clientY: offset.top + beforeA.y,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      canvas.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(pinPosition('north-east.mp4')).toEqual(beforeA);
    expect(pinPosition('south-west.mp4')).toEqual(beforeB);
  });

  it.each([
    { away: 'ArrowLeft', back: 'ArrowRight', lat: 0, lon: -100 },
    { away: 'ArrowRight', back: 'ArrowLeft', lat: 0, lon: 100 },
    { away: 'ArrowUp', back: 'ArrowDown', lat: 60, lon: 0 },
    { away: 'ArrowDown', back: 'ArrowUp', lat: -60, lon: 0 },
  ])('leaves a pin and a group outside the view out of the tab order until they come back: $away', ({ away, back, lat, lon }) => {
    renderThemed(
      <MapCanvas
        locations={[
          location({ fingerprint: 'fp-pin', fileName: 'alone.mp4', lat: lat === 0 ? 20 : lat, lon: lon === 0 ? 40 : lon }),
          location({ fingerprint: 'fp-group-a', fileName: 'group-a.mp4', lat: lat === 0 ? -20 : lat, lon: lon === 0 ? -40 : lon }),
          location({ fingerprint: 'fp-group-b', fileName: 'group-b.mp4', lat: lat === 0 ? -20 : lat, lon: lon === 0 ? -40 : lon }),
        ]}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const tabStops = () => [screen.getByTestId('map-pin').tabIndex, screen.getByTestId('map-cluster').tabIndex];
    const pan = (key: string) => {
      for (let step = 0; step < 2; step += 1) fireEvent.keyDown(screen.getByTestId('map-canvas'), { key });
    };
    expect(tabStops()).toEqual([0, 0]);

    pan(away);
    expect(tabStops()).toEqual([-1, -1]);

    pan(back);
    expect(tabStops()).toEqual([0, 0]);
  });

  it('keeps the zoom button doubling around the map center', () => {
    renderTwoPinCanvas();
    const beforeA = pinPosition('north-east.mp4');
    const beforeB = pinPosition('south-west.mp4');
    const beforeDist = pinDistance(beforeA, beforeB);

    fireEvent.click(screen.getByTestId('map-zoom-in'));

    const afterA = pinPosition('north-east.mp4');
    const afterB = pinPosition('south-west.mp4');
    expect(pinDistance(afterA, afterB) / beforeDist).toBeCloseTo(2, 4);
    expect((afterA.x + afterB.x) / 2).toBeCloseTo(400, 4);
    expect((afterA.y + afterB.y) / 2).toBeCloseTo(300, 4);
  });
});

describe('MapCanvas keyboard focus', () => {
  const pressActiveKey = (key: string) => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  };

  it('moves focus to the map container when a focused pin pans out of the rendered margin so arrow keys still pan', () => {
    renderThemed(
      <MapCanvas
        locations={[location({ fingerprint: 'fp-left', fileName: 'left-edge.mp4', lat: 0, lon: -100 })]}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const canvas = screen.getByTestId('map-canvas');
    const focusSpy = vi.spyOn(canvas, 'focus');
    const pin = screen.getByTestId('map-pin');
    act(() => {
      pin.focus();
    });
    expect(document.activeElement).toBe(pin);

    pressActiveKey('ArrowLeft');
    expect(pin.isConnected).toBe(true);
    expect(document.activeElement).toBe(pin);

    let steps = 1;
    while (screen.queryByTestId('map-pin') !== null && steps < 10) {
      pressActiveKey('ArrowLeft');
      steps += 1;
    }

    expect(pin.isConnected).toBe(false);
    expect(screen.queryByTestId('map-pin')).toBeNull();
    expect(document.activeElement).toBe(canvas);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    for (let step = 0; step < steps; step += 1) pressActiveKey('ArrowRight');
    const returnedPin = screen.getByTestId('map-pin');
    expect(returnedPin.tabIndex).toBe(0);
  });

  it('moves focus to the map container when a focused cluster splits on + or Enter', async () => {
    const user = userEvent.setup();
    const pair = [
      location({ fingerprint: 'fp-1', fileName: 'one.mp4', lat: 0, lon: 10 }),
      location({ fingerprint: 'fp-2', fileName: 'two.mp4', lat: 0, lon: 18 }),
    ];
    const first = renderThemed(
      <MapCanvas
        locations={pair}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const canvas = screen.getByTestId('map-canvas');
    const cluster = screen.getByTestId('map-cluster');
    act(() => {
      cluster.focus();
    });

    pressActiveKey('+');
    expect(cluster.isConnected).toBe(false);
    expect(screen.getAllByTestId('map-pin')).toHaveLength(2);
    expect(document.activeElement).toBe(canvas);

    pressActiveKey('-');
    expect(screen.getByTestId('map-cluster')).toBeDefined();
    first.unmount();

    renderThemed(
      <MapCanvas
        locations={pair}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const enterCanvas = screen.getByTestId('map-canvas');
    const enterCluster = screen.getByTestId('map-cluster');
    act(() => {
      enterCluster.focus();
    });
    await user.keyboard('{Enter}');
    expect(enterCluster.isConnected).toBe(false);
    expect(screen.getAllByTestId('map-pin')).toHaveLength(2);
    expect(document.activeElement).toBe(enterCanvas);
  });

  it('moves focus to the map container when a focused pin merges into a cluster on -', () => {
    renderThemed(
      <MapCanvas
        locations={[
          location({ fingerprint: 'fp-1', fileName: 'one.mp4', lat: 0, lon: 10 }),
          location({ fingerprint: 'fp-2', fileName: 'two.mp4', lat: 0, lon: 18 }),
        ]}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 4 }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    const canvas = screen.getByTestId('map-canvas');
    const pin = screen.getByLabelText('one.mp4');
    act(() => {
      pin.focus();
    });
    expect(document.activeElement).toBe(pin);

    pressActiveKey('-');
    expect(pin.isConnected).toBe(false);
    expect(screen.getByTestId('map-cluster')).toBeDefined();
    expect(document.activeElement).toBe(canvas);

    pressActiveKey('+');
    expect(screen.getAllByTestId('map-pin')).toHaveLength(2);
  });

  const at = (x: number, y: number, fileName: string) =>
    location({ fingerprint: `fp-${fileName}`, fileName, ...unproject({ x, y }) });

  const renderAt = (scale: number, locations: ReturnType<typeof location>[]) => {
    renderThemed(
      <MapCanvas
        locations={locations}
        initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale }}
        focusFingerprint={null}
        onFocusConsumed={vi.fn()}
        onOpenPreview={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    );
    return screen.getByTestId('map-canvas');
  };

  it('never hands the focus of a split group to another group that lands in the same grid cell', () => {
    const canvas = renderAt(1, [
      at(0.48, 0.48, 'a.mp4'), at(0.55, 0.55, 'b.mp4'), at(0.275, 0.275, 'c.mp4'), at(0.276, 0.276, 'd.mp4'),
    ]);
    const focused = screen.getAllByTestId('map-cluster')
      .find((group) => Number.parseFloat(group.style.left) > 300);
    if (focused === undefined) throw new Error('Expected the central group');
    act(() => {
      focused.focus();
    });

    pressActiveKey('+');

    expect(screen.getByLabelText('a.mp4')).toBeDefined();
    expect(screen.getByTestId('map-cluster')).not.toBe(focused);
    expect(document.activeElement).toBe(canvas);
  });

  it.each([['left', 0.525, 0.55], ['right', 0.55, 0.525]])('moves focus to the map when a focused group only loses the file on its %s', (_side, lone, pair) => {
    const canvas = renderAt(2, [
      at(lone, 0.51, 'z-lone.mp4'), at(pair, 0.51, 'pair-a.mp4'), at(pair, 0.511, 'pair-b.mp4'),
    ]);
    const trio = screen.getByTestId('map-cluster');
    expect(trio.textContent).toBe('3');
    act(() => {
      trio.focus();
    });

    pressActiveKey('+');

    expect(screen.getByLabelText('z-lone.mp4')).toBeDefined();
    expect(screen.getByTestId('map-cluster').textContent).toBe('2');
    expect(document.activeElement).toBe(canvas);
  });

  it('moves focus to the map when a resize swaps a file in the focused group', () => {
    let resize: (height: number) => void = () => undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {
        resize = (height) => callback([{ contentRect: { width: 800, height } }]);
      }
      observe() { return undefined; }
      disconnect() { return undefined; }
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const canvas = renderAt(2, [at(0.51, 0.5, 'a.mp4'), at(0.48, 0.5, 'b.mp4'), at(0.54, 0.5, 'c.mp4')]);
    act(() => resize(600));
    const group = screen.getByTestId('map-cluster');
    expect(screen.getByLabelText('c.mp4')).toBeDefined();
    act(() => {
      group.focus();
    });

    act(() => resize(602));
    expect(screen.getByLabelText('c.mp4')).toBeDefined();
    expect(document.activeElement).toBe(group);

    act(() => resize(605));
    expect(screen.getByLabelText('b.mp4')).toBeDefined();
    expect(document.activeElement).toBe(canvas);
  });

  it.each([0.2, 0.3, 0.7, 0.8])('moves focus to the map when a refresh swaps a file in the focused group, but not when it adds a pin at %s', (farX) => {
    const [a, b, c, far, d] = [at(0.51, 0.5, 'a.mp4'), at(0.511, 0.5, 'b.mp4'), at(0.509, 0.5, 'c.mp4'), at(farX, 0.5, 'far.mp4'), at(0.512, 0.5, 'd.mp4')];
    const Harness = () => {
      const [items, setItems] = useState([a, b, d]);
      return (
        <>
          <button type="button" data-testid="add-far" onClick={() => setItems([a, b, d, far])}>Add</button>
          <button type="button" data-testid="swap" onClick={() => setItems([a, c, d])}>Swap</button>
          <MapCanvas
            locations={items}
            initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
            focusFingerprint={null}
            onFocusConsumed={vi.fn()}
            onOpenPreview={vi.fn()}
            onOpenPhoto={vi.fn()}
          />
        </>
      );
    };
    renderThemed(<Harness />);
    const group = screen.getByTestId('map-cluster');
    act(() => {
      group.focus();
    });

    fireEvent.click(screen.getByTestId('add-far'));
    expect(screen.getByLabelText('far.mp4')).toBeDefined();
    expect(document.activeElement).toBe(group);

    fireEvent.click(screen.getByTestId('swap'));
    expect(document.activeElement).toBe(screen.getByTestId('map-canvas'));
  });

  it('keeps focus on the same pin through a zoom, even when another pin takes over its grid cell', () => {
    renderAt(1, [at(0.52, 0.52, 'focused.mp4'), at(0.26, 0.26, 'other.mp4')]);
    const pin = screen.getByLabelText('focused.mp4');
    act(() => {
      pin.focus();
    });

    pressActiveKey('+');

    expect(screen.getByLabelText('focused.mp4')).toBe(pin);
    expect(document.activeElement).toBe(pin);
    pressActiveKey('-');
    expect(document.activeElement).toBe(pin);
  });

  it('does not take focus from an element outside the map when markers are removed', () => {
    const Harness = () => {
      const [items, setItems] = useState([location({ fingerprint: 'fp-1', fileName: 'one.mp4', lat: 0, lon: 10 })]);
      return (
        <>
          <button type="button" data-testid="outside-button" onClick={() => setItems([])}>Outside</button>
          <MapCanvas
            locations={items}
            initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
            focusFingerprint={null}
            onFocusConsumed={vi.fn()}
            onOpenPreview={vi.fn()}
            onOpenPhoto={vi.fn()}
          />
        </>
      );
    };
    renderThemed(<Harness />);
    const canvas = screen.getByTestId('map-canvas');
    const outside = screen.getByTestId('outside-button');
    const pin = screen.getByTestId('map-pin');
    act(() => {
      pin.focus();
      outside.focus();
    });
    expect(document.activeElement).toBe(outside);

    fireEvent.click(outside);

    expect(canvas.isConnected).toBe(true);
    expect(pin.isConnected).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it('does not take focus from a zoom button, the pin popover, or an unfocused page when markers are removed', () => {
    const Harness = () => {
      const [items, setItems] = useState([
        location({ fingerprint: 'fp-1', fileName: 'one.mp4', lat: 0, lon: 10 }),
        location({ fingerprint: 'fp-2', fileName: 'two.mp4', lat: 0, lon: 18 }),
      ]);
      return (
        <>
          <button type="button" data-testid="clear-pins" onClick={() => setItems([])}>Clear</button>
          <MapCanvas
            locations={items}
            initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
            focusFingerprint={null}
            onFocusConsumed={vi.fn()}
            onOpenPreview={vi.fn()}
            onOpenPhoto={vi.fn()}
          />
        </>
      );
    };
    renderThemed(<Harness />);
    const canvas = screen.getByTestId('map-canvas');
    expect(document.activeElement).not.toBe(canvas);

    const zoomIn = screen.getByTestId('map-zoom-in');
    const zoomOut = screen.getByTestId('map-zoom-out');
    fireEvent.click(zoomIn);
    const firstPin = screen.getByLabelText('one.mp4');
    act(() => {
      firstPin.focus();
      zoomOut.focus();
    });
    fireEvent.click(zoomOut);
    expect(firstPin.isConnected).toBe(false);
    expect(document.activeElement).toBe(zoomOut);

    fireEvent.click(zoomIn);
    const secondPin = screen.getByLabelText('one.mp4');
    fireEvent.click(secondPin);
    const closePopover = screen.getByTestId('map-pin-close');
    act(() => {
      closePopover.focus();
    });
    fireEvent.click(zoomOut);
    expect(secondPin.isConnected).toBe(false);
    expect(document.activeElement).toBe(closePopover);

    fireEvent.click(closePopover);
    fireEvent.click(zoomIn);
    const thirdPin = screen.getByLabelText('one.mp4');
    act(() => {
      thirdPin.focus();
      thirdPin.blur();
    });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByTestId('clear-pins'));
    expect(canvas.isConnected).toBe(true);
    expect(thirdPin.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps focus on a still-rendered marker when an unfocused marker is removed, and does not steal focus on remount', () => {
    const Harness = () => {
      const [remountKey, setRemountKey] = useState(0);
      return (
        <>
          <button type="button" data-testid="remount-map" onClick={() => setRemountKey((value) => value + 1)}>Remount</button>
          <MapCanvas
            key={remountKey}
            locations={[
              location({ fingerprint: 'fp-left', fileName: 'left-edge.mp4', lat: 0, lon: -100 }),
              location({ fingerprint: 'fp-center', fileName: 'center.mp4', lat: 0, lon: 0 }),
            ]}
            initialViewport={{ width: 800, height: 600, centerX: 0.5, centerY: 0.5, scale: 2 }}
            focusFingerprint={null}
            onFocusConsumed={vi.fn()}
            onOpenPreview={vi.fn()}
            onOpenPhoto={vi.fn()}
          />
        </>
      );
    };
    renderThemed(<Harness />);
    const leftPin = screen.getByLabelText('left-edge.mp4');
    const centerPin = screen.getByLabelText('center.mp4');
    act(() => {
      centerPin.focus();
    });

    for (let step = 0; step < 4; step += 1) pressActiveKey('ArrowLeft');
    expect(leftPin.isConnected).toBe(false);
    expect(centerPin.isConnected).toBe(true);
    expect(document.activeElement).toBe(centerPin);

    fireEvent.click(screen.getByTestId('remount-map'));
    const remountedCanvas = screen.getByTestId('map-canvas');
    expect(document.activeElement).not.toBe(remountedCanvas);
  });
});
