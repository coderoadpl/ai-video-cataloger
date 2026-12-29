import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { Box, ButtonBase, IconButton, useTheme } from '@mui/material';

import basemap from './basemap/land-110m.json' with { type: 'json' };
import { buildSpatialIndex, fitViewport, panViewport, project, toScreen, unitBounds, unwrapRing, visibleClusters, wheelZoomFactor, worldSizePx, zoomViewport, zoomViewportAtScreenPoint, type MapCluster, type Viewport } from './core/index.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { MapPinPopover } from './MapPinPopover.js';
import type { CatalogLocation } from './use-catalog-locations.js';
import { AddIcon, RemoveIcon, RestartAltIcon } from '../../components/ui/icons.js';

const FALLBACK_SIZE = { width: 800, height: 600 };
const VIEWPORT_PADDING_PX = 40;
const PAN_STEP_PX = 48;
const ZOOM_FACTOR = 2;

interface MapCanvasProps {
  locations: CatalogLocation[];
  focusFingerprint: string | null;
  onFocusConsumed: () => void;
  onOpenPreview: (location: CatalogLocation) => void;
  onOpenPhoto: (fingerprint: string) => void;
  initialViewport?: Viewport | undefined;
}

const landPolygons = basemap.polygons.map(unwrapRing).map((ring) => ring
  .map(([lon, lat]) => project({ lon: lon ?? 0, lat: lat ?? 0 }))
  .map((point) => `${point.x},${point.y}`).join(' '));

const worldCopyOffsetsPx = (viewport: Viewport): number[] => {
  const world = worldSizePx(viewport);
  return [-world, 0, world];
};

const isControlTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('button, [data-testid="map-pin-popover"]') !== null;

const isFocusLost = (active: Element | null, formerMarker: Element, ownerDocument: Document): boolean =>
  active === null
  || active === ownerDocument.body
  || active === ownerDocument.documentElement
  || active === formerMarker;

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

const metersPerPixel = (viewport: Viewport, lat: number): number => {
  const world = worldSizePx(viewport);
  if (world <= 0) return 1;
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / world;
};

const graticuleLines = (viewport: Viewport): { x1: number; y1: number; x2: number; y2: number }[] => {
  const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (let lon = -180; lon <= 180; lon += 30) {
    const top = toScreen(project({ lon, lat: 85 }), viewport);
    const bottom = toScreen(project({ lon, lat: -85 }), viewport);
    lines.push({ x1: top.x, y1: top.y, x2: bottom.x, y2: bottom.y });
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const left = toScreen(project({ lon: -180, lat }), viewport);
    const right = toScreen(project({ lon: 180, lat }), viewport);
    lines.push({ x1: left.x, y1: left.y, x2: right.x, y2: right.y });
  }
  return lines;
};

