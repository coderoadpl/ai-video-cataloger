import { describe, expect, it } from 'vitest';

import {
  MAX_MERCATOR_LAT,
  MAX_SCALE,
  MIN_SCALE,
  fitViewport,
  panViewport,
  project,
  toScreen,
  unitBounds,
  unproject,
  wheelZoomFactor,
  zoomViewport,
  zoomViewportAtScreenPoint,
} from './projection.js';

describe('project', () => {
  it('maps the origin to the center of the unit square', () => {
    expect(project({ lon: 0, lat: 0 })).toEqual({ x: 0.5, y: 0.5 });
  });

  it('clamps latitude beyond the mercator limit', () => {
    const clamped = project({ lon: 0, lat: MAX_MERCATOR_LAT });
    const overshot = project({ lon: 0, lat: 86 });
    expect(overshot.y).toBeCloseTo(clamped.y, 9);
  });
});

describe('unproject', () => {
  it('round-trips project for a table of points', () => {
    const points = [
      { lon: 0, lat: 0 },
      { lon: 179, lat: 45 },
      { lon: -179, lat: -45 },
      { lon: 19.9366, lat: 50.0614 },
      { lon: -122.4194, lat: 37.7749 },
      { lon: 100, lat: -60 },
    ];
    for (const point of points) {
      const roundTripped = unproject(project(point));
      expect(roundTripped.lon).toBeCloseTo(point.lon, 6);
      expect(roundTripped.lat).toBeCloseTo(point.lat, 6);
    }
  });
});

describe('fitViewport', () => {
  it('returns the whole world for an empty list', () => {
    const viewport = fitViewport(null, 800, 600, 40);
    expect(viewport).toEqual({ width: 800, height: 600, scale: MIN_SCALE, centerX: 0.5, centerY: 0.5 });
  });

  it('caps the scale at 64 for a single point', () => {
    const bounds = unitBounds([project({ lon: 10, lat: 10 })]);
    const viewport = fitViewport(bounds, 800, 600, 40);
    expect(viewport.scale).toBe(64);
  });
});

describe('zoomViewport', () => {
  it('respects the scale bounds', () => {
    const viewport = { width: 800, height: 600, scale: MIN_SCALE, centerX: 0.5, centerY: 0.5 };
    expect(zoomViewport(viewport, 0.001).scale).toBe(MIN_SCALE);
    expect(zoomViewport(viewport, 1_000_000).scale).toBe(MAX_SCALE);
  });

  it('keeps the anchor pixel fixed across a zoom', () => {
    const viewport = { width: 800, height: 600, scale: 4, centerX: 0.5, centerY: 0.5 };
    const anchor = { x: 0.6, y: 0.4 };
    const before = toScreen(anchor, viewport);
    const zoomed = zoomViewport(viewport, 2, anchor);
    const after = toScreen(anchor, zoomed);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });
});

describe('panViewport', () => {
  it('cannot push the world fully off-canvas', () => {
    const viewport = { width: 800, height: 600, scale: MIN_SCALE, centerX: 0.5, centerY: 0.5 };
    const panned = panViewport(viewport, -100_000, -100_000);
    expect(panned.centerX).toBeGreaterThanOrEqual(0);
    expect(panned.centerX).toBeLessThanOrEqual(1);
    expect(panned.centerY).toBeGreaterThanOrEqual(0);
    expect(panned.centerY).toBeLessThanOrEqual(1);
  });
});

describe('wheelZoomFactor', () => {
  it('returns 1 when deltaY is zero or non-finite', () => {
    expect(wheelZoomFactor({ deltaY: 0, deltaMode: 0, ctrlKey: false })).toBe(1);
    expect(wheelZoomFactor({ deltaY: -0, deltaMode: 1, ctrlKey: true })).toBe(1);
    expect(wheelZoomFactor({ deltaY: Number.NaN, deltaMode: 0, ctrlKey: false })).toBe(1);
  });

  it('scales pixel, line and page deltas according to log2(factor) = -deltaY * k', () => {
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(2 ** 0.2, 9);
    expect(wheelZoomFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(2 ** -0.2, 9);
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 1, ctrlKey: false })).toBeCloseTo(2 ** 0.15, 9);
    expect(wheelZoomFactor({ deltaY: 2, deltaMode: 1, ctrlKey: false })).toBeCloseTo(2 ** -0.1, 9);
    expect(wheelZoomFactor({ deltaY: -0.5, deltaMode: 2, ctrlKey: false })).toBeCloseTo(2 ** 0.5, 9);
    expect(wheelZoomFactor({ deltaY: 0.25, deltaMode: 2, ctrlKey: false })).toBeCloseTo(2 ** -0.25, 9);
  });

  it('multiplies sensitivity by 10 for ctrlKey pinch events', () => {
    expect(wheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true })).toBeCloseTo(2 ** 0.2, 9);
    expect(wheelZoomFactor({ deltaY: 1, deltaMode: 1, ctrlKey: true })).toBeCloseTo(2 ** -0.5, 9);
    expect(wheelZoomFactor({ deltaY: -0.05, deltaMode: 2, ctrlKey: true })).toBeCloseTo(2 ** 0.5, 9);
  });

  it('clamps a single event to at most one doubling or halving', () => {
    expect(wheelZoomFactor({ deltaY: -5000, deltaMode: 0, ctrlKey: false })).toBe(2);
    expect(wheelZoomFactor({ deltaY: 5000, deltaMode: 0, ctrlKey: false })).toBe(0.5);
    expect(wheelZoomFactor({ deltaY: -50, deltaMode: 1, ctrlKey: false })).toBe(2);
    expect(wheelZoomFactor({ deltaY: 50, deltaMode: 1, ctrlKey: false })).toBe(0.5);
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 2, ctrlKey: false })).toBe(2);
    expect(wheelZoomFactor({ deltaY: 3, deltaMode: 2, ctrlKey: false })).toBe(0.5);
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: true })).toBe(2);
    expect(wheelZoomFactor({ deltaY: 100, deltaMode: 0, ctrlKey: true })).toBe(0.5);
  });
});

