import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '../../adapters/db/index.js';
import { openReadOnlyDatabase } from '../../adapters/db/sqlite-client.js';
import { derivedFolderId, FACE_EMBEDDING_DIM, PET_EMBEDDING_DIM, type AppError, type PetSpecies, type Result } from '../../core/domain/index.js';
import { REAL_JPEG_RED_LARGE } from '../fixtures/real-jpegs.js';
import { desktopLaunchEnv, dismissSetupWizard, ELECTRON_MAIN, expectInactiveWindow, isolatedHome, makeEmptyWorkdir, removeTempDir, RENDERER_HTML, REPO_ROOT, stubOpenDialog } from './helpers.js';

interface Session {
  app: ElectronApplication;
  page: Page;
}

interface SeededPet {
  personId: string;
  displayName: string | null;
  species: PetSpecies;
  direction: readonly number[];
}

const TIMESTAMP = '2026-08-16T12:00:00.000Z';
const FOLDER_ID = '60606060-6060-4060-8060-606060606060';
const CONFIG_ID = 'cfg_606060606060';
const PERSON_ID = 'person-ada';

const PETS: readonly SeededPet[] = [
  { personId: 'pet-rex', displayName: 'Rex', species: 'dog', direction: [1, 0, 0] },
  { personId: 'pet-second-dog', displayName: null, species: 'dog', direction: [0.5, 0.866, 0] },
  { personId: 'pet-third-dog', displayName: null, species: 'dog', direction: [0.4, 0.231, 0.887] },
  { personId: 'pet-first-cat', displayName: 'Mia', species: 'cat', direction: [0, 0, 0, 1] },
  { personId: 'pet-second-cat', displayName: null, species: 'cat', direction: [0, 0, 0, 0, 1] },
];

const expectOk = <T>(result: Result<T, AppError>): void => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
};

const vector = (kind: 'face' | 'pet', direction: readonly number[]): number[] =>
  Array.from({ length: kind === 'pet' ? PET_EMBEDDING_DIM : FACE_EMBEDDING_DIM }, (_value, index) => direction[index] ?? 0);

const videoFingerprint = (index: number): string => `pet-video-${String(index)}`;
const photoFingerprint = (index: number): string => `ph_600000000000000${String(index)}`;

