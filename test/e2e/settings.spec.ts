import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { SqliteGlobalCatalogStore } from '../../adapters/db/index.js';
import { fileArtifactPath } from '../../adapters/whisper/index.js';
import { EMBEDDING_DIM_BY_KIND, FILE_ARTIFACTS, type AppError, type Result, type SubjectKind } from '../../core/domain/index.js';
import { desktopLaunchEnv, dismissSetupWizard, ELECTRON_MAIN, expectInactiveWindow, isolatedHome, makeEmptyWorkdir, removeTempDir, RENDERER_HTML, REPO_ROOT, stubOpenDialog } from './helpers.js';

interface Session {
  app: ElectronApplication;
  page: Page;
}

async function launch(workdir: string): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'avc-settings-userdata-'));
  mkdirSync(userDataDir, { recursive: true });

  const app = await electron.launch({
    args: [ELECTRON_MAIN, `--user-data-dir=${userDataDir}`],
    cwd: REPO_ROOT,
    env: desktopLaunchEnv(userDataDir, {
      AVC_RENDERER_HTML: RENDERER_HTML,
      AVC_HOME_DIRECTORY: isolatedHome(workdir),
      AI_VIDEO_CATALOGER_DISABLE_KEYCHAIN: '1',
    }),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expectInactiveWindow(app);
  await page.waitForFunction(() => window.desktopBridge !== undefined);

  await dismissSetupWizard(page);

  return { app, page };
}

const openFolder = async (session: Session, folder: string): Promise<void> => {
  const analysisTab = session.page.getByTestId('mode-analysis');
  await expect(analysisTab).toBeVisible({ timeout: 15_000 });
  await analysisTab.click();
  await expect(analysisTab).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });

  await stubOpenDialog(session.app, folder);
  const openFolderButton = session.page.getByRole('button', { name: /open folder|otwórz folder/i }).first();
  await expect(openFolderButton).toBeVisible({ timeout: 15_000 });
  await openFolderButton.click();
  await expect(session.page.getByText(folder)).toBeVisible({ timeout: 20_000 });
};

const TIMESTAMP = '2026-08-16T12:00:00.000Z';
const FOLDER_ID = '70707070-7070-4070-8070-707070707070';

function expectOk<T>(result: Result<T, AppError>): asserts result is { ok: true; value: T } {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
}

const SEEDED_SUBJECTS = [
  { kind: 'face', personId: 'person-seeded', displayName: 'Seeded Person' },
  { kind: 'pet', personId: 'pet-seeded', displayName: 'Seeded Pet' },
] as const;

const seedPersonAndPet = async (homeDirectory: string, folder: string): Promise<void> => {
  const fingerprint = 'video-seeded';
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory });
  try {
    expectOk(await catalog.upsertFolder({
      folderId: FOLDER_ID,
      currentPath: folder,
      displayName: 'Settings pets',
      firstSeenAt: TIMESTAMP,
      lastSeenAt: TIMESTAMP,
    }));
    expectOk(await catalog.upsertFile({
      fingerprint,
      folderId: FOLDER_ID,
      fileName: 'seeded.mp4',
      size: 1,
      durationS: null,
      width: null,
      height: null,
      gpsLat: null,
      gpsLon: null,
      processedAt: TIMESTAMP,
      analyzer: 'harness',
      model: 'claude-code',
      missingAt: null,
      capturedAt: TIMESTAMP,
      capturedAtSource: 'container',
      gpsSource: null,
      gpsAccuracyM: null,
      gpsIntervalKind: null,
      gpsResolvedAt: null,
      place: null,
    }));
    for (const { kind, personId, displayName } of SEEDED_SUBJECTS) {
      const embedding = Array.from({ length: EMBEDDING_DIM_BY_KIND[kind] }, (_value, index) => (index === 0 ? 1 : 0));
      expectOk(await catalog.upsertPerson({ personId, displayName, kind, createdAt: TIMESTAMP, centroid: embedding, exemplarCount: 1 }));
      expectOk(await catalog.upsertFaceObservation({
        obsId: `${fingerprint}:${kind}:1:1`,
        fingerprint,
        kind,
        ...(kind === 'pet' ? { species: 'dog' as const } : {}),
        frameTsS: 1,
        bbox: { x: 0, y: 0, width: 80, height: 80 },
        embedding,
        quality: 0.9,
        personId,
        cropPath: null,
        media: 'video',
      }));
    }
  } finally {
    expectOk(await catalog.dispose());
  }
};

const storedObservations = async (homeDirectory: string, kind: SubjectKind): Promise<number> => {
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory });
  try {
    const observations = await catalog.listFaceObservations({ kind });
    expectOk(observations);
    return observations.value.length;
  } finally {
    expectOk(await catalog.dispose());
  }
};

const damagePetPack = (homeDirectory: string): void => {
  const detector = fileArtifactPath(homeDirectory, FILE_ARTIFACTS['pet-detector/dfine-s-coco']);
  mkdirSync(dirname(detector), { recursive: true });
  writeFileSync(detector, 'interrupted download');
};

