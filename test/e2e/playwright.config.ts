import { defineConfig, type ReporterDescription } from '@playwright/test';

const jsonReportFile = process.env.AVC_E2E_JSON_REPORT;
const jsonReporter: ReporterDescription[] =
  jsonReportFile === undefined || jsonReportFile === ''
    ? []
    : [['json', { outputFile: jsonReportFile }]];

export default defineConfig({
  testDir: '.',
  globalSetup: './preflight.ts',
  fullyParallel: false,
  workers: 1,
  retries: 1,
  failOnFlakyTests: true,
  use: { trace: 'on-first-retry' },
  timeout: 600_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['./matrix-reporter.ts'], ...jsonReporter],
  projects: [
    { name: 'cli', testMatch: /scenarios\.spec\.ts/ },
    { name: 'gui', testMatch: /scenarios\.spec\.ts/ },
    { name: 'matrix', testMatch: /(matrix|faces-matrix)\.spec\.ts/ },
    { name: 'open-folder', testMatch: /open-folder\.spec\.ts/ },
    { name: 'settings', testMatch: /^(?!.*backup-).*settings\.spec\.ts/ },
    { name: 'backup-settings', testMatch: /backup-settings\.spec\.ts/ },
    { name: 'photos', testMatch: /photos\.spec\.ts/ },
    { name: 'people', testMatch: /people\.spec\.ts/ },
    { name: 'people-media', testMatch: /people-media\.spec\.ts/ },
    { name: 'people-pairs', testMatch: /people-pairs\.spec\.ts/ },
    { name: 'pets', testMatch: /pets\.spec\.ts/ },
    { name: 'library', testMatch: /library\.spec\.ts/ },
    { name: 'library-hide-trash', testMatch: /library-hide-trash\.spec\.ts/ },
    { name: 'map', testMatch: /map\.spec\.ts/ },
  ],
});
