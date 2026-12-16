import { useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, Chip, IconButton, Paper, Typography } from '@mui/material';

import { CloseIcon } from '../../components/ui/icons.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import { formatCoordinates } from '../../lib/format.js';
import { mediaUrl } from '../../lib/media-url.js';
import type { CatalogLocation } from './use-catalog-locations.js';

interface MapPinPopoverProps {
  anchor: { x: number; y: number } | null;
  canvasSize: { width: number; height: number };
  location: CatalogLocation | null;
  onClose: () => void;
  onOpenPreview: (location: CatalogLocation) => void;
  onOpenPhoto: (fingerprint: string) => void;
}

const POPOVER_HALF_WIDTH = 135;
const EDGE_MARGIN = 12;
const PIN_GAP_ABOVE = 20;
const PIN_GAP_BELOW = 12;
const ESTIMATED_CARD_HEIGHT = 360;

export const MapPinPopover = ({ anchor, canvasSize, location, onClose, onOpenPreview, onOpenPhoto }: MapPinPopoverProps) => {
  const dictionary = useDictionary();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const element = cardRef.current;
    if (element === null) return undefined;
    const measure = () => {
      const next = element.offsetHeight;
      if (next > 0) setMeasuredHeight(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [location?.fingerprint]);

  if (anchor === null || location === null) return null;
  if (anchor.x < 0 || anchor.x > canvasSize.width || anchor.y < 0 || anchor.y > canvasSize.height) return null;

  const clampedX = Math.min(
    Math.max(anchor.x, POPOVER_HALF_WIDTH + EDGE_MARGIN),
    Math.max(POPOVER_HALF_WIDTH + EDGE_MARGIN, canvasSize.width - POPOVER_HALF_WIDTH - EDGE_MARGIN),
  );
  const maxHeight = Math.max(140, canvasSize.height - EDGE_MARGIN * 2);
  const effectiveHeight = Math.min(measuredHeight ?? ESTIMATED_CARD_HEIGHT, maxHeight);
  const aboveTop = anchor.y - PIN_GAP_ABOVE - effectiveHeight;
  const belowTop = anchor.y + PIN_GAP_BELOW;
  const fitsAbove = aboveTop >= EDGE_MARGIN;
  const fitsBelow = belowTop + effectiveHeight <= canvasSize.height - EDGE_MARGIN;
  const preferredTop = fitsAbove
    ? aboveTop
    : fitsBelow
      ? belowTop
      : anchor.y >= canvasSize.height / 2
        ? aboveTop
        : belowTop;
  const maxTop = Math.max(EDGE_MARGIN, canvasSize.height - EDGE_MARGIN - effectiveHeight);
  const top = Math.min(Math.max(preferredTop, EDGE_MARGIN), maxTop);

  return (
    <Paper
      ref={cardRef}
      elevation={6}
      role="dialog"
      aria-label={location.finalName ?? location.fileName}
      data-testid="map-pin-popover"
      onWheel={(event) => {
        if (event.currentTarget.scrollHeight > event.currentTarget.clientHeight) {
          event.stopPropagation();
        }
      }}
      style={{
        left: clampedX,
        top,
        transform: 'translateX(-50%)',
      }}
      sx={{
        position: 'absolute',
        zIndex: 10,
        width: 260,
        maxWidth: 'calc(100% - 24px)',
        maxHeight,
        overflowY: 'auto',
        p: 2,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle2" noWrap title={location.finalName ?? location.fileName}>
            {location.finalName ?? location.fileName}
          </Typography>
          <Typography variant="caption" noWrap sx={{ display: 'block' }} title={location.folder.displayName}>
            {location.folder.displayName}
          </Typography>
        </Box>
        <IconButton
          size="small"
          aria-label={dictionary.common.close}
          data-testid="map-pin-close"
          onClick={onClose}
          sx={{ mt: -0.5, mr: -0.5 }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>
      {location.media === 'photo' && location.thumbPath !== null && (
        <Box
          component="img"
          src={mediaUrl(location.thumbPath, location.fingerprint)}
          alt=""
          data-testid="map-pin-photo-thumb"
          sx={{ width: '100%', maxHeight: 140, objectFit: 'cover', borderRadius: 1 }}
        />
      )}
      <Typography
        variant="caption"
        sx={{ fontFamily: 'ui-monospace, monospace' }}
        data-testid="map-pin-coordinates"
      >
        {formatCoordinates(location.lat, location.lon)}
      </Typography>
      {location.place !== null && (
        <Typography variant="caption" data-testid="map-pin-place">
          {[location.place.name, location.place.region, location.place.country].filter((value) => value !== null).join(' · ')}
        </Typography>
      )}
      {location.source !== null && (
        <Chip
          size="small"
          data-testid="map-pin-source-badge"
          label={location.source === 'camera'
            ? dictionary.map.source.camera
            : `${dictionary.map.source[location.source]}${location.accuracyM === null ? '' : ` ${dictionary.map.accuracy(Math.round(location.accuracyM))}`}`}
          sx={(theme) => ({
            alignSelf: 'flex-start',
            bgcolor: location.source === 'camera' ? theme.palette.status.completed.soft : theme.palette.map.pinApproximateHalo,
            color: location.source === 'camera' ? theme.palette.status.completed.main : theme.palette.map.pinApproximate,
          })}
        />
      )}
      {location.folder.online ? null : (
        <Chip
          size="small"
          label={dictionary.search.driveNotConnected}
          sx={(theme) => ({
            alignSelf: 'flex-start',
            bgcolor: theme.palette.status.notTracked.soft,
            color: theme.palette.status.notTracked.main,
          })}
        />
      )}
      {location.missing ? (
        <Chip
          size="small"
          label={dictionary.search.fileMissing}
          sx={(theme) => ({
            alignSelf: 'flex-start',
            bgcolor: theme.palette.status.notTracked.soft,
            color: theme.palette.status.notTracked.main,
          })}
        />
      ) : null}
      {location.media === 'photo' ? (
        <Button
          variant="contained"
          size="small"
          onClick={() => onOpenPhoto(location.fingerprint)}
          data-testid="map-open-photo"
        >
          {dictionary.map.showPhotosInCollection}
        </Button>
      ) : (
        <Button
          variant="contained"
          size="small"
          disabled={!location.folder.online}
          onClick={() => onOpenPreview(location)}
          data-testid="map-open-video"
        >
          {dictionary.map.openPreview}
        </Button>
      )}
    </Paper>
  );
};
