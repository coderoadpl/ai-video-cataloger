import {
  useCallback,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type UIEvent,
} from 'react';

import { useWindowedList } from './use-windowed-list.js';

export interface ListRevealRequest {
  readonly key: string;
  readonly token: number;
}

export interface RevealScrollInput {
  rowTop: number;
  rowBottom: number;
  viewportHeight: number;
  scrollTop: number;
  totalContentHeight: number;
  mode: 'reveal' | 'keep-visible';
}

const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

const SCROLL_EPSILON = 1;

export const computeRevealScrollTop = ({
  rowTop,
  rowBottom,
  viewportHeight,
  scrollTop,
  totalContentHeight,
  mode,
}: RevealScrollInput): number | null => {
  if (viewportHeight <= 0) return null;
  const rowHeight = Math.max(0, rowBottom - rowTop);
  const maxScrollTop = Math.max(0, totalContentHeight - viewportHeight);
  const clamp = (value: number): number => Math.min(Math.max(0, value), maxScrollTop);

  if (rowHeight > viewportHeight) {
    const aligned = clamp(rowTop);
    return Math.abs(scrollTop - aligned) <= 0.5 ? null : aligned;
  }

  if (rowTop >= scrollTop && rowBottom <= scrollTop + viewportHeight) {
    return null;
  }

  if (mode === 'keep-visible') {
    if (rowTop < scrollTop) return clamp(rowTop);
    return clamp(rowBottom - viewportHeight);
  }

  return clamp(rowTop - Math.floor((viewportHeight - rowHeight) / 2));
};

const readVerticalPadding = (element: HTMLElement): { top: number; bottom: number } => {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return { top: 0, bottom: 0 };
  }
  const style = window.getComputedStyle(element);
  const top = Number.parseFloat(style.paddingTop);
  const bottom = Number.parseFloat(style.paddingBottom);
  return {
    top: Number.isFinite(top) ? Math.max(0, top) : 0,
    bottom: Number.isFinite(bottom) ? Math.max(0, bottom) : 0,
  };
};

type RevealStatus =
  | { phase: 'idle' }
  | { phase: 'pending'; token: number }
  | { phase: 'revealed'; token: number; key: string; lastViewportHeight: number; lastRowTop: number; lastRowBottom: number }
  | { phase: 'done'; token: number };

interface UseWindowedListRevealOptions {
  rowHeights: readonly number[];
  overscan?: number;
  revealRequest: ListRevealRequest | null;
  findRowIndex: (key: string) => number;
  onRevealSettled?: ((token: number) => void) | undefined;
}

