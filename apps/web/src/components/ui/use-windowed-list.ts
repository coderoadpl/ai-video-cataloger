import { useCallback, useMemo, useRef, useState, type UIEvent } from 'react';

export interface WindowedRangeInput {
  rowHeights: readonly number[];
  viewportHeight: number;
  scrollTop: number;
  overscan: number;
}

export interface WindowedRange {
  start: number;
  end: number;
  offsetTop: number;
  totalHeight: number;
}

const prefixOffsets = (rowHeights: readonly number[]): number[] => {
  const offsets = new Array<number>(rowHeights.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < rowHeights.length; index += 1) {
    offsets[index + 1] = (offsets[index] ?? 0) + Math.max(1, rowHeights[index] ?? 1);
  }
  return offsets;
};

const rangeFromOffsets = (
  offsets: readonly number[],
  viewportHeight: number,
  scrollTop: number,
  overscan: number,
): WindowedRange => {
  const count = offsets.length - 1;
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const totalHeight = offsets[count] ?? 0;
  const safeViewportHeight = Math.max(0, viewportHeight);
  const maxScrollTop = Math.max(0, totalHeight - safeViewportHeight);
  const clampedScrollTop = Math.min(Math.max(0, scrollTop), maxScrollTop);
  const viewportBottom = clampedScrollTop + safeViewportHeight;

  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((offsets[middle + 1] ?? 0) <= clampedScrollTop) low = middle + 1;
    else high = middle;
  }
  const firstVisible = low;
  low = 0;
  high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((offsets[middle] ?? 0) < viewportBottom) low = middle + 1;
    else high = middle;
  }
  const lastVisible = low;

  const start = Math.max(0, Math.min(firstVisible - safeOverscan, count));
  const end = Math.min(count, Math.max(lastVisible + safeOverscan, start));
  return { start, end, offsetTop: offsets[start] ?? 0, totalHeight };
};

export const windowedRange = ({ rowHeights, viewportHeight, scrollTop, overscan }: WindowedRangeInput): WindowedRange =>
  rangeFromOffsets(prefixOffsets(rowHeights), viewportHeight, scrollTop, overscan);

export const useWindowedList = (rowHeights: readonly number[], overscan = 6) => {
  const [viewportHeight, setViewportHeight] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const elementRef = useRef<HTMLElement | null>(null);

  const containerRef = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    elementRef.current = element;
    if (element === null) return;
    setViewportHeight(element.clientHeight);
    setScrollTop(element.scrollTop);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setViewportHeight(element.clientHeight);
      setScrollTop(element.scrollTop);
    });
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
    setViewportHeight(event.currentTarget.clientHeight);
  }, []);

  const syncScrollTop = useCallback((nextScrollTop: number) => {
    setScrollTop(nextScrollTop);
  }, []);

  const offsets = useMemo(() => prefixOffsets(rowHeights), [rowHeights]);
  const range = useMemo(
    () => rangeFromOffsets(offsets, viewportHeight, scrollTop, overscan),
    [offsets, overscan, scrollTop, viewportHeight],
  );
  return { range, onScroll, containerRef, offsets, viewportHeight, elementRef, syncScrollTop };
};
