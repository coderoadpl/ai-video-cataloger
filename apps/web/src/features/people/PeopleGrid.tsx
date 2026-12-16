import { isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, useTheme } from '@mui/material';

import { windowedRange } from '../../components/ui/use-windowed-list.js';

interface PeopleGridProps {
  children: readonly ReactNode[];
}

const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
  gap: 1.5,
} as const;

const scrollParentOf = (element: HTMLElement): HTMLElement | null => {
  let parent = element.parentElement;
  while (parent !== null) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
    parent = parent.parentElement;
  }
  return null;
};

const WindowedPeopleGrid = ({ children }: PeopleGridProps) => {
  const theme = useTheme();
  const gap = Number.parseFloat(theme.spacing(1.5));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rowObserver = useRef<ResizeObserver | null>(null);
  const lastRowObserver = useRef<ResizeObserver | null>(null);
  const [lastRow, setLastRow] = useState<{ columns: number; count: number; height: number } | null>(null);
  const [width, setWidth] = useState(800);
  const [rowHeight, setRowHeight] = useState(220);
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const columns = Math.max(1, Math.floor((width + gap) / (180 + gap)));
  const rowCount = Math.ceil(children.length / columns);
  const lastHeight = lastRow?.columns === columns && lastRow.count === children.length ? lastRow.height : rowHeight;
  const rowHeights = useMemo(() => Array.from({ length: rowCount }, (_, index) =>
    index === rowCount - 1 ? lastHeight : rowHeight + gap), [rowCount, rowHeight, lastHeight, gap]);
  const range = useMemo(() => windowedRange({
    rowHeights, scrollTop: viewport.top, viewportHeight: viewport.height, overscan: 3,
  }), [rowHeights, viewport]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return undefined;
    const parent = scrollParentOf(container);
    const target = parent ?? window;
    const measure = (): void => {
      const bounds = container.getBoundingClientRect();
      if (bounds.width > 0) setWidth(bounds.width);
      const top = parent === null ? 0 : parent.getBoundingClientRect().top + parent.clientTop;
      const height = parent === null ? window.innerHeight : parent.clientHeight;
      setViewport((current) => {
        const nextTop = Math.max(0, top - bounds.top);
        const nextHeight = Math.max(0, height - Math.max(0, bounds.top - top));
        return current.top === nextTop && current.height === nextHeight
          ? current : { top: nextTop, height: nextHeight };
      });
    };
    measure();
    target.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(container);
    if (container.parentElement !== null) observer?.observe(container.parentElement);
    if (parent !== null) observer?.observe(parent);
    return () => {
      target.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);

  const measureRow = useCallback((element: HTMLDivElement | null) => {
    rowObserver.current?.disconnect();
    rowObserver.current = null;
    if (element === null) return;
    const measure = (): void => {
      const card = element.querySelector('.people-card');
      const height = card?.getBoundingClientRect().height ?? 0;
      if (height > 0) setRowHeight(height);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    rowObserver.current = new ResizeObserver(measure);
    rowObserver.current.observe(element);
  }, []);

  const measureLastRow = useCallback((element: HTMLDivElement | null) => {
    lastRowObserver.current?.disconnect();
    lastRowObserver.current = null;
    if (element === null) return;
    const measure = (): void => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) setLastRow((current) => current?.columns === columns && current.count === children.length && current.height === height
        ? current : { columns, count: children.length, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    lastRowObserver.current = new ResizeObserver(measure);
    lastRowObserver.current.observe(element);
  }, [columns, children.length]);

  const indexes = Array.from({ length: range.end - range.start }, (_, index) => range.start + index);
  const focusedRow = focusedIndex === null ? null : Math.floor(focusedIndex / columns);
  if (focusedRow !== null && focusedRow < rowCount && !indexes.includes(focusedRow)) indexes.push(focusedRow);

  return (
    <Box ref={containerRef} data-testid="people-grid" sx={{ position: 'relative' }} style={{ height: range.totalHeight }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedIndex(null);
      }}>
      {indexes.map((index) => (
        <Box key={index} ref={index === rowCount - 1 ? measureLastRow : index === range.start ? measureRow : undefined} sx={gridStyle}
          style={{ position: 'absolute', top: index * (rowHeight + gap), left: 0, right: 0 }}>
          {children.slice(index * columns, (index + 1) * columns).map((child, column) => (
            <Box
              key={isValidElement(child) && child.key !== null ? child.key : column}
              sx={{ display: 'contents' }}
              onFocus={() => setFocusedIndex(index * columns + column)}
            >
              {child}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  );
};

export const PeopleGrid = ({ children }: PeopleGridProps) => {
  const items = children.filter((child) => child !== null && child !== undefined && child !== false);
  return items.length > 60
    ? <WindowedPeopleGrid>{items}</WindowedPeopleGrid>
    : <Box sx={gridStyle} data-testid="people-grid">{items}</Box>;
};
