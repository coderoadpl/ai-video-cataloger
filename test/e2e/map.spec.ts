import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SqliteGlobalCatalogStore } from '../../adapters/db/index.js';
import type { AppError, Result } from '../../core/domain/index.js';
import { desktopLaunchEnv, dismissSetupWizard, ELECTRON_MAIN, expectInactiveWindow, isolatedHome, makeEmptyWorkdir, removeTempDir, RENDERER_HTML, REPO_ROOT } from './helpers.js';

interface Session {
  app: ElectronApplication;
  page: Page;
}

const expectOk = <T>(result: Result<T, AppError>): void => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
};

const seedLocatedCatalog = async (workdir: string): Promise<void> => {
  const homeDirectory = isolatedHome(workdir);
  const folderPath = join(workdir, 'located-clips');
  const folderId = '90909090-9090-4090-8090-909090909090';
  const timestamp = '2026-08-16T12:00:00.000Z';
  mkdirSync(folderPath, { recursive: true });

  const pins = [
    { fingerprint: 'map-pin-west', fileName: 'west.mp4', lat: 50, lon: 10 },
    { fingerprint: 'map-pin-mid', fileName: 'mid.mp4', lat: 50, lon: 15 },
    { fingerprint: 'map-pin-east', fileName: 'east.mp4', lat: 44, lon: 22 },
  ] as const;

  const globalCatalog = new SqliteGlobalCatalogStore({ homeDirectory });
  try {
    expectOk(await globalCatalog.upsertFolder({
      folderId,
      currentPath: folderPath,
      displayName: 'Located Clips',
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    }));
    for (const pin of pins) {
      writeFileSync(join(folderPath, pin.fileName), Buffer.from([0]));
      expectOk(await globalCatalog.upsertFile({
        fingerprint: pin.fingerprint,
        folderId,
        fileName: pin.fileName,
        size: 1,
        durationS: null,
        width: null,
        height: null,
        gpsLat: pin.lat,
        gpsLon: pin.lon,
        processedAt: timestamp,
        analyzer: 'harness',
        model: 'claude-code',
        missingAt: null,
        capturedAt: timestamp,
        capturedAtSource: 'container',
        gpsSource: 'camera',
        gpsAccuracyM: null,
        gpsIntervalKind: null,
        gpsResolvedAt: timestamp,
        place: null,
      }));
      expectOk(await globalCatalog.upsertAnalysis({
        fingerprint: pin.fingerprint,
        finalName: null,
        description: `Clip ${pin.fileName}.`,
        transcript: null,
        language: 'en',
        tags: [],
      }));
    }
  } finally {
    expectOk(await globalCatalog.dispose());
  }
};