const seedCatalog = async (home: string, folder: string): Promise<void> => {
  mkdirSync(folder, { recursive: true });
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const photos = new SqlitePhotosStore({ homeDirectory: home });
  const seen = { displayName: 'Pets', firstSeenAt: TIMESTAMP, lastSeenAt: TIMESTAMP };
  const noGps = { gpsLat: null, gpsLon: null, gpsSource: null, gpsAccuracyM: null, gpsIntervalKind: null, gpsResolvedAt: null };
  try {
    const photoFolderId = derivedFolderId(folder);
    expectOk(await catalog.upsertFolder({ folderId: FOLDER_ID, currentPath: folder, ...seen }));
    expectOk(await photos.upsertFolder({ folderId: photoFolderId, currentPath: folder, defaultConfigId: null, ...seen }));
    expectOk(await photos.upsertAnalysisConfig({
      configId: CONFIG_ID,
      descriptorJson: JSON.stringify({ family: 'harness', providerId: 'claude-code', output_language: 'en' }),
      label: 'harness · claude-code · en',
      now: TIMESTAMP,
    }));
    for (const index of PETS.keys()) {
      const video = `pet-${String(index)}.mp4`;
      const photo = `pet-${String(index)}.jpg`;
      writeFileSync(join(folder, video), Buffer.from([0]));
      writeFileSync(join(folder, photo), REAL_JPEG_RED_LARGE);
      expectOk(await catalog.upsertFile({
        fingerprint: videoFingerprint(index),
        folderId: FOLDER_ID,
        fileName: video,
        size: 1,
        durationS: null,
        width: null,
        height: null,
        processedAt: TIMESTAMP,
        analyzer: 'harness',
        model: 'claude-code',
        missingAt: null,
        capturedAt: TIMESTAMP,
        capturedAtSource: 'container',
        place: null,
        ...noGps,
      }));
      expectOk(await catalog.upsertAnalysis({
        fingerprint: videoFingerprint(index),
        finalName: null,
        description: `Clip ${String(index)}.`,
        transcript: null,
        language: 'en',
        tags: [],
      }));
      expectOk(await photos.upsertPhoto({
        fingerprint: photoFingerprint(index),
        folderId: photoFolderId,
        fileName: photo,
        currentPath: join(folder, photo),
        ext: 'jpg',
        size: REAL_JPEG_RED_LARGE.length,
        width: 1600,
        height: 1200,
        orientation: 1,
        cameraMake: null,
        cameraModel: null,
        lens: null,
        iso: null,
        fNumber: null,
        exposureTime: null,
        exifRating: null,
        capturedAt: TIMESTAMP,
        capturedAtSource: 'file_mtime',
        placeName: null,
        placeRegion: null,
        placeCountry: null,
        placeCountryCode: null,
        placeDistanceM: null,
        placeDataset: null,
        discoveredAt: TIMESTAMP,
        exifReadAt: TIMESTAMP,
        proxyState: 'pending',
        proxyWidth: null,
        proxyHeight: null,
        thumbState: 'pending',
        missingAt: null,
        selectedConfigId: null,
        ...noGps,
      }));
      expectOk(await photos.recordPhotoAnalysis({
        fingerprint: photoFingerprint(index),
        configId: CONFIG_ID,
        description: `Photo ${String(index)}.`,
        scene: 'animal',
        quality: 'good',
        language: 'en',
        analyzer: 'harness',
        model: 'claude-code',
        batchSize: 1,
        usageJson: null,
        tags: [],
        createdAt: TIMESTAMP,
      }));
    }

    const observe = async (
      subject: { kind: 'face' } | { kind: 'pet'; species: PetSpecies },
      personId: string,
      fileIndex: number,
      direction: readonly number[],
    ): Promise<void> => {
      for (const [media, fingerprint] of [['video', videoFingerprint(fileIndex)], ['photo', photoFingerprint(fileIndex)]] as const) {
        expectOk(await catalog.upsertFaceObservation({
          obsId: `${fingerprint}:${subject.kind}:1:1`,
          fingerprint,
          ...subject,
          frameTsS: media === 'video' ? 1 : null,
          bbox: { x: 0, y: 0, width: 80, height: 80 },
          embedding: vector(subject.kind, direction),
          quality: 0.9,
          personId,
          cropPath: null,
          media,
        }));
      }
    };
    expectOk(await catalog.upsertPerson({
      personId: PERSON_ID, displayName: 'Ada', kind: 'face', createdAt: TIMESTAMP, centroid: vector('face', [1]), exemplarCount: 1,
    }));
    await observe({ kind: 'face' }, PERSON_ID, 0, [1]);
    for (const [index, pet] of PETS.entries()) {
      expectOk(await catalog.upsertPerson({
        personId: pet.personId,
        displayName: pet.displayName,
        kind: 'pet',
        createdAt: `2026-08-16T12:0${String(index)}:00.000Z`,
        centroid: vector('pet', pet.direction),
        exemplarCount: 1,
      }));
      await observe({ kind: 'pet', species: pet.species }, pet.personId, index, pet.direction);
    }
  } finally {
    expectOk(await photos.dispose());
    expectOk(await catalog.dispose());
  }
};

