export const prepareRankingTerms = (terms: readonly string[]): string[] => {
  const normalized: string[] = [];
  for (const term of terms) {
    const lower = term.toLocaleLowerCase();
    if (lower.length > 0) normalized.push(lower);
  }
  return normalized;
};

export const countNormalizedTerm = (lowercasedHaystack: string, lowercasedNeedle: string): number => {
  if (lowercasedNeedle.length === 0 || lowercasedHaystack.length < lowercasedNeedle.length) return 0;
  let count = 0;
  let offset = 0;
  while (offset < lowercasedHaystack.length) {
    const index = lowercasedHaystack.indexOf(lowercasedNeedle, offset);
    if (index === -1) return count;
    count += 1;
    offset = index + lowercasedNeedle.length;
  }
  return count;
};

export const countTerm = (value: string, term: string): number =>
  countNormalizedTerm(value.toLocaleLowerCase(), term.toLocaleLowerCase());

export const sumNormalizedTermCounts = (value: string, normalizedTerms: readonly string[]): number => {
  if (value.length === 0 || normalizedTerms.length === 0) return 0;
  const haystack = value.toLocaleLowerCase();
  let total = 0;
  for (const term of normalizedTerms) total += countNormalizedTerm(haystack, term);
  return total;
};

export const pushTopRanked = <T>(
  heap: T[],
  candidate: T,
  maxRows: number,
  compare: (left: T, right: T) => number,
): void => {
  if (maxRows <= 0) return;
  if (heap.length < maxRows) {
    heap.push(candidate);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      const parentItem = heap[parent];
      const currentItem = heap[index];
      if (parentItem === undefined || currentItem === undefined || compare(parentItem, currentItem) >= 0) break;
      heap[parent] = currentItem;
      heap[index] = parentItem;
      index = parent;
    }
    return;
  }
  const worst = heap[0];
  if (worst === undefined || compare(candidate, worst) >= 0) return;
  heap[0] = candidate;
  let index = 0;
  const length = heap.length;
  while (true) {
    const left = index * 2 + 1;
    const right = left + 1;
    let largest = index;
    const largestItem = heap[largest];
    const leftItem = heap[left];
    if (left < length && largestItem !== undefined && leftItem !== undefined && compare(leftItem, largestItem) > 0) {
      largest = left;
    }
    const afterLeft = heap[largest];
    const rightItem = heap[right];
    if (right < length && afterLeft !== undefined && rightItem !== undefined && compare(rightItem, afterLeft) > 0) {
      largest = right;
    }
    if (largest === index) break;
    const currentItem = heap[index];
    const swapItem = heap[largest];
    if (currentItem === undefined || swapItem === undefined) break;
    heap[index] = swapItem;
    heap[largest] = currentItem;
    index = largest;
  }
};
