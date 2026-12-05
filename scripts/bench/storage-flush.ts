import { fork } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { catalogFileSchema, ok, type AppError, type Result } from '@core/domain/index.js';

import { SqliteGlobalCatalogStore } from '../../adapters/db/global-catalog.js';

const positiveCount = z.string().regex(/^[0-9]+$/).transform(Number).pipe(z.int().positive());
const countsSchema = z.object({ rows: positiveCount, writes: positiveCount });
type Counts = z.output<typeof countsSchema>;

const sceneTags = ['coast', 'forest', 'market', 'mountain', 'river', 'street'];
const sentences = [
  'The camera follows the group along a narrow path before stopping beside the old wooden fence.',
  'There is a brief pause as the sun moves behind the clouds and the wind picks up.',
  'The scene opens on a wide view, then cuts to a close-up of the water and stones.',
  'A voice points out the next stop while people gather their bags in the background.',
  'Footsteps and distant traffic are audible as the shot pans across the open space.',
  'Several people turn back to wave before walking out of view near the end of the clip.',
];

const fingerprintAt = (index: number): string => `vid_${String(index).padStart(7, '0')}`;

const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
};

const requireOk = <T>(result: Result<T, AppError>, operation: string): T => {
  if (!result.ok) throw new Error(`${operation} failed: ${result.error.code}`);
  return result.value;
};

const seed = async (home: string, rows: number): Promise<void> => {
  const random = seededRandom(20_260_102);
  const choose = (items: readonly string[], fallback: string): string =>
    items[Math.floor(random() * items.length)] ?? fallback;
  const text = (length: number): string => Array.from({ length }, () => choose(sentences, '')).join(' ');
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const folderId = '11111111-1111-4111-8111-111111111111';
  const firstSeenAt = '2020-01-01T00:00:00.000Z';
  try {
    requireOk(await catalog.withBatch(async () => {
      const folder = await catalog.upsertFolder({
        folderId,
        currentPath: '/benchmark-media/field-recordings/videos',
        displayName: 'Field recordings',
        firstSeenAt,
        lastSeenAt: firstSeenAt,
      });
      if (!folder.ok) return folder;
      for (let index = 0; index < rows; index += 1) {
        const fingerprint = fingerprintAt(index);
        const scene = choose(sceneTags, 'outdoors');
        const date = new Date(Date.parse(firstSeenAt) + index * 7 * 60_000).toISOString();
        const file = await catalog.upsertFile(catalogFileSchema.parse({
          fingerprint,
          folderId,
          fileName: `${date.slice(0, 10)}/${scene}/wide-angle-clip-${String(index).padStart(7, '0')}.mp4`,
          size: 20_000_000,
          durationS: 45,
          width: 1920,
          height: 1080,
          processedAt: date,
          capturedAt: date,
          capturedAtSource: 'container',
          analyzer: 'harness',
          model: 'harness-1',
        }));
        if (!file.ok) return file;
        const transcriptLength = random() < 0.25 ? 0 : 1 + Math.floor(random() * 9);
        const analysis = await catalog.upsertAnalysis({
          fingerprint,
          finalName: `${scene}-wide-angle-field-recording.mp4`,
          description: text(1 + Math.floor(random() * 3)),
          transcript: transcriptLength === 0 ? null : text(transcriptLength),
          tags: [scene, 'outdoors', 'wide-angle', random() < 0.5 ? 'morning' : 'afternoon'],
          language: 'en',
        });
        if (!analysis.ok) return analysis;
        if ((index + 1) % 5000 === 0) console.error(`Seeded ${String(index + 1)} / ${String(rows)} videos`);
      }
      return ok(undefined);
    }), 'Catalog seed');
  } finally {
    requireOk(await catalog.dispose(), 'Seed catalog dispose');
  }
};

const stats = (samples: readonly number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = ((sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return { median, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0, max: sorted.at(-1) ?? 0 };
};

const rssMb = (): number => process.memoryUsage.rss() / 1024 ** 2;

const measure = async (home: string, { rows, writes }: Counts) => {
  const rssBaselineMb = rssMb();
  const startedAt = performance.now();
  const catalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  const writeFlushSamples: number[] = [];
  const flushSamples: number[] = [];
  let openMs: number;
  let rssAfterOpenMb: number;
  let rssPeakMb: number;
  try {
    const first = await catalog.getFile(fingerprintAt(0));
    openMs = performance.now() - startedAt;
    rssAfterOpenMb = rssMb();
    if (requireOk(first, 'First read') === null) throw new Error('First seeded video not found');
    rssPeakMb = Math.max(rssBaselineMb, rssAfterOpenMb);
    for (let index = 0; index < writes; index += 1) {
      const row = [fingerprintAt(index % rows)];
      const hiddenAt = Math.floor(index / rows) % 2 === 0 ? 1_700_000_000_000 : null;
      const writeStartedAt = performance.now();
      const updated = await catalog.setHidden(row, hiddenAt);
      const flushStartedAt = performance.now();
      const flushed = await catalog.flush();
      const flushedAt = performance.now();
      rssPeakMb = Math.max(rssPeakMb, rssMb());
      if (requireOk(updated, 'Single-row write').changed !== 1) throw new Error('Expected exactly one changed row');
      requireOk(flushed, 'Catalog flush');
      writeFlushSamples.push(flushedAt - writeStartedAt);
      flushSamples.push(flushedAt - flushStartedAt);
    }
  } finally {
    requireOk(await catalog.dispose(), 'Measured catalog dispose');
  }
  return {
    rows,
    writes,
    dbBytes: statSync(catalog.databasePath()).size,
    openMs,
    rssBaselineMb,
    rssAfterOpenMb,
    rssPeakMb,
    maxRssMb: process.resourceUsage().maxRSS / 1024,
    writeFlushMs: stats(writeFlushSamples),
    flushMs: stats(flushSamples),
    nodeVersion: process.version,
  };
};

const run = async (): Promise<void> => {
  const measuring = process.send !== undefined && process.argv[2] === 'measure';
  const { values } = parseArgs({
    args: process.argv.slice(measuring ? 4 : 2),
    options: { rows: { type: 'string', default: '50000' }, writes: { type: 'string', default: '25' } },
  });
  const counts = countsSchema.parse(values);

  if (measuring) {
    const home = z.string().min(1).parse(process.argv[3]);
    console.log(JSON.stringify(await measure(home, counts)));
    return;
  }

  const home = mkdtempSync(path.join(tmpdir(), 'storage-bench-'));
  try {
    console.error(`Seeding ${String(counts.rows)} videos`);
    await seed(home, counts.rows);
    console.error(`Measuring catalog open and ${String(counts.writes)} single-row writes with flush`);
    await new Promise<void>((resolve, reject) => {
      const child = fork(fileURLToPath(import.meta.url), ['measure', home, ...process.argv.slice(2)], {
        execArgv: ['--import', 'tsx'],
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`Measurement process failed: ${signal ?? String(code)}`));
      });
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

await run();