const launch = async (home: string, userDataDir: string): Promise<Session> => {
  const app = await electron.launch({
    args: [ELECTRON_MAIN, `--user-data-dir=${userDataDir}`],
    cwd: REPO_ROOT,
    env: desktopLaunchEnv(userDataDir, {
      AVC_RENDERER_HTML: RENDERER_HTML,
      AVC_HOME_DIRECTORY: home,
      AI_VIDEO_CATALOGER_DISABLE_KEYCHAIN: '1',
    }),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expectInactiveWindow(app);
  await page.waitForFunction(() => window.desktopBridge !== undefined);
  await dismissSetupWizard(page);
  return { app, page };
};

const openFolder = async ({ app, page }: Session, folder: string): Promise<void> => {
  await page.getByTestId('mode-analysis').click();
  await stubOpenDialog(app, folder);
  await page.getByRole('button', { name: /open folder|otwórz folder/i }).first().click();
  await expect(page.getByText(folder)).toBeVisible({ timeout: 30_000 });
};

const turnOn = async (page: Page, switchName: RegExp): Promise<void> => {
  await page.getByTestId('open-settings-button').click();
  const control = page.getByRole('switch', { name: switchName });
  await expect(control).not.toBeChecked();
  await control.click();
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-modal')).toBeHidden();
};

const openPeople = async (page: Page): Promise<void> => {
  await page.getByTestId('mode-library').click();
  await page.getByTestId('subnav-people').click();
};

const card = (page: Page, personId: string): Locator =>
  page.locator(`[data-testid="people-card"][data-person-id="${personId}"]`);

const tick = async (page: Page, personId: string): Promise<void> => {
  await card(page, personId).hover();
  await card(page, personId).getByRole('checkbox').click();
};

const questionPair = async (page: Page): Promise<string> => {
  const ids = await Promise.all(['a', 'b'].map((side) =>
    page.getByTestId(`people-pair-review-person-${side}`).getAttribute('data-person-id')));
  return ids.join('|');
};

const petDecisions = async (home: string): Promise<Record<string, number>> => {
  const db = openReadOnlyDatabase(join(home, '.ai-video-cataloger', 'catalog.db'));
  try {
    const result = db.exec(
      'SELECT d.decision, COUNT(*) FROM people_pair_decisions d'
      + " JOIN face_observations o ON o.obs_id = d.obs_a_id WHERE o.kind = 'pet' GROUP BY d.decision",
    );
    return Object.fromEntries(z.array(z.tuple([z.string(), z.number()])).parse(result[0]?.values ?? []));
  } finally {
    db.close();
  }
};

test.describe('Pets next to people', () => {
  test('pets are renamed, merged and reviewed in the app, apart from people, and the results outlive a relaunch', async () => {
    const workdir = makeEmptyWorkdir('pets-review');
    const home = isolatedHome(workdir);
    const folder = join(workdir, 'media');
    const userDataDir = join(workdir, 'userdata');
    mkdirSync(userDataDir, { recursive: true });
    await seedCatalog(home, folder);

    let session = await launch(home, userDataDir);
    try {
      const { page } = session;
      await openFolder(session, folder);
      await turnOn(page, /pet recognition|rozpoznawanie zwierząt/i);
      await openPeople(page);

      const petsButton = page.getByTestId('people-kind-pet');
      const peopleButton = page.getByTestId('people-kind-face');
      await expect(petsButton).toHaveAttribute('aria-pressed', 'true');
      await expect(petsButton).toContainText('(5)');
      await expect(page.getByTestId('people-card')).toHaveCount(5);
      await expect(page.getByTestId('people-models-banner')).toBeVisible();
      await expect(page.getByTestId('people-index-pets')).toBeDisabled();
      await expect(page.getByTestId('people-regroup-pets')).toBeDisabled();
      await expect(card(page, 'pet-second-dog')).toContainText(/Pet \d|Zwierzak \d/);
      await expect(card(page, 'pet-first-cat')).toContainText(/Cat|Kot/);

      await peopleButton.click();
      await expect(page.getByTestId('people-disabled-state')).toBeVisible();
      await expect(page.getByTestId('people-card')).toHaveCount(0);

      await turnOn(page, /face grouping|grupowanie twarzy/i);
      await expect(peopleButton).toContainText('(1)');
      await expect(card(page, PERSON_ID)).toBeVisible();
      await expect(card(page, 'pet-rex')).toHaveCount(0);
      await petsButton.click();
      await expect(page.getByTestId('people-card')).toHaveCount(5);
      await expect(card(page, PERSON_ID)).toHaveCount(0);

      await card(page, 'pet-second-dog').getByRole('button', { name: /more actions|więcej działań/i }).click();
      await page.getByTestId('people-rename').click();
      await page.getByTestId('people-rename-input').fill('Luna');
      await page.getByTestId('people-rename-save').click();
      await expect(card(page, 'pet-second-dog').getByText('Luna')).toBeVisible();

      await tick(page, 'pet-first-cat');
      await tick(page, 'pet-second-cat');
      await page.getByTestId('people-merge-selected').click();
      await expect(page.getByTestId('people-merge-body')).toContainText('Mia');
      await page.getByTestId('people-merge-confirm').click();
      await expect(card(page, 'pet-second-cat')).toHaveCount(0);
      await expect(petsButton).toContainText('(4)');

      const review = page.getByTestId('people-pair-review-open');
      await expect(review).toContainText('(3)');
      await review.click();
      await expect(page.getByTestId('people-pair-review-question')).toHaveText(/^(Same pet\?|Ten sam zwierzak\?)$/);
      const position = page.getByTestId('people-pair-review-position');
      await expect(position).toContainText(/1\D+3/);
      const firstPair = await questionPair(page);
      await page.keyboard.press('2');
      await expect(position).toContainText(/2\D+3/);
      await page.keyboard.press('Backspace');
      await expect(position).toContainText(/1\D+3/);
      await expect.poll(() => questionPair(page)).toBe(firstPair);
      await page.keyboard.press('3');
      await expect(position).toContainText(/2\D+3/);
      await page.keyboard.press('1');
      await expect(page.getByTestId('people-pair-review-confirm')).toBeVisible();
      await page.getByTestId('people-pair-review-confirm-accept').click();
      await expect(page.getByTestId('people-pair-review-confirm')).toBeHidden();
      await expect.poll(() => petDecisions(home)).toEqual({ skip: 1, same: 1 });
      await page.getByTestId('people-back-main').or(page.getByTestId('people-pair-review-done-back')).first().click();
      await expect(petsButton).toContainText('(3)');
      await expect(page.getByTestId('people-card')).toHaveCount(3);
      const cardsBefore = await page.getByTestId('people-card').allTextContents();

      await session.app.close();
      session = await launch(home, userDataDir);
      await openPeople(session.page);
      await expect(session.page.getByTestId('people-kind-pet')).toHaveAttribute('aria-pressed', 'true');
      await expect(session.page.getByTestId('people-card')).toHaveCount(3);
      expect(await session.page.getByTestId('people-card').allTextContents()).toEqual(cardsBefore);
      await session.page.getByTestId('people-kind-face').click();
      await expect(session.page.getByTestId('people-kind-face')).toContainText('(1)');
      expect(await petDecisions(home)).toEqual({ skip: 1, same: 1 });
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });

  test('a pet filters the Collection from its card, the Pets field and the file details', async () => {
    const workdir = makeEmptyWorkdir('pets-collection');
    const home = isolatedHome(workdir);
    const folder = join(workdir, 'media');
    const userDataDir = join(workdir, 'userdata');
    mkdirSync(userDataDir, { recursive: true });
    await seedCatalog(home, folder);

    const session = await launch(home, userDataDir);
    try {
      const { page } = session;
      await openFolder(session, folder);
      await openPeople(page);
      await expect(page.getByTestId('people-off-banner')).toBeVisible();
      await card(page, 'pet-rex').getByTestId('people-card-body').click();

      const tiles = page.getByTestId('library-grid').getByTestId('library-tile');
      const rexChip = page.getByTestId('library-chip-person:pet-rex');
      await expect(rexChip).toHaveText(/^(Pet|Zwierzę): Rex$/);
      await expect(tiles).toHaveCount(2);
      await expect(page.locator('[data-testid="library-tile"][data-media="video"]')).toHaveCount(1);
      await expect(page.locator('[data-testid="library-tile"][data-media="photo"]')).toHaveCount(1);

      await page.locator('[data-testid="library-tile"][data-media="photo"]').click();
      const viewer = page.getByTestId('library-media-viewer');
      await expect(viewer.getByTestId('library-media-viewer-people')).toContainText('Ada');
      await expect(viewer.getByTestId('library-media-viewer-pets')).toContainText('Rex');
      await page.getByTestId('library-media-viewer-close').click();
      await expect(viewer).toBeHidden();

      await rexChip.locator('svg').click();
      await expect(tiles).toHaveCount(10);
      await page.getByTestId('library-filter-pets').getByRole('combobox').click();
      await page.getByRole('option', { name: /^Mia/ }).click();
      await expect(page.getByTestId('library-chip-person:pet-first-cat')).toHaveText(/^(Pet|Zwierzę): Mia$/);
      await expect(tiles).toHaveCount(2);

      await page.getByTestId('library-chip-person:pet-first-cat').locator('svg').click();
      await expect(tiles).toHaveCount(10);
      await page.locator(`[data-testid="library-tile"][data-fingerprint="${videoFingerprint(0)}"]`).click();
      await viewer.getByTestId('library-media-viewer-pet-chip').click();
      await expect(viewer).toBeHidden();
      await expect(rexChip).toBeVisible();
      await expect(tiles).toHaveCount(2);
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(workdir);
    }
  });
});
