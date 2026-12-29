import { describe, expect, it } from 'vitest';

import { buildSpatialIndex, visibleClusters, type LocatedItem, type SpatialIndex } from './cluster.js';
import { fitViewport, panViewport, project, unitBounds, zoomViewport } from './projection.js';

const baseViewport = { width: 800, height: 600, scale: 512, centerX: 0.5, centerY: 0.5 };

const clusterItems = (items: readonly LocatedItem[], viewport: typeof baseViewport) =>
  visibleClusters(buildSpatialIndex(items), viewport);

const sortedSpatialIndex = (points: { item: LocatedItem; x: number; y: number }[], depth = 0): SpatialIndex => {
  if (points.length === 0) return null;
  const axis = depth % 2 === 0 ? 'x' : 'y';
  points.sort((left, right) => left[axis] - right[axis]);
  const middle = Math.floor(points.length / 2);
  const point = points[middle];
  if (point === undefined) return null;
  const left = sortedSpatialIndex(points.slice(0, middle), depth + 1);
  const right = sortedSpatialIndex(points.slice(middle + 1), depth + 1);
  return {
    point, left, right,
    minX: Math.min(point.x, left?.minX ?? point.x, right?.minX ?? point.x),
    maxX: Math.max(point.x, left?.maxX ?? point.x, right?.maxX ?? point.x),
    minY: Math.min(point.y, left?.minY ?? point.y, right?.minY ?? point.y),
    maxY: Math.max(point.y, left?.maxY ?? point.y, right?.maxY ?? point.y),
  };
};