test.describe('Settings modal end to end', () => {
  test('changing whisper mode and tag language persists across reopen', async () => {
    const folder = makeEmptyWorkdir('settings-modal');
    const session = await launch(folder);
    try {
      await openFolder(session, folder);

      await session.page.getByTestId('open-settings-button').click();
      const modal = session.page.getByTestId('settings-modal');
      await expect(modal).toBeVisible({ timeout: 15_000 });

      const whisperSelect = session.page.getByTestId('whisper-mode-select');
      await expect(whisperSelect).toBeVisible({ timeout: 15_000 });
      await whisperSelect.click();
      await session.page.getByTestId('whisper-mode-option-skip').click();
      await expect(whisperSelect).toContainText(/skip|pomiń/i, { timeout: 15_000 });

      const tagLanguageSelect = session.page.getByTestId('tag-language-select');
      await tagLanguageSelect.click();
      await session.page.getByRole('listbox').locator('li[data-value="pl"]').click();

      await session.page.getByTestId('settings-save').click();
      await expect(session.page.getByTestId('saved-snackbar')).toBeVisible({ timeout: 15_000 });
      await expect(modal).toBeHidden({ timeout: 15_000 });

      await session.page.getByTestId('open-settings-button').click();
      await expect(modal).toBeVisible({ timeout: 15_000 });
      await expect(session.page.getByTestId('whisper-mode-select')).toContainText(/skip|pomiń/i, { timeout: 15_000 });
      await expect(session.page.getByTestId('tag-language-select')).toHaveText(/polski|polish/i, { timeout: 15_000 });

      await session.page.getByTestId('settings-cancel').click();
      await expect(modal).toBeHidden({ timeout: 15_000 });
    } finally {
      await session.app.close().catch(() => undefined);
      await removeTempDir(folder);
    }
  });

  test('pet recognition: pack removal, purge and a switch that survives a relaunch', async () => {
    const folder = makeEmptyWorkdir('settings-pets');
    const home = isolatedHome(folder);
    await seedPersonAndPet(home, folder);
    damagePetPack(home);

    const first = await launch(folder);
    try {
      const { page } = first;
      await openFolder(first, folder);
      await page.getByTestId('open-settings-button').click();
      const modal = page.getByTestId('settings-modal');
      const petsSwitch = page.getByRole('switch', { name: /pet recognition|rozpoznawanie zwierząt/i });
      await expect(petsSwitch).not.toBeChecked({ timeout: 15_000 });

      const pack = page.getByTestId('model-pack-pet');
      await expect(pack).toHaveAttribute('data-pack-state', 'damaged', { timeout: 15_000 });
      await expect(pack).toContainText('124 MiB');
      await expect(pack).toContainText('Apache-2.0');
      await page.getByTestId('model-pack-pet-remove').click();
      await page.getByTestId('model-pack-pet-remove-confirm').click();
      await expect(page.getByTestId('model-pack-pet-remove-confirm-dialog')).toBeHidden({ timeout: 15_000 });
      await expect(pack).toBeHidden({ timeout: 15_000 });

      const purge = page.getByTestId('pets-purge');
      await purge.click();
      const purgeDialog = page.getByTestId('pets-purge-confirm-dialog');
      await expect(purgeDialog).toContainText(/people are not affected|dane osób pozostaną bez zmian/i);
      await page.getByTestId('pets-purge-confirm-cancel').click();
      await expect(purgeDialog).toBeHidden({ timeout: 15_000 });
      await expect(purge).toBeVisible();

      await purge.click();
      await page.getByTestId('pets-purge-confirm').click();
      await expect(purgeDialog).toBeHidden({ timeout: 15_000 });
      await expect(purge).toBeHidden({ timeout: 15_000 });

      await petsSwitch.click();
      await expect(petsSwitch).toBeChecked();
      await expect(pack).toHaveAttribute('data-pack-state', 'missing', { timeout: 15_000 });
      await expect(page.getByTestId('model-pack-pet-install')).toBeEnabled();

      await page.getByTestId('settings-save').click();
      await expect(modal).toBeHidden({ timeout: 15_000 });
    } finally {
      await first.app.close().catch(() => undefined);
    }

    expect(await storedObservations(home, 'pet')).toBe(0);
    expect(await storedObservations(home, 'face')).toBe(1);

    const second = await launch(folder);
    try {
      const { page } = second;
      await openFolder(second, folder);
      await page.getByTestId('open-settings-button').click();
      await expect(page.getByRole('switch', { name: /pet recognition|rozpoznawanie zwierząt/i })).toBeChecked({ timeout: 15_000 });
      await expect(page.getByTestId('model-pack-pet')).toHaveAttribute('data-pack-state', 'missing', { timeout: 15_000 });
      await expect(page.getByTestId('pets-purge')).toBeHidden();
      await page.getByTestId('settings-cancel').click();
      await expect(page.getByTestId('settings-modal')).toBeHidden({ timeout: 15_000 });
    } finally {
      await second.app.close().catch(() => undefined);
      await removeTempDir(folder);
    }
  });
});