async function launch(workdir: string): Promise<Session> {
  const userDataDir = mkdtempSync(join(workdir, 'userdata-'));

  const app = await electron.launch({
    args: [ELECTRON_MAIN, `--user-data-dir=${userDataDir}`],
    cwd: REPO_ROOT,
    env: desktopLaunchEnv(userDataDir, {
      AVC_RENDERER_HTML: RENDERER_HTML,
      AVC_HOME_DIRECTORY: isolatedHome(workdir),
    }),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expectInactiveWindow(app);
  await page.waitForFunction(() => window.desktopBridge !== undefined);

  await dismissSetupWizard(page);

  return { app, page };
}

test.describe('Map surface', () => {
  test('shows an honest empty state on a home with no GPS-located media', async () => {
    const workdir = makeEmptyWorkdir('map-empty-state');
    const session = await launch(workdir);
    try {
      await session.page.getByTestId('mode-library').click();
      await session.page.getByTestId('subnav-map').click();

      const emptyState = session.page.getByTestId('map-empty-state');
      await expect(emptyState).toBeVisible({ timeout: 20_000 });
      await expect(session.page.getByTestId('map-loading')).toHaveCount(0);
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });

  test('zooms smoothly around an off-center hovered pin on small wheel steps', async () => {
    const workdir = makeEmptyWorkdir('map-wheel-zoom');
    await seedLocatedCatalog(workdir);
    const session = await launch(workdir);
    try {
      await session.page.getByTestId('mode-library').click();
      await session.page.getByTestId('subnav-map').click();

      const canvas = session.page.getByTestId('map-canvas');
      await expect(canvas).toBeVisible({ timeout: 20_000 });
      const westPin = session.page.getByRole('button', { name: 'west.mp4' });
      const midPin = session.page.getByRole('button', { name: 'mid.mp4' });
      await expect(westPin).toBeVisible({ timeout: 20_000 });
      await expect(midPin).toBeVisible({ timeout: 20_000 });

      await expect.poll(async () => {
        const canvasBox = await canvas.boundingBox();
        const svgWidth = await canvas.locator('> svg').getAttribute('width');
        if (canvasBox === null || svgWidth === null) return false;
        return Math.abs(Number.parseFloat(svgWidth) - canvasBox.width) < 2;
      }).toBe(true);

      const canvasBox = await canvas.boundingBox();
      const westBefore = await westPin.boundingBox();
      const midBefore = await midPin.boundingBox();
      if (canvasBox === null || westBefore === null || midBefore === null) {
        throw new Error('Expected map canvas and pins to have visible bounding boxes');
      }

      const canvasCenterX = canvasBox.x + canvasBox.width / 2;
      const canvasCenterY = canvasBox.y + canvasBox.height / 2;
      const pointerX = westBefore.x + westBefore.width / 2;
      const pointerY = westBefore.y + westBefore.height / 2;
      const midCenterBeforeX = midBefore.x + midBefore.width / 2;
      const midCenterBeforeY = midBefore.y + midBefore.height / 2;
      expect(Math.hypot(pointerX - canvasCenterX, pointerY - canvasCenterY)).toBeGreaterThan(50);

      const distanceBefore = Math.hypot(midCenterBeforeX - pointerX, midCenterBeforeY - pointerY);

      await westPin.hover();
      for (let step = 0; step < 4; step += 1) {
        await session.page.mouse.wheel(0, -60);
      }

      await expect.poll(async () => {
        const westNow = await westPin.boundingBox();
        const midNow = await midPin.boundingBox();
        if (westNow === null || midNow === null) return 1;
        const distanceNow = Math.hypot(
          midNow.x + midNow.width / 2 - (westNow.x + westNow.width / 2),
          midNow.y + midNow.height / 2 - (westNow.y + westNow.height / 2),
        );
        return distanceNow / distanceBefore;
      }).toBeGreaterThan(1.3);

      const westAfter = await westPin.boundingBox();
      const midAfter = await midPin.boundingBox();
      if (westAfter === null || midAfter === null) {
        throw new Error('Expected hovered and reference pins to stay visible after zooming');
      }

      const westCenterAfterX = westAfter.x + westAfter.width / 2;
      const westCenterAfterY = westAfter.y + westAfter.height / 2;
      const midCenterAfterX = midAfter.x + midAfter.width / 2;
      const midCenterAfterY = midAfter.y + midAfter.height / 2;
      const zoomRatio = Math.hypot(midCenterAfterX - westCenterAfterX, midCenterAfterY - westCenterAfterY) / distanceBefore;

      expect(zoomRatio).toBeGreaterThan(1.3);
      expect(zoomRatio).toBeLessThan(1.7);
      expect(pointerX).toBeGreaterThanOrEqual(westAfter.x);
      expect(pointerX).toBeLessThanOrEqual(westAfter.x + westAfter.width);
      expect(pointerY).toBeGreaterThanOrEqual(westAfter.y);
      expect(pointerY).toBeLessThanOrEqual(westAfter.y + westAfter.height);
      expect(Math.hypot(westCenterAfterX - pointerX, westCenterAfterY - pointerY)).toBeLessThan(10);
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });

  test('keeps the map in place and skips pins outside the view when Tab moves between pins', async () => {
    const workdir = makeEmptyWorkdir('map-tab-pins');
    await seedLocatedCatalog(workdir);
    const session = await launch(workdir);
    const { page } = session;
    try {
      await page.getByTestId('mode-library').click();
      await page.getByTestId('subnav-map').click();

      const canvas = page.getByTestId('map-canvas');
      const westPin = page.getByRole('button', { name: 'west.mp4' });
      const midPin = page.getByRole('button', { name: 'mid.mp4' });
      await expect(midPin).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => {
        const box = await canvas.boundingBox();
        const svgWidth = await canvas.locator('> svg').getAttribute('width');
        return box !== null && svgWidth !== null && Math.abs(Number.parseFloat(svgWidth) - box.width) < 2;
      }).toBe(true);

      const centerX = async (pin: typeof westPin): Promise<number> => {
        const box = await pin.boundingBox();
        if (box === null) throw new Error('Expected the pin to have a bounding box');
        return box.x + box.width / 2;
      };
      const canvasBox = await canvas.boundingBox();
      if (canvasBox === null) throw new Error('Expected the map canvas to have a bounding box');
      const rightEdge = canvasBox.x + canvasBox.width;
      const moveMidPinTo = async (targetX: number): Promise<void> => {
        await westPin.hover();
        const west = await centerX(westPin);
        const factor = (targetX - west) / ((await centerX(midPin)) - west);
        const deltaY = -Math.log2(factor) / 0.002;
        const events = Math.ceil(Math.abs(deltaY) / 400);
        for (let event = 0; event < events; event += 1) await page.mouse.wheel(0, deltaY / events);
        await expect.poll(async () => Math.abs((await centerX(midPin)) - targetX)).toBeLessThan(3);
      };
      const tabThroughMap = async (): Promise<string[]> => {
        await canvas.click({ position: { x: 5, y: 5 } });
        await expect(canvas).toBeFocused();
        const labels: string[] = [];
        for (let press = 0; press < 12; press += 1) {
          await page.keyboard.press('Tab');
          const label = await canvas.locator(':focus').getAttribute('aria-label', { timeout: 500 }).catch(() => null);
          if (label === null) break;
          labels.push(label);
        }
        return labels;
      };
      const scrollOffset = () => canvas.evaluate((node) => ({ left: node.scrollLeft, top: node.scrollTop }));

      await moveMidPinTo(rightEdge - 4);
      const westInPlace = await centerX(westPin);
      expect(await tabThroughMap()).toContain('mid.mp4');
      expect(await scrollOffset()).toEqual({ left: 0, top: 0 });
      expect(Math.abs((await centerX(westPin)) - westInPlace)).toBeLessThan(1);

      await moveMidPinTo(rightEdge + 30);
      const labels = await tabThroughMap();
      expect(labels).toContain('west.mp4');
      expect(labels).not.toContain('mid.mp4');
      expect(await scrollOffset()).toEqual({ left: 0, top: 0 });
      expect(Math.abs((await centerX(westPin)) - westInPlace)).toBeLessThan(3);
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });

  test('keeps keyboard control on the map when a focused pin pans out of view', async () => {
    const workdir = makeEmptyWorkdir('map-keyboard-focus');
    await seedLocatedCatalog(workdir);
    const session = await launch(workdir);
    const { page } = session;
    try {
      await page.getByTestId('mode-library').click();
      await page.getByTestId('subnav-map').click();

      const canvas = page.getByTestId('map-canvas');
      const westPin = page.getByRole('button', { name: 'west.mp4' });
      await expect(westPin).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => {
        const box = await canvas.boundingBox();
        const svgWidth = await canvas.locator('> svg').getAttribute('width');
        return box !== null && svgWidth !== null && Math.abs(Number.parseFloat(svgWidth) - box.width) < 2;
      }).toBe(true);

      const midPin = page.getByRole('button', { name: 'mid.mp4' });
      const tabTo = async (pin: typeof westPin, name: string): Promise<void> => {
        await canvas.click({ position: { x: 5, y: 5 } });
        await expect(canvas).toBeFocused();
        for (let press = 0; press < 10; press += 1) {
          await page.keyboard.press('Tab');
          const focusedLabel = await canvas.locator(':focus').getAttribute('aria-label', { timeout: 500 }).catch(() => null);
          if (focusedLabel === name) break;
        }
        await expect(pin).toBeFocused();
      };

      await tabTo(midPin, 'mid.mp4');
      const midBeforeZoom = await midPin.boundingBox();
      if (midBeforeZoom === null) throw new Error('Expected mid.mp4 to have a visible bounding box');
      await page.keyboard.press('-');
      await expect.poll(async () => (await midPin.boundingBox())?.x).not.toBe(midBeforeZoom.x);
      await expect(midPin).toBeFocused();
      await page.keyboard.press('+');
      await expect.poll(async () => (await midPin.boundingBox())?.x).toBe(midBeforeZoom.x);
      await expect(midPin).toBeFocused();

      await tabTo(westPin, 'west.mp4');
      let stepsAway = 0;
      for (; stepsAway < 40; stepsAway += 1) {
        if ((await westPin.count()) === 0) break;
        await page.keyboard.press('ArrowLeft');
      }
      expect(stepsAway).toBeGreaterThan(0);
      await expect(westPin).toHaveCount(0);
      await expect(canvas).toBeFocused();

      for (let step = 0; step < stepsAway; step += 1) {
        await page.keyboard.press('ArrowRight');
      }
      await expect(westPin).toBeVisible();
      await expect(westPin).toHaveAttribute('tabindex', '0');

      const canvasBox = await canvas.boundingBox();
      const westBox = await westPin.boundingBox();
      if (canvasBox === null || westBox === null) {
        throw new Error('Expected map canvas and west.mp4 pin to have visible bounding boxes');
      }
      const westCenterX = westBox.x + westBox.width / 2;
      const westCenterY = westBox.y + westBox.height / 2;
      expect(westCenterX).toBeGreaterThanOrEqual(canvasBox.x);
      expect(westCenterX).toBeLessThanOrEqual(canvasBox.x + canvasBox.width);
      expect(westCenterY).toBeGreaterThanOrEqual(canvasBox.y);
      expect(westCenterY).toBeLessThanOrEqual(canvasBox.y + canvasBox.height);
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });
});