describe('visibleClusters', () => {
  it('preserves stable-sort traversal, item order and centroids including tied axes', () => {
    const items = Array.from({ length: 1_003 }, (_, index) => ({
      id: `item-${index}`, lon: ((index * 47) % 17) * 10 - 80, lat: ((index * 31) % 13) * 10 - 60,
    }));
    const legacy = sortedSpatialIndex(items.map((item) => ({ item, ...project(item) })));
    const index = buildSpatialIndex(items);
    for (const scale of [128, 512, 2048]) {
      for (const centerX of [0.2, 0.5, 0.8]) {
        const viewport = { ...baseViewport, scale, centerX };
        expect(visibleClusters(index, viewport)).toEqual(visibleClusters(legacy, viewport));
      }
    }
  });

  it('merges two nearby points into one cluster at their centroid', () => {
    const items: LocatedItem[] = [
      { id: 'a', lon: 0, lat: 0 },
      { id: 'b', lon: 0.0001, lat: 0 },
    ];

    const clusters = clusterItems(items, baseViewport);

    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(2);
    expect(clusters[0]?.items.map((item) => item.id).sort()).toEqual(['a', 'b']);
  });

  it('separates the same two points once zoomed far enough apart', () => {
    const items: LocatedItem[] = [
      { id: 'a', lon: 0, lat: 0 },
      { id: 'b', lon: 0.01, lat: 0 },
    ];

    const zoomedViewport = zoomViewport(baseViewport, 64);
    const clusters = clusterItems(items, zoomedViewport);

    expect(clusters).toHaveLength(2);
    expect(clusters.every((cluster) => cluster.count === 1)).toBe(true);
  });

  it('produces deterministic ids and order across two calls', () => {
    const items: LocatedItem[] = [
      { id: 'a', lon: -30, lat: 10 },
      { id: 'b', lon: 40, lat: -20 },
      { id: 'c', lon: 100, lat: 60 },
    ];

    const viewport = fitViewport(unitBounds(items.map((item) => project(item))), 800, 600, 40);
    const first = clusterItems(items, viewport);
    const second = clusterItems(items, viewport);

    expect(first).not.toEqual([]);
    expect(first.map((cluster) => cluster.id)).toEqual(second.map((cluster) => cluster.id));
    expect(first.map((cluster) => cluster.id)).toEqual([...first.map((cluster) => cluster.id)].sort());
  });

  it('loses no item and double-counts none across a continent-spread set', () => {
    const items: LocatedItem[] = Array.from({ length: 110 }, (_, index) => ({
      id: `item-${index}`,
      lon: -20 + (index % 20) * 4,
      lat: 30 + Math.floor(index / 20) * 3,
    }));

    const bounds = unitBounds(items.map((item) => project(item)));
    const viewport = fitViewport(bounds, 1200, 800, 40);
    const clusters = clusterItems(items, viewport);

    expect(clusters.length).toBeLessThan(110);
    expect(clusters.reduce((sum, cluster) => sum + cluster.count, 0)).toBe(110);
    const allIds = clusters.flatMap((cluster) => cluster.items.map((item) => item.id));
    expect(new Set(allIds).size).toBe(110);
  });

  it.each([
    { name: 'a spread of pins', width: 800, height: 600, from: 200, to: 800, center: { lon: 10.1, lat: 48.04 },
      items: Array.from({ length: 40 }, (_, index): LocatedItem => ({
        id: `item-${String(index)}`, lon: 10 + (index % 8) * 0.03, lat: 48 + Math.floor(index / 8) * 0.02,
      })) },
    { name: 'a pin exactly on a grid line', width: 1000, height: 700, from: 3, to: 4.5, center: { lon: 0, lat: 0 },
      items: [-0.001, 0, 0.001].map((lon): LocatedItem => ({ id: `item-${String(lon)}`, lon, lat: 0 })) },
    { name: 'a grid line across a regrouping step', width: 1000, height: 560, from: 5.6, to: 5.7, center: { lon: 0, lat: 0 },
      items: [-9.1, -0.001, 0, 0.001, 8.9].map((lon): LocatedItem => ({ id: `item-${String(lon)}`, lon, lat: 0 })) },
  ])('regroups at most once per doubling and only splits groups during a smooth zoom in: $name', (scene) => {
    const index = buildSpatialIndex(scene.items);
    const center = project(scene.center);
    const steps = Array.from({ length: 101 }, (_, step) =>
      visibleClusters(index, {
        width: scene.width, height: scene.height, scale: scene.from * (scene.to / scene.from) ** (step / 100),
        centerX: center.x, centerY: center.y,
      }).map((cluster) => cluster.items.map((item) => item.id).sort()));

    let changes = 0;
    steps.forEach((groups, step) => {
      expect(groups.flat()).toHaveLength(scene.items.length);
      const previous = steps[step - 1];
      if (previous === undefined) return;
      for (const group of groups) {
        expect(previous.some((parent) => group.every((id) => parent.includes(id)))).toBe(true);
      }
      if (groups.length !== previous.length) changes += 1;
    });
    expect(changes).toBeLessThanOrEqual(Math.ceil(Math.log2(scene.to / scene.from)));
  });

  it('keeps grid cells between 39 and 80 pixels wide at every scale', () => {
    for (const scale of [1, 1.4, 1.5, 100, 725, 4096]) {
      const viewport = { width: 800, height: 600, scale, centerX: 0, centerY: 0.5 };
      const pair = (gapPx: number): LocatedItem[] => [0, gapPx].map((offset) => ({
        id: `pin-${String(offset)}`, lon: ((offset + 0.001) / (600 * scale)) * 360 - 180, lat: 0,
      }));
      expect(clusterItems(pair(39), viewport)).toHaveLength(1);
      expect(clusterItems(pair(80), viewport)).toHaveLength(2);
    }
  });

  it('excludes points well outside the viewport once panned far away', () => {
    const items: LocatedItem[] = [
      { id: 'near', lon: 0, lat: 0 },
      { id: 'far', lon: 170, lat: 80 },
    ];

    const index = buildSpatialIndex(items);
    const clusters = visibleClusters(index, zoomViewport(baseViewport, 4));

    const allIds = clusters.flatMap((cluster) => cluster.items.map((item) => item.id));
    expect(allIds).toContain('near');
    expect(allIds).not.toContain('far');
  });

  it('keeps cluster ids, counts and membership invariant while panning at a fixed zoom', () => {
    const items: LocatedItem[] = Array.from({ length: 180 }, (_, index) => ({
      id: `item-${String(index)}`,
      lon: 10 + (index % 15) * 0.45,
      lat: 48 + Math.floor(index / 15) * 0.35,
    }));
    const index = buildSpatialIndex(items);
    const zoomed = fitViewport(unitBounds(items.map((item) => project(item))), 800, 600, 120);
    const before = visibleClusters(index, zoomed);
    const panned = panViewport(zoomed, 23, -19);
    const after = visibleClusters(index, panned);

    const beforeById = new Map(before.map((cluster) => [cluster.id, cluster]));
    const afterById = new Map(after.map((cluster) => [cluster.id, cluster]));
    const sharedIds = before
      .filter((cluster) => cluster.x > 80 && cluster.x < 720 && cluster.y > 80 && cluster.y < 520)
      .map((cluster) => cluster.id);

    expect(sharedIds.length).toBeGreaterThan(0);
    for (const id of sharedIds) {
      const first = beforeById.get(id);
      const second = afterById.get(id);
      expect(second).toBeDefined();
      expect(second?.count).toBe(first?.count);
      expect(second?.items.map((item) => item.id)).toEqual(first?.items.map((item) => item.id));
    }
  });

  it('never cuts a group at the edge of the visible range while panning', () => {
    const items: LocatedItem[] = Array.from({ length: 3_600 }, (_, index) => ({
      id: `item-${String(index)}`,
      lon: -30 + (index % 60),
      lat: -30 + Math.floor(index / 60),
    }));
    const index = buildSpatialIndex(items);
    const start = { width: 400, height: 300, scale: 11, centerX: 0.5, centerY: 0.5 };
    const membersById = new Map<string, string>();
    let seenAgain = 0;

    for (let step = 0; step < 40; step += 1) {
      for (const cluster of visibleClusters(index, panViewport(start, step * 7, step * -5))) {
        const members = cluster.items.map((item) => item.id).sort().join(',');
        const known = membersById.get(cluster.id);
        if (known !== undefined) seenAgain += 1;
        expect(members).toBe(known ?? members);
        membersById.set(cluster.id, members);
      }
    }

    expect(seenAgain).toBeGreaterThan(0);
  });

  it('keeps a pin in view when most of its group lies beyond the edge', () => {
    const scale = 1.414;
    const world = 600 * scale;
    const cell = 56 / (600 * 2 ** Math.round(Math.log2(scale)));
    const edge = 6 * cell;
    const at = (screenX: number, id: string): LocatedItem => ({ id, lon: (edge + (screenX + 78) / world) * 360 - 180, lat: 0 });
    const items = [at(0.5, 'in-view'), ...Array.from({ length: 18 }, (_, index) => at(-77.5, `outside-${String(index)}`))];
    const viewport = { width: 800, height: 600, scale, centerX: edge + 478 / world, centerY: 0.5 };

    const clusters = clusterItems(items, viewport);

    expect(clusters.flatMap((cluster) => cluster.items.map((item) => item.id))).toContain('in-view');
    const mirrored = clusterItems(items.map((item) => ({ ...item, lon: -item.lon })), { ...viewport, centerX: 1 - viewport.centerX });
    expect(mirrored.flatMap((cluster) => cluster.items.map((item) => item.id))).toContain('in-view');
  });

  it('counts pins lying exactly on grid lines the same way wherever the view is', () => {
    const scale = 22.624;
    const world = 600 * scale;
    const cell = 56 / (600 * 2 ** Math.round(Math.log2(scale)));
    const items: LocatedItem[] = Array.from({ length: 200 }, (_, index) => [
      { id: `line-${String(index)}`, lon: 0, lat: 0 },
      { id: `inside-${String(index)}`, lon: 0, lat: 0 },
    ]).flat();
    const point = (item: LocatedItem, order: number) => ({
      item, x: (Math.floor(order / 2) + (order % 2) * 0.5) * cell, y: 0.5,
    });
    const index = sortedSpatialIndex(items.map(point));
    const countById = new Map<string, number>();

    for (let line = 0; line < 200; line += 1) {
      for (const nudge of [-1e-12, 0, 1e-12]) {
        for (const edgePx of [-464, 464]) {
          const viewport = { width: 800, height: 600, scale, centerX: line * cell + edgePx / world + nudge, centerY: 0.5 };
          for (const cluster of visibleClusters(index, viewport)) {
            expect(cluster.count).toBe(countById.get(cluster.id) ?? cluster.count);
            countById.set(cluster.id, cluster.count);
          }
        }
      }
    }

    expect(countById.size).toBeGreaterThan(0);
  });
});
