import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeRevealScrollTop,
  useWindowedListReveal,
  type ListRevealRequest,
} from './use-list-reveal.js';

interface HarnessRow {
  key: string;
  height: number;
}

const makeRows = (count: number, height = 96): HarnessRow[] =>
  Array.from({ length: count }, (_, index) => ({
    key: `/videos/v-${String(index).padStart(2, '0')}.mp4`,
    height,
  }));

const Harness = ({
  rows,
  revealRequest,
  onRevealSettled,
}: {
  rows: readonly HarnessRow[];
  revealRequest: ListRevealRequest | null;
  onRevealSettled?: (token: number) => void;
}) => {
  const rowHeights = rows.map((row) => row.height);
  const { range, containerProps, releaseRevealed } = useWindowedListReveal({
    rowHeights,
    revealRequest,
    findRowIndex: (key) => rows.findIndex((row) => row.key === key),
    onRevealSettled,
  });
  return (
    <div data-testid="reveal-list" {...containerProps}>
      <button type="button" onClick={releaseRevealed}>release</button>
      <div style={{ height: range.totalHeight }}>
        {rows.slice(range.start, range.end).map((row) => (
          <button type="button" key={row.key} data-testid="reveal-row" data-row-key={row.key}>
            {row.key}
          </button>
        ))}
      </div>
    </div>
  );
};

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

describe('computeRevealScrollTop', () => {
  it('returns null when the whole row is already visible', () => {
    expect(computeRevealScrollTop({
      rowTop: 96,
      rowBottom: 192,
      viewportHeight: 385,
      scrollTop: 0,
      totalContentHeight: 1920,
      mode: 'reveal',
    })).toBeNull();
  });

  it('returns null when viewportHeight is zero', () => {
    expect(computeRevealScrollTop({
      rowTop: 960,
      rowBottom: 1056,
      viewportHeight: 0,
      scrollTop: 0,
      totalContentHeight: 1920,
      mode: 'reveal',
    })).toBeNull();
  });

  it('centers an off-screen row and guarantees the whole row is visible', () => {
    const next = computeRevealScrollTop({
      rowTop: 960,
      rowBottom: 1056,
      viewportHeight: 385,
      scrollTop: 0,
      totalContentHeight: 1920,
      mode: 'reveal',
    });
    expect(next).not.toBeNull();
    if (next === null) throw new Error('expected a scroll offset');
    expect(next).toBeLessThanOrEqual(960);
    expect(next + 385).toBeGreaterThanOrEqual(1056);
  });

  it('adjusts minimally in keep-visible mode when the viewport shrinks', () => {
    expect(computeRevealScrollTop({
      rowTop: 288,
      rowBottom: 384,
      viewportHeight: 357,
      scrollTop: 0,
      totalContentHeight: 1920,
      mode: 'keep-visible',
    })).toBe(27);
  });

  it('aligns the top of a row that is taller than the viewport', () => {
    expect(computeRevealScrollTop({
      rowTop: 200,
      rowBottom: 350,
      viewportHeight: 100,
      scrollTop: 0,
      totalContentHeight: 1000,
      mode: 'reveal',
    })).toBe(200);
  });
});

