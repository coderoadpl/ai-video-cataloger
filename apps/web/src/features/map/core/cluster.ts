import { project, toScreen, worldSizePx, type UnitPoint, type Viewport } from './projection.js';

export interface LocatedItem {
  id: string;
  lon: number;
  lat: number;
  approximate?: boolean;
}

export interface MapCluster {
  id: string;
  x: number;
  y: number;
  count: number;
  items: LocatedItem[];
}

interface ProjectedLocation {
  item: LocatedItem;
  x: number;
  y: number;
}

export interface SpatialIndexNode {
  point: ProjectedLocation;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  left: SpatialIndexNode | null;
  right: SpatialIndexNode | null;
}

export type SpatialIndex = SpatialIndexNode | null;

interface IndexedLocation extends ProjectedLocation {
  ordinal: number;
}

const compareRoot = (left: IndexedLocation, right: IndexedLocation): number =>
  left.x - right.x || left.ordinal - right.ordinal;
const compareX = (left: IndexedLocation, right: IndexedLocation): number =>
  left.x - right.x || left.y - right.y || left.ordinal - right.ordinal;
const compareY = (left: IndexedLocation, right: IndexedLocation): number =>
  left.y - right.y || left.x - right.x || left.ordinal - right.ordinal;

const selectMedian = (points: IndexedLocation[], start: number, end: number, middle: number, depth: number): void => {
  const compare = depth === 0 ? compareRoot : depth % 2 === 0 ? compareX : compareY;
  let low = start;
  let high = end - 1;
  while (low < high) {
    const pivot = points[(low + high) >>> 1];
    if (pivot === undefined) return;
    let left = low;
    let right = high;
    while (left <= right) {
      let a = points[left];
      while (a !== undefined && compare(a, pivot) < 0) { left += 1; a = points[left]; }
      let b = points[right];
      while (b !== undefined && compare(b, pivot) > 0) { right -= 1; b = points[right]; }
      if (left <= right) {
        a = points[left];
        b = points[right];
        if (a !== undefined && b !== undefined) { points[left] = b; points[right] = a; }
        left += 1;
        right -= 1;
      }
    }
    if (middle <= right) high = right;
    else if (middle >= left) low = left;
    else return;
  }
};

const buildNode = (points: IndexedLocation[], start: number, end: number, depth: number): SpatialIndexNode | null => {
  if (start >= end) return null;
  const middle = (start + end) >>> 1;
  if (end - start > 1) selectMedian(points, start, end, middle, depth);
  const point = points[middle];
  if (point === undefined) return null;
  const left = buildNode(points, start, middle, depth + 1);
  const right = buildNode(points, middle + 1, end, depth + 1);
  return {
    point,
    left,
    right,
    minX: Math.min(point.x, left?.minX ?? point.x, right?.minX ?? point.x),
    maxX: Math.max(point.x, left?.maxX ?? point.x, right?.maxX ?? point.x),
    minY: Math.min(point.y, left?.minY ?? point.y, right?.minY ?? point.y),
    maxY: Math.max(point.y, left?.maxY ?? point.y, right?.maxY ?? point.y),
  };
};

export const buildSpatialIndex = (items: readonly LocatedItem[]): SpatialIndex => buildNode(
  items.map((item, ordinal): IndexedLocation => {
    const point = project(item);
    return { item, ordinal, x: point.x, y: point.y };
  }),
  0,
  items.length,
  0,
);

// Cells follow the nearest power-of-two scale, so a smooth zoom regroups pins once per doubling
// instead of on every step, and zooming in only ever splits groups. Deriving them from that scale
// alone keeps them bit-identical between regroupings and exactly halved across one.
const clusterCellSize = (viewport: Viewport, cellPx: number): number =>
  cellPx / worldSizePx({ ...viewport, scale: 2 ** Math.round(Math.log2(viewport.scale)) });

const cellIndex = (coordinate: number, cell: number): number => Math.floor(coordinate / cell);

const visibleCells = (
  viewport: Viewport,
  marginPx: number,
  cell: number,
): { minColumn: number; minRow: number; maxColumn: number; maxRow: number } => {
  const world = worldSizePx(viewport);
  const halfWidth = (viewport.width / 2 + marginPx) / world;
  const halfHeight = (viewport.height / 2 + marginPx) / world;
  return {
    minColumn: cellIndex(viewport.centerX - halfWidth, cell),
    minRow: cellIndex(viewport.centerY - halfHeight, cell),
    maxColumn: cellIndex(viewport.centerX + halfWidth, cell),
    maxRow: cellIndex(viewport.centerY + halfHeight, cell),
  };
};

export interface VisibleClustersOptions {
  cellPx?: number;
  overscanPx?: number;
}

export const visibleClusters = (
  index: SpatialIndex,
  viewport: Viewport,
  options: VisibleClustersOptions = {},
): MapCluster[] => {
  const cell = clusterCellSize(viewport, options.cellPx ?? 56);
  // A group's centroid can sit a whole cell away from its pin in view, so the margin is never narrower.
  const marginPx = Math.max(options.overscanPx ?? 64, Math.ceil(cell * worldSizePx(viewport)));
  const { minColumn, minRow, maxColumn, maxRow } = visibleCells(viewport, marginPx, cell);
  const buckets = new Map<string, MapCluster>();

  const visit = (node: SpatialIndex): void => {
    if (node === null || cellIndex(node.maxX, cell) < minColumn || cellIndex(node.minX, cell) > maxColumn
      || cellIndex(node.maxY, cell) < minRow || cellIndex(node.minY, cell) > maxRow) return;
    const point = node.point;
    const column = cellIndex(point.x, cell);
    const row = cellIndex(point.y, cell);
    if (column >= minColumn && column <= maxColumn && row >= minRow && row <= maxRow) {
      const screen: UnitPoint = toScreen(point, viewport);
      const id = `${column}:${row}`;
      const bucket = buckets.get(id) ?? { id, x: 0, y: 0, count: 0, items: [] };
      bucket.x += screen.x;
      bucket.y += screen.y;
      bucket.count += 1;
      bucket.items.push(point.item);
      buckets.set(id, bucket);
    }
    visit(node.left);
    visit(node.right);
  };
  visit(index);

  return [...buckets.values()]
    .map((bucket): MapCluster => ({ ...bucket, x: bucket.x / bucket.count, y: bucket.y / bucket.count }))
    .filter((bucket) => bucket.x >= -marginPx && bucket.x <= viewport.width + marginPx
      && bucket.y >= -marginPx && bucket.y <= viewport.height + marginPx)
    .sort((left, right) => left.id.localeCompare(right.id));
};
