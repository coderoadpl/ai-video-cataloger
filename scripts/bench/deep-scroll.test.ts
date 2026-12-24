import { describe, expect, it } from 'vitest';

import { createDeepScroll, type ScrolledPage } from './deep-scroll.js';

const PAGE_SIZE = 10;

const collectionOf = (total: number) => {
  const requested: number[] = [];
  const loadPage = async (cursor: string | null): Promise<ScrolledPage> => {
    const offset = cursor === null ? 0 : Number(cursor);
    requested.push(offset / PAGE_SIZE + 1);
    const end = Math.min(total, offset + PAGE_SIZE);
    return {
      total,
      fingerprints: Array.from({ length: end - offset }, (_, index) => `item-${String(offset + index)}`),
      nextCursor: end < total ? String(end) : null,
    };
  };
  return { requested, loadPage };
};

describe('deep scroll', () => {
  it.each([200, 195, 191])('measures the last pages that still have a next cursor in %i visible items', async (total) => {
    const { requested, loadPage } = collectionOf(total);
    const scroll = createDeepScroll({ loadPage, pageSize: PAGE_SIZE, measuredPages: 5 });
    await scroll.position();
    expect(requested).toHaveLength(14);
    for (let page = 0; page < 5; page += 1) expect((await scroll.advance()).nextCursor).not.toBeNull();
    expect(requested).toEqual(Array.from({ length: 19 }, (_, index) => index + 1));
    expect(scroll.summary()).toContain(`pages 15-19 of 20, ${String(total)} visible items`);
    await expect(scroll.advance()).rejects.toThrow('ran out of pages on page 20');
  });

  it('refuses a collection too small to hold the measured pages deep down', async () => {
    const scroll = createDeepScroll({ ...collectionOf(100), pageSize: PAGE_SIZE, measuredPages: 5 });
    await expect(scroll.position()).rejects.toThrow('100 visible items are too few to measure 5 deep pages');
  });

  it('rejects a cursor that stands still or leads back to an earlier page', async () => {
    const pageAfter = (nextCursors: readonly string[], fingerprints: readonly string[]) => {
      let index = -1;
      return async (): Promise<ScrolledPage> => {
        index += 1;
        return { total: 200, fingerprints: [fingerprints[index] ?? ''], nextCursor: nextCursors[index] ?? null };
      };
    };
    const stuck = createDeepScroll({ loadPage: pageAfter(['a', 'a'], ['one', 'two']), pageSize: PAGE_SIZE, measuredPages: 5 });
    await stuck.advance();
    await expect(stuck.advance()).rejects.toThrow('cursor did not advance on page 2');
    const wrapped = createDeepScroll({ loadPage: pageAfter(['a', 'b'], ['one', 'one']), pageSize: PAGE_SIZE, measuredPages: 5 });
    await wrapped.advance();
    await expect(wrapped.advance()).rejects.toThrow('returned one twice, again on page 2');
  });
});
