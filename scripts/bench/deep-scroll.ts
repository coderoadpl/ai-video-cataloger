export interface ScrolledPage {
  total: number;
  fingerprints: readonly string[];
  nextCursor: string | null;
}

export interface DeepScroll<Page extends ScrolledPage> {
  position: () => Promise<void>;
  advance: () => Promise<Page>;
  summary: () => string;
}

export const createDeepScroll = <Page extends ScrolledPage>(input: {
  loadPage: (cursor: string | null) => Promise<Page>;
  pageSize: number;
  measuredPages: number;
}): DeepScroll<Page> => {
  const seen = new Set<string>();
  let cursor: string | null = null;
  let pagesRead = 0;
  let firstMeasuredPage = 0;
  let total = 0;

  const advance = async (): Promise<Page> => {
    const page = await input.loadPage(cursor);
    pagesRead += 1;
    if (page.nextCursor === null) throw new Error(`The deep scroll ran out of pages on page ${String(pagesRead)}`);
    if (page.nextCursor === cursor) throw new Error(`The deep scroll cursor did not advance on page ${String(pagesRead)}`);
    for (const fingerprint of page.fingerprints) {
      if (seen.has(fingerprint)) throw new Error(`The deep scroll returned ${fingerprint} twice, again on page ${String(pagesRead)}`);
      seen.add(fingerprint);
    }
    cursor = page.nextCursor;
    total = page.total;
    return page;
  };

  return {
    position: async () => {
      await advance();
      const pagesWithNextCursor = Math.ceil(total / input.pageSize) - 1;
      const pagesToSkip = pagesWithNextCursor - input.measuredPages;
      if (pagesToSkip < input.measuredPages) {
        throw new Error(`${String(total)} visible items are too few to measure ${String(input.measuredPages)} deep pages`);
      }
      while (pagesRead < pagesToSkip) await advance();
      firstMeasuredPage = pagesRead + 1;
    },
    advance,
    summary: () =>
      `pages ${String(firstMeasuredPage)}-${String(pagesRead)} of ${String(Math.ceil(total / input.pageSize))}, ${String(total)} visible items, every page new and followed by another`,
  };
};