export const useWindowedListReveal = ({
  rowHeights,
  overscan = 6,
  revealRequest,
  findRowIndex,
  onRevealSettled,
}: UseWindowedListRevealOptions) => {
  const {
    range,
    onScroll: onWindowedScroll,
    containerRef: setWindowedContainer,
    offsets,
    viewportHeight,
    elementRef,
    syncScrollTop,
  } = useWindowedList(rowHeights, overscan);

  const statusRef = useRef<RevealStatus>({ phase: 'idle' });
  const expectedProgrammaticScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);

  const cancelActiveReveal = useCallback(() => {
    const status = statusRef.current;
    if (status.phase === 'pending' || status.phase === 'revealed') {
      statusRef.current = { phase: 'done', token: status.token };
      onRevealSettled?.(status.token);
    }
  }, [onRevealSettled]);

  const releaseRevealed = useCallback(() => {
    if (statusRef.current.phase === 'revealed') cancelActiveReveal();
  }, [cancelActiveReveal]);

  const containerRef = useCallback((element: HTMLElement | null) => {
    setWindowedContainer(element);
    expectedProgrammaticScrollTopRef.current = null;
    lastScrollTopRef.current = element?.scrollTop ?? 0;
  }, [setWindowedContainer]);

  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    onWindowedScroll(event);
    const currentScrollTop = event.currentTarget.scrollTop;
    const expected = expectedProgrammaticScrollTopRef.current;
    if (expected !== null) {
      expectedProgrammaticScrollTopRef.current = null;
      lastScrollTopRef.current = currentScrollTop;
      if (Math.abs(currentScrollTop - expected) > SCROLL_EPSILON) {
        cancelActiveReveal();
      }
      return;
    }
    if (Math.abs(currentScrollTop - lastScrollTopRef.current) > 0.5) {
      const element = event.currentTarget;
      const padding = readVerticalPadding(element);
      const contentHeight = padding.top + (offsets[offsets.length - 1] ?? 0) + padding.bottom;
      const maxScrollTop = Math.max(0, contentHeight - element.clientHeight);
      // The browser clamps the offset itself once the list grows or its content gets shorter.
      const clampedByBrowser =
        lastScrollTopRef.current > maxScrollTop + SCROLL_EPSILON &&
        Math.abs(currentScrollTop - maxScrollTop) <= SCROLL_EPSILON;
      lastScrollTopRef.current = currentScrollTop;
      if (!clampedByBrowser) cancelActiveReveal();
    }
  }, [cancelActiveReveal, offsets, onWindowedScroll]);

  const onWheel = useCallback(() => {
    cancelActiveReveal();
  }, [cancelActiveReveal]);

  const onTouchMove = useCallback(() => {
    cancelActiveReveal();
  }, [cancelActiveReveal]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (SCROLL_KEYS.has(event.key)) cancelActiveReveal();
  }, [cancelActiveReveal]);

  const targetIndex = revealRequest === null ? -1 : findRowIndex(revealRequest.key);

  useLayoutEffect(() => {
    const applyProgrammaticScroll = (element: HTMLElement, nextScrollTop: number): void => {
      const previousScrollTop = element.scrollTop;
      if (Math.abs(nextScrollTop - previousScrollTop) <= 0.5) return;
      element.scrollTop = nextScrollTop;
      const appliedScrollTop = element.scrollTop;
      lastScrollTopRef.current = appliedScrollTop;
      if (Math.abs(appliedScrollTop - previousScrollTop) > 0.5) {
        expectedProgrammaticScrollTopRef.current = appliedScrollTop;
      }
      syncScrollTop(appliedScrollTop);
    };

    if (revealRequest === null) {
      statusRef.current = { phase: 'idle' };
      expectedProgrammaticScrollTopRef.current = null;
      return;
    }

    const element = elementRef.current;
    let status = statusRef.current;
    if (status.phase === 'idle' || status.token !== revealRequest.token) {
      status = { phase: 'pending', token: revealRequest.token };
      statusRef.current = status;
      expectedProgrammaticScrollTopRef.current = null;
      lastScrollTopRef.current = element?.scrollTop ?? 0;
    }

    if (status.phase === 'done') return;

    if (status.phase === 'revealed' && (status.key !== revealRequest.key || targetIndex < 0)) {
      cancelActiveReveal();
      return;
    }

    if (element === null || targetIndex < 0) return;
    const effectiveViewportHeight = element.clientHeight || viewportHeight;
    if (effectiveViewportHeight <= 0) return;

    const padding = readVerticalPadding(element);
    const rowTop = padding.top + (offsets[targetIndex] ?? 0);
    const rowBottom = padding.top + (offsets[targetIndex + 1] ?? 0);
    const layoutUnchanged =
      status.phase === 'revealed' &&
      effectiveViewportHeight >= status.lastViewportHeight &&
      rowTop === status.lastRowTop &&
      rowBottom === status.lastRowBottom;
    if (!layoutUnchanged) {
      const nextScrollTop = computeRevealScrollTop({
        rowTop,
        rowBottom,
        viewportHeight: effectiveViewportHeight,
        scrollTop: element.scrollTop,
        totalContentHeight: padding.top + (offsets[offsets.length - 1] ?? 0) + padding.bottom,
        mode: status.phase === 'pending' ? 'reveal' : 'keep-visible',
      });
      if (nextScrollTop !== null) applyProgrammaticScroll(element, nextScrollTop);
      if (status.phase === 'pending' && typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'nearest' });
      }
    }
    statusRef.current = {
      phase: 'revealed',
      token: revealRequest.token,
      key: revealRequest.key,
      lastViewportHeight: effectiveViewportHeight,
      lastRowTop: rowTop,
      lastRowBottom: rowBottom,
    };
  }, [cancelActiveReveal, elementRef, offsets, revealRequest, syncScrollTop, targetIndex, viewportHeight]);

  return {
    range,
    releaseRevealed,
    containerProps: {
      ref: containerRef,
      onScroll,
      onWheel,
      onTouchMove,
      onKeyDown,
    },
  };
};