describe('zoomViewportAtScreenPoint', () => {
  it('keeps the world point under the screen pointer fixed across zoom in and out', () => {
    const viewport = { width: 800, height: 600, scale: 4, centerX: 0.5, centerY: 0.5 };
    const point = { x: 0.56, y: 0.42 };
    const pointer = toScreen(point, viewport);

    const zoomedIn = zoomViewportAtScreenPoint(viewport, 1.35, pointer);
    expect(zoomedIn.scale).toBeCloseTo(4 * 1.35, 9);
    expect(toScreen(point, zoomedIn).x).toBeCloseTo(pointer.x, 6);
    expect(toScreen(point, zoomedIn).y).toBeCloseTo(pointer.y, 6);

    const zoomedOut = zoomViewportAtScreenPoint(zoomedIn, 0.7, pointer);
    expect(zoomedOut.scale).toBeCloseTo(4 * 1.35 * 0.7, 9);
    expect(toScreen(point, zoomedOut).x).toBeCloseTo(pointer.x, 6);
    expect(toScreen(point, zoomedOut).y).toBeCloseTo(pointer.y, 6);
  });

  it('keeps the anchor fixed when scale clamps at MAX_SCALE and MIN_SCALE', () => {
    const nearMax = { width: 800, height: 600, scale: 3000, centerX: 0.5, centerY: 0.5 };
    const maxPoint = { x: 0.5001, y: 0.4999 };
    const maxPointer = toScreen(maxPoint, nearMax);

    const clampedMax = zoomViewportAtScreenPoint(nearMax, 2, maxPointer);
    expect(clampedMax.scale).toBe(MAX_SCALE);
    expect(toScreen(maxPoint, clampedMax).x).toBeCloseTo(maxPointer.x, 6);
    expect(toScreen(maxPoint, clampedMax).y).toBeCloseTo(maxPointer.y, 6);

    const atMax = zoomViewportAtScreenPoint(clampedMax, 2, maxPointer);
    expect(atMax).toEqual(clampedMax);
    expect(toScreen(maxPoint, atMax).x).toBeCloseTo(maxPointer.x, 6);
    expect(toScreen(maxPoint, atMax).y).toBeCloseTo(maxPointer.y, 6);

    const nearMin = { width: 800, height: 600, scale: 1.5, centerX: 0.5, centerY: 0.5 };
    const minPoint = { x: 0.62, y: 0.41 };
    const minPointer = toScreen(minPoint, nearMin);

    const clampedMin = zoomViewportAtScreenPoint(nearMin, 0.5, minPointer);
    expect(clampedMin.scale).toBe(MIN_SCALE);
    expect(toScreen(minPoint, clampedMin).x).toBeCloseTo(minPointer.x, 6);
    expect(toScreen(minPoint, clampedMin).y).toBeCloseTo(minPointer.y, 6);

    const atMin = zoomViewportAtScreenPoint(clampedMin, 0.5, minPointer);
    expect(atMin).toEqual(clampedMin);
    expect(toScreen(minPoint, atMin).x).toBeCloseTo(minPointer.x, 6);
    expect(toScreen(minPoint, atMin).y).toBeCloseTo(minPointer.y, 6);
  });

  it('keeps center within 0..1 when zooming out fully from near the world edge', () => {
    const cases = [
      { start: { width: 800, height: 600, scale: 16, centerX: 0.02, centerY: 0.02 }, pointer: { x: 780, y: 580 } },
      { start: { width: 800, height: 600, scale: 16, centerX: 0.98, centerY: 0.98 }, pointer: { x: 20, y: 20 } },
    ];
    for (const { start, pointer } of cases) {
      let current = start;
      for (let step = 0; step < 8; step += 1) {
        current = zoomViewportAtScreenPoint(current, 0.5, pointer);
        expect(current.centerX).toBeGreaterThanOrEqual(0);
        expect(current.centerX).toBeLessThanOrEqual(1);
        expect(current.centerY).toBeGreaterThanOrEqual(0);
        expect(current.centerY).toBeLessThanOrEqual(1);
      }
      expect(current.scale).toBe(MIN_SCALE);
      const topLeft = toScreen({ x: 0, y: 0 }, current);
      const bottomRight = toScreen({ x: 1, y: 1 }, current);
      expect(bottomRight.x).toBeGreaterThan(0);
      expect(topLeft.x).toBeLessThan(current.width);
      expect(bottomRight.y).toBeGreaterThan(0);
      expect(topLeft.y).toBeLessThan(current.height);
    }
  });

  it('returns the viewport unchanged for no-op or invalid inputs', () => {
    const viewport = { width: 800, height: 600, scale: 4, centerX: 0.5, centerY: 0.5 };
    expect(zoomViewportAtScreenPoint(viewport, 1, { x: 200, y: 200 })).toBe(viewport);
    expect(zoomViewportAtScreenPoint(viewport, 0, { x: 200, y: 200 })).toBe(viewport);
    expect(zoomViewportAtScreenPoint(viewport, Number.NaN, { x: 200, y: 200 })).toBe(viewport);
    const collapsed = { width: 0, height: 0, scale: 4, centerX: 0.5, centerY: 0.5 };
    expect(zoomViewportAtScreenPoint(collapsed, 2, { x: 0, y: 0 })).toBe(collapsed);
  });
});