describe('useWindowedListReveal', () => {
  let layout: LayoutController;
  let restoreLayout: () => void;

  beforeEach(() => {
    const stub = installLayoutStub(385);
    layout = stub.controller;
    restoreLayout = stub.restore;
  });

  afterEach(() => {
    restoreLayout();
  });

  it('waits until the target row exists and then scrolls so the whole row is visible', () => {
    const targetKey = '/videos/v-15.mp4';
    const { rerender } = render(
      <Harness rows={makeRows(3)} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);

    rerender(<Harness rows={makeRows(20)} revealRequest={{ key: targetKey, token: 1 }} />);

    const rowTop = 15 * 96;
    const rowBottom = 16 * 96;
    expect(list.scrollTop).toBeLessThanOrEqual(rowTop);
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(rowBottom);
    expect(list.querySelector(`[data-row-key="${targetKey}"]`)).not.toBeNull();
  });

  it('does not move when the requested row is already fully visible', () => {
    render(<Harness rows={makeRows(20)} revealRequest={{ key: '/videos/v-01.mp4', token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);
  });

  it.each([
    ['wheel', (list: HTMLElement) => { fireEvent.wheel(list, { deltaY: 120 }); }],
    ['touch', (list: HTMLElement) => { fireEvent.touchMove(list); }],
    ['scrollbar drag', (list: HTMLElement) => { list.scrollTop = 140; fireEvent.scroll(list); }],
    ['keyboard in the list', (list: HTMLElement) => {
      const firstRow = list.querySelector('[data-testid="reveal-row"]');
      expect(firstRow).not.toBeNull();
      if (firstRow === null) throw new Error('expected rendered row');
      fireEvent.keyDown(firstRow, { key: 'PageDown' });
    }],
  ])('drops a waiting reveal request when the user scrolls by %s', (_label, triggerManualScroll) => {
    const targetKey = '/videos/v-18.mp4';
    const { rerender } = render(
      <Harness rows={makeRows(5)} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    triggerManualScroll(list);
    const scrollAfterManual = list.scrollTop;

    rerender(<Harness rows={makeRows(20)} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop).toBe(scrollAfterManual);
  });

  it('does not drop a waiting request on non-scroll keys', () => {
    const targetKey = '/videos/v-18.mp4';
    const { rerender } = render(
      <Harness rows={makeRows(5)} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    fireEvent.keyDown(list, { key: 'Shift' });

    rerender(<Harness rows={makeRows(20)} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop).toBeGreaterThan(0);
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(19 * 96);
  });

  it('does not jump back when the row disappears and comes back after reveal', () => {
    const targetKey = '/videos/v-15.mp4';
    const fullRows = makeRows(20);
    const { rerender } = render(
      <Harness rows={fullRows} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBeGreaterThan(0);

    list.scrollTop = 48;
    fireEvent.scroll(list);

    rerender(
      <Harness
        rows={fullRows.filter((row) => row.key !== targetKey)}
        revealRequest={{ key: targetKey, token: 1 }}
      />,
    );
    rerender(<Harness rows={fullRows} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop).toBe(48);
  });

  it('does not jump back when the file is renamed after reveal', () => {
    const oldKey = '/videos/v-15.mp4';
    const newKey = '/videos/z-renamed.mp4';
    const rows = makeRows(20);
    const { rerender } = render(
      <Harness rows={rows} revealRequest={{ key: oldKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBeGreaterThan(0);

    list.scrollTop = 24;
    fireEvent.scroll(list);

    const renamedRows = [...rows.filter((row) => row.key !== oldKey), { key: newKey, height: 96 }];
    rerender(<Harness rows={renamedRows} revealRequest={{ key: newKey, token: 1 }} />);

    expect(list.scrollTop).toBe(24);
  });

  it('follows the new key when the file is renamed while the reveal request is still waiting', () => {
    const oldKey = '/videos/old.mp4';
    const newKey = '/videos/renamed.mp4';
    const { rerender } = render(
      <Harness rows={makeRows(5)} revealRequest={{ key: oldKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);

    const rowsWithRenamed = [...makeRows(18), { key: newKey, height: 96 }];
    rerender(<Harness rows={rowsWithRenamed} revealRequest={{ key: newKey, token: 1 }} />);

    const rowTop = 18 * 96;
    const rowBottom = 19 * 96;
    expect(list.scrollTop).toBeLessThanOrEqual(rowTop);
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(rowBottom);
  });

  it('keeps the revealed row fully visible when the list shrinks from 385 to 357 px, even after the programmatic scroll event fires', () => {
    const rows = makeRows(20);
    const lastKey = '/videos/v-19.mp4';
    render(<Harness rows={rows} revealRequest={{ key: lastKey, token: 1 }} />);
    const list = screen.getByTestId('reveal-list');

    const initialScrollTop = list.scrollTop;
    expect(initialScrollTop).toBe(20 * 96 - 385);
    // Real browsers dispatch an asynchronous scroll event after assigning element.scrollTop.
    fireEvent.scroll(list);

    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });

    const rowTop = 19 * 96;
    const rowBottom = 20 * 96;
    expect(list.scrollTop).toBeGreaterThan(initialScrollTop);
    expect(list.scrollTop).toBeLessThanOrEqual(rowTop);
    expect(list.scrollTop + 357).toBeGreaterThanOrEqual(rowBottom);
  });

  it('keeps an already-visible bottom row in view when the list shrinks from 385 to 357 px', () => {
    const rows = makeRows(10);
    render(<Harness rows={rows} revealRequest={{ key: '/videos/v-03.mp4', token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);

    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });

    expect(list.scrollTop).toBe(4 * 96 - 357);
    expect(list.scrollTop + 357).toBeGreaterThanOrEqual(4 * 96);
  });

  it('does not adjust scroll on resize if the user scrolled by hand after the reveal', () => {
    const rows = makeRows(20);
    const lastKey = '/videos/v-19.mp4';
    render(<Harness rows={rows} revealRequest={{ key: lastKey, token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    fireEvent.scroll(list);

    fireEvent.wheel(list, { deltaY: -40 });
    list.scrollTop = 1400;
    fireEvent.scroll(list);

    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });

    expect(list.scrollTop).toBe(1400);
  });

  it('keeps the revealed row visible when a later scan inserts rows above it', () => {
    const targetKey = '/videos/v-15.mp4';
    const allRows = makeRows(60);
    const indexedRows = allRows.filter((_, index) => index % 5 === 0);
    const { rerender } = render(
      <Harness rows={indexedRows} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);

    rerender(<Harness rows={allRows} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop).toBeLessThanOrEqual(15 * 96);
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(16 * 96);
    expect(list.querySelector(`[data-row-key="${targetKey}"]`)).not.toBeNull();
  });

  it('leaves the list alone when rows are inserted after the user scrolled by hand', () => {
    const targetKey = '/videos/v-15.mp4';
    const allRows = makeRows(60);
    const indexedRows = allRows.filter((_, index) => index % 5 === 0);
    const { rerender } = render(
      <Harness rows={indexedRows} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    list.scrollTop = 40;
    fireEvent.scroll(list);

    rerender(<Harness rows={allRows} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop).toBe(40);
  });

  it('keeps following the row after the browser clamps the offset of a list that grew', () => {
    const rows = makeRows(20);
    render(<Harness rows={rows} revealRequest={{ key: '/videos/v-19.mp4', token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    fireEvent.scroll(list);

    list.scrollTop = 20 * 96 - 413;
    act(() => {
      layout.setViewportHeight(413);
      layout.triggerResize();
    });
    fireEvent.scroll(list);
    act(() => {
      layout.setViewportHeight(385);
      layout.triggerResize();
    });

    expect(list.scrollTop + 385).toBeGreaterThanOrEqual(20 * 96);
  });

  it.each([
    ['in one-pixel steps after the reveal', true, [386, 387, 388]],
    ['before the reveal scroll event arrives', false, [413]],
  ])('keeps following the row when the list grows %s', (_label, revealScrollEventFirst, heights) => {
    render(<Harness rows={makeRows(20)} revealRequest={{ key: '/videos/v-19.mp4', token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    if (revealScrollEventFirst) fireEvent.scroll(list);

    for (const height of heights) {
      list.scrollTop = 20 * 96 - height;
      act(() => {
        layout.setViewportHeight(height);
        layout.triggerResize();
      });
      fireEvent.scroll(list);
    }
    act(() => {
      layout.setViewportHeight(357);
      layout.triggerResize();
    });

    expect(list.scrollTop + 357).toBeGreaterThanOrEqual(20 * 96);
  });

  it('keeps the whole row visible when the revealed row grows', () => {
    const targetKey = '/videos/v-03.mp4';
    const rows = makeRows(20);
    const { rerender } = render(<Harness rows={rows} revealRequest={{ key: targetKey, token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    expect(list.scrollTop).toBe(0);

    const grownRows = rows.map((row) => (row.key === targetKey ? { ...row, height: 120 } : row));
    rerender(<Harness rows={grownRows} revealRequest={{ key: targetKey, token: 1 }} />);

    expect(list.scrollTop + 385).toBeGreaterThanOrEqual(3 * 96 + 120);
  });

  it('stops following a revealed row once released, but keeps a waiting request', () => {
    const allRows = makeRows(60);
    const indexedRows = allRows.filter((_, index) => index % 5 === 0);
    const { rerender } = render(<Harness rows={[]} revealRequest={{ key: '/videos/v-15.mp4', token: 1 }} />);
    const list = screen.getByTestId('reveal-list');
    fireEvent.click(screen.getByText('release'));

    rerender(<Harness rows={allRows} revealRequest={{ key: '/videos/v-15.mp4', token: 1 }} />);
    const revealedAt = list.scrollTop;
    expect(revealedAt).toBeGreaterThan(0);

    fireEvent.click(screen.getByText('release'));
    rerender(<Harness rows={[...makeRows(3), ...indexedRows, ...allRows]} revealRequest={{ key: '/videos/v-15.mp4', token: 1 }} />);
    expect(list.scrollTop).toBe(revealedAt);
  });

  it('reports the request as settled when the user scrolls, not when the row is revealed', () => {
    const onRevealSettled = vi.fn();
    render(<Harness rows={makeRows(20)} revealRequest={{ key: '/videos/v-15.mp4', token: 7 }} onRevealSettled={onRevealSettled} />);
    const list = screen.getByTestId('reveal-list');
    fireEvent.scroll(list);
    expect(onRevealSettled).not.toHaveBeenCalled();

    fireEvent.wheel(list, { deltaY: 40 });
    expect(onRevealSettled).toHaveBeenCalledExactlyOnceWith(7);
  });

  it('brings the list into view when asked to reveal, not again when a waiting row appears', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    try {
      const revealRequest = { key: '/videos/v-15.mp4', token: 1 };
      const { rerender } = render(<Harness rows={makeRows(3)} revealRequest={revealRequest} />);
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });

      rerender(<Harness rows={makeRows(20)} revealRequest={revealRequest} />);
      expect(screen.getByTestId('reveal-list').scrollTop).toBeGreaterThan(0);
      expect(scrollIntoView).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('scrolls again on a second request for the same key', () => {
    const rows = makeRows(20);
    const targetKey = '/videos/v-15.mp4';
    const { rerender } = render(
      <Harness rows={rows} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');
    const firstScrollTop = list.scrollTop;
    expect(firstScrollTop).toBeGreaterThan(0);

    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(list.scrollTop).toBe(0);

    rerender(<Harness rows={rows} revealRequest={{ key: targetKey, token: 2 }} />);

    expect(list.scrollTop).toBe(firstScrollTop);
  });

  it('clears a waiting request when revealRequest becomes null', () => {
    const targetKey = '/videos/v-18.mp4';
    const { rerender } = render(
      <Harness rows={makeRows(3)} revealRequest={{ key: targetKey, token: 1 }} />,
    );
    const list = screen.getByTestId('reveal-list');

    rerender(<Harness rows={makeRows(3)} revealRequest={null} />);
    rerender(<Harness rows={makeRows(20)} revealRequest={null} />);

    expect(list.scrollTop).toBe(0);
  });
});