export const MapCanvas = ({
  locations,
  focusFingerprint,
  onFocusConsumed,
  onOpenPreview,
  onOpenPhoto,
  initialViewport,
}: MapCanvasProps) => {
  const theme = useTheme();
  const dictionary = useDictionary();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const focusedMarkerRef = useRef<{ element: HTMLButtonElement; key: string; ids: ReadonlySet<string> } | null>(null);
  const handleMarkerFocus = (event: FocusEvent<HTMLButtonElement>, { key, items }: { key: string; items: MapCluster['items'] }) => {
    focusedMarkerRef.current = { element: event.currentTarget, key, ids: new Set(items.map((item) => item.id)) };
  };
  const handleMarkerBlur = useCallback((event: FocusEvent<HTMLButtonElement>) => {
    if (focusedMarkerRef.current?.element === event.currentTarget) focusedMarkerRef.current = null;
  }, []);
  const [size, setSize] = useState(FALLBACK_SIZE);
  const [viewport, setViewport] = useState<Viewport>(
    () => initialViewport ?? fitViewport(unitBounds(locations.map((location) => project(location))), size.width, size.height, VIEWPORT_PADDING_PX),
  );
  const [selectedFingerprint, setSelectedFingerprint] = useState<string | null>(null);
  const pendingPan = useRef({ dx: 0, dy: 0 });
  const panFrame = useRef<number | null>(null);
  const applyPan = useCallback(() => {
    const { dx, dy } = pendingPan.current;
    pendingPan.current = { dx: 0, dy: 0 };
    panFrame.current = null;
    setViewport((current) => panViewport(current, dx, dy));
  }, []);
  useEffect(() => () => {
    if (panFrame.current !== null) cancelAnimationFrame(panFrame.current);
  }, []);
  const dragState = useRef<{ pointerId: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (node === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setSize(width > 0 && height > 0 ? { width, height } : FALLBACK_SIZE);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setViewport((current) => ({ ...current, width: size.width, height: size.height }));
  }, [size]);

  useEffect(() => {
    if (focusFingerprint === null) return;
    const target = locations.find((location) => location.fingerprint === focusFingerprint);
    if (target === undefined) return;
    const bounds = unitBounds([project(target)]);
    setViewport(fitViewport(bounds, size.width, size.height, VIEWPORT_PADDING_PX));
    setSelectedFingerprint(focusFingerprint);
    onFocusConsumed();
  }, [focusFingerprint, locations, size.width, size.height, onFocusConsumed]);

  const index = useMemo(
    () => buildSpatialIndex(locations.map((location) => ({
      id: location.fingerprint, lon: location.lon, lat: location.lat,
      approximate: location.source !== null && location.source !== 'camera',
    }))),
    [locations],
  );
  // Grid cell ids are reused by other files after a zoom, so markers are keyed by what they hold.
  // The order of files in a group depends on the whole catalog, hence the smallest id and not the first.
  const clusters = useMemo(() => visibleClusters(index, viewport).map((cluster) => ({
    ...cluster,
    key: `${String(cluster.count)}:${cluster.items.reduce((least, { id }) => (id < least ? id : least), cluster.items[0]?.id ?? '')}`,
    hasApproximate: cluster.items.some((item) => item.approximate === true),
    tabIndex: cluster.x >= 0 && cluster.x <= viewport.width && cluster.y >= 0 && cluster.y <= viewport.height ? 0 : -1,
  })), [index, viewport]);
  const world = worldSizePx(viewport);

  useLayoutEffect(() => {
    const focusedMarker = focusedMarkerRef.current;
    if (focusedMarker === null) return;
    const { element, key, ids } = focusedMarker;
    // The key only holds one file and the count, so a resize or a data refresh can swap the others.
    const rendered = element.isConnected ? clusters.find((cluster) => cluster.key === key) : undefined;
    if (rendered?.items.every((item) => ids.has(item.id)) === true) return;
    focusedMarkerRef.current = null;
    const container = containerRef.current;
    if (container === null || !container.isConnected) return;
    if (isFocusLost(container.ownerDocument.activeElement, element, container.ownerDocument)) {
      container.focus({ preventScroll: true });
    }
  }, [clusters]);

  const byFingerprint = useMemo(() => new Map(locations.map((location) => [location.fingerprint, location] as const)), [locations]);

  const zoomAtCenter = useCallback((factor: number) => {
    setViewport((current) => zoomViewport(current, factor, { x: current.centerX, y: current.centerY }));
  }, []);

  useEffect(() => {
    const node = containerRef.current;
    if (node === null) return undefined;
    const handleWheel = (event: WheelEvent) => {
      const popover = event.target instanceof Element
        ? event.target.closest('[data-testid="map-pin-popover"]')
        : null;
      if (popover instanceof HTMLElement && popover.scrollHeight > popover.clientHeight) {
        return;
      }
      event.preventDefault();
      const factor = wheelZoomFactor(event);
      if (factor === 1) return;
      const rect = node.getBoundingClientRect();
      const screenPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setViewport((current) => zoomViewportAtScreenPoint(current, factor, screenPoint));
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, []);

  const resetView = useCallback(() => {
    setViewport(fitViewport(unitBounds(locations.map((location) => project(location))), size.width, size.height, VIEWPORT_PADDING_PX));
  }, [locations, size]);

  const handleClusterClick = (cluster: MapCluster) => {
    const centroid = {
      lon: cluster.items.reduce((sum, item) => sum + item.lon, 0) / cluster.items.length,
      lat: cluster.items.reduce((sum, item) => sum + item.lat, 0) / cluster.items.length,
    };
    setViewport((current) => zoomViewport(current, ZOOM_FACTOR, project(centroid)));
  };

  const selectedLocation = selectedFingerprint === null ? null : byFingerprint.get(selectedFingerprint) ?? null;
  const selectedAnchor = useMemo(
    () => (selectedLocation === null ? null : toScreen(project(selectedLocation), viewport)),
    [selectedLocation, viewport],
  );

  useEffect(() => {
    if (selectedLocation === null) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
      setSelectedFingerprint(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedLocation]);

  return (
    <Box
      ref={containerRef}
      role="group"
      tabIndex={0}
      aria-label={dictionary.map.canvasLabel}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setSelectedFingerprint(null);
        else if (event.key === 'ArrowLeft') setViewport((current) => panViewport(current, -PAN_STEP_PX, 0));
        else if (event.key === 'ArrowRight') setViewport((current) => panViewport(current, PAN_STEP_PX, 0));
        else if (event.key === 'ArrowUp') setViewport((current) => panViewport(current, 0, -PAN_STEP_PX));
        else if (event.key === 'ArrowDown') setViewport((current) => panViewport(current, 0, PAN_STEP_PX));
        else if (event.key === '+' || event.key === '=') zoomAtCenter(ZOOM_FACTOR);
        else if (event.key === '-') zoomAtCenter(1 / ZOOM_FACTOR);
      }}
      onPointerDown={(event) => {
        if (isControlTarget(event.target)) return;
        dragState.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const drag = dragState.current;
        if (drag === null || drag.pointerId !== event.pointerId) return;
        const dx = event.clientX - drag.lastX;
        const dy = event.clientY - drag.lastY;
        const moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 5;
        dragState.current = { ...drag, lastX: event.clientX, lastY: event.clientY, moved };
        pendingPan.current.dx += dx;
        pendingPan.current.dy += dy;
        panFrame.current ??= requestAnimationFrame(applyPan);
      }}
      onPointerUp={(event) => {
        const drag = dragState.current;
        if (drag !== null && drag.pointerId === event.pointerId) {
          dragState.current = null;
          if (!drag.moved) setSelectedFingerprint(null);
        }
      }}
      sx={{ position: 'relative', flex: 1, minHeight: 320, outline: 'none', overflow: 'clip', touchAction: 'none' }}
      data-testid="map-canvas"
    >
      <Box
        component="svg"
        aria-hidden="true"
        width={size.width}
        height={size.height}
        sx={{ position: 'absolute', inset: 0, display: 'block' }}
      >
        <rect x={0} y={0} width={size.width} height={size.height} fill={theme.palette.map.canvas} />
        {graticuleLines(viewport).map((line) => (
          <line
            key={`${line.x1}-${line.y1}-${line.x2}-${line.y2}`}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            stroke={theme.palette.map.graticule}
            strokeWidth={1}
          />
        ))}
        {worldCopyOffsetsPx(viewport).map((offsetPx, copy) => (
          <g key={copy} transform={`translate(${offsetPx + viewport.width / 2 - viewport.centerX * world} ${viewport.height / 2 - viewport.centerY * world}) scale(${world})`}>
            {landPolygons.map((points, index) => (
              <polygon
                key={index}
                points={points}
                vectorEffect="non-scaling-stroke"
                fill={theme.palette.map.land}
                stroke={theme.palette.map.landBorder}
                strokeWidth={0.5}
              />
            ))}
          </g>
        ))}
      </Box>

      {clusters.map((cluster) => {
        if (cluster.count === 1) {
          const item = cluster.items[0];
          const location = item === undefined ? null : byFingerprint.get(item.id) ?? null;
          if (location === null) return null;
          const approximate = location.source !== null && location.source !== 'camera';
          const isPhoto = location.media === 'photo';
          const haloRadiusPx = approximate
            ? Math.min(64, Math.max(6, (location.accuracyM ?? 0) / metersPerPixel(viewport, location.lat)))
            : 0;
          return (
            <Box key={cluster.key} sx={{ position: 'absolute' }} style={{ left: cluster.x, top: cluster.y }}>
              {approximate && (
                <Box
                  aria-hidden="true"
                  data-testid="map-pin-accuracy-halo"
                  style={{ left: -haloRadiusPx, top: -haloRadiusPx, width: haloRadiusPx * 2, height: haloRadiusPx * 2 }}
                  sx={{
                    position: 'absolute',
                    borderRadius: '50%',
                    bgcolor: isPhoto ? theme.palette.map.pinPhotoHalo : theme.palette.map.pinApproximateHalo,
                    pointerEvents: 'none',
                  }}
                />
              )}
              <ButtonBase
                data-testid="map-pin"
                tabIndex={cluster.tabIndex}
                data-approximate={approximate}
                data-media={location.media}
                aria-label={location.finalName ?? location.fileName}
                onFocus={(event) => handleMarkerFocus(event, cluster)}
                onBlur={handleMarkerBlur}
                onClick={() => setSelectedFingerprint(location.fingerprint)}
                sx={{
                  position: 'absolute',
                  left: -8,
                  top: -16,
                  width: 16,
                  height: 16,
                  borderRadius: isPhoto ? '3px' : approximate ? '50%' : '50% 50% 50% 0',
                  transform: isPhoto || approximate ? undefined : 'rotate(-45deg)',
                  border: approximate
                    ? `2px solid ${isPhoto ? theme.palette.map.pinPhoto : theme.palette.map.pinApproximate}`
                    : undefined,
                  bgcolor: approximate
                    ? 'transparent'
                    : isPhoto
                      ? theme.palette.map.pinPhoto
                      : location.folder.online && !location.missing ? theme.palette.map.pin : theme.palette.map.pinMuted,
                }}
              />
            </Box>
          );
        }
        const clusterHasApproximate = cluster.hasApproximate;
        return (
          <ButtonBase
            key={cluster.key}
            data-testid="map-cluster"
            tabIndex={cluster.tabIndex}
            data-approximate={clusterHasApproximate}
            aria-label={dictionary.map.clusterLabel(cluster.count)}
            onFocus={(event) => handleMarkerFocus(event, cluster)}
            onBlur={handleMarkerBlur}
            onClick={() => handleClusterClick(cluster)}
            style={{ left: cluster.x - 16, top: cluster.y - 16 }}
            sx={{
              position: 'absolute',
              width: 32,
              height: 32,
              borderRadius: '50%',
              bgcolor: clusterHasApproximate ? 'transparent' : theme.palette.map.cluster,
              border: clusterHasApproximate ? `2px solid ${theme.palette.map.pinApproximate}` : undefined,
              color: clusterHasApproximate ? theme.palette.map.pinApproximate : theme.palette.map.clusterText,
              fontSize: '0.75rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {cluster.count}
          </ButtonBase>
        );
      })}

      <MapPinPopover
        anchor={selectedAnchor}
        canvasSize={size}
        location={selectedLocation}
        onClose={() => setSelectedFingerprint(null)}
        onOpenPreview={onOpenPreview}
        onOpenPhoto={onOpenPhoto}
      />

      <Box sx={{ position: 'absolute', bottom: 8, right: 8, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <IconButton
          size="small"
          aria-label={dictionary.map.zoomIn}
          data-testid="map-zoom-in"
          onClick={() => zoomAtCenter(ZOOM_FACTOR)}
        >
          <AddIcon fontSize="small" />
        </IconButton>
        <IconButton
          size="small"
          aria-label={dictionary.map.zoomOut}
          data-testid="map-zoom-out"
          onClick={() => zoomAtCenter(1 / ZOOM_FACTOR)}
        >
          <RemoveIcon fontSize="small" />
        </IconButton>
        <IconButton
          size="small"
          aria-label={dictionary.map.resetView}
          data-testid="map-reset"
          onClick={resetView}
        >
          <RestartAltIcon fontSize="small" />
        </IconButton>
      </Box>
    </Box>
  );
};
