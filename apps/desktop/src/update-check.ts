import { z } from 'zod';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/coderoadpl/ai-video-cataloger/releases/latest';
const PREFERRED_DMG = 'AI-Video-Cataloger-arm64.dmg';
const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;
const NUMERIC_IDENTIFIER = /^\d+$/;

type Ordering = -1 | 0 | 1;

const parseVersion = (text: string) => {
  const [match, major, minor, patch, suffix] = VERSION.exec(text) ?? [];
  if (match !== text) return null;
  if (major === undefined || minor === undefined || patch === undefined) return null;
  const prerelease = suffix?.split('.') ?? [];
  if (prerelease.some((part) => /^0\d+$/.test(part))) return null;
  return { major: BigInt(major), minor: BigInt(minor), patch: BigInt(patch), prerelease };
};

const compareNumbers = (left: bigint, right: bigint): Ordering => left < right ? -1 : left > right ? 1 : 0;

const compareIdentifiers = (left: string, right: string): Ordering => {
  const leftNumeric = NUMERIC_IDENTIFIER.test(left);
  const rightNumeric = NUMERIC_IDENTIFIER.test(right);
  if (leftNumeric && rightNumeric) return compareNumbers(BigInt(left), BigInt(right));
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
};

const comparePrereleases = (left: readonly string[], right: readonly string[]): Ordering => {
  if (left.length === 0 || right.length === 0) {
    return left.length === right.length ? 0 : left.length === 0 ? 1 : -1;
  }
  for (const [index, leftPart] of left.entries()) {
    const rightPart = right[index];
    if (rightPart === undefined) return 1;
    const order = compareIdentifiers(leftPart, rightPart);
    if (order !== 0) return order;
  }
  return left.length < right.length ? -1 : 0;
};

export const compareVersions = (left: string, right: string): Ordering | null => {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) return null;
  return compareNumbers(a.major, b.major)
    || compareNumbers(a.minor, b.minor)
    || compareNumbers(a.patch, b.patch)
    || comparePrereleases(a.prerelease, b.prerelease);
};

const releaseUrl = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = URL.parse(value);
  return url !== null && url.username === '' && url.password === '';
});

const releaseSchema = z.object({
  tag_name: z.string(),
  html_url: releaseUrl,
  draft: z.literal(false),
  prerelease: z.literal(false),
  assets: z.array(z.object({ name: z.string(), browser_download_url: releaseUrl })),
});

const parseRelease = (body: string) => {
  try {
    const parsed = releaseSchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export interface AvailableUpdate {
  kind: 'available';
  latest: string;
  current: string;
  releaseNotesUrl: string;
  downloadUrl: string;
}

interface FailedUpdateCheck {
  kind: 'failed';
  reason: 'offline' | 'http' | 'invalid-response';
  detail: string;
}

export type UpdateCheckResult = { kind: 'up-to-date'; latest: string } | AvailableUpdate | FailedUpdateCheck;

export type UpdateFetch = (url: string, options: RequestInit) => Promise<Response>;

const failed = (reason: FailedUpdateCheck['reason'], detail: string): FailedUpdateCheck => ({ kind: 'failed', reason, detail });

const fetchLatestRelease = async (fetch: UpdateFetch, current: string, signal: AbortSignal): Promise<UpdateCheckResult> => {
  try {
    const response = await fetch(LATEST_RELEASE_URL, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `AI-Video-Cataloger/${current}` },
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    if (!response.ok) return failed('http', `GitHub returned HTTP ${response.status}.`);
    const release = parseRelease(await response.text());
    if (release === null) return failed('invalid-response', 'GitHub did not return a usable stable release.');

    const order = compareVersions(release.tag_name, current);
    if (order === null) return failed('invalid-response', 'The release or installed version is invalid.');
    const latest = release.tag_name.replace(/^v/i, '');
    if (order <= 0) return { kind: 'up-to-date', latest };

    const asset = release.assets.find(({ name }) => name === PREFERRED_DMG)
      ?? release.assets.find(({ name }) => name.toLowerCase().endsWith('.dmg'));
    return {
      kind: 'available',
      latest,
      current,
      releaseNotesUrl: release.html_url,
      downloadUrl: asset?.browser_download_url ?? release.html_url,
    };
  } catch {
    return failed('offline', 'Could not reach GitHub.');
  }
};

export const checkForUpdates = async ({ fetch, currentVersion, timeoutMs = 10_000 }: {
  fetch: UpdateFetch;
  currentVersion: string;
  timeoutMs?: number;
}): Promise<UpdateCheckResult> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FailedUpdateCheck>((resolve) => {
    timer = setTimeout(() => {
      resolve(failed('offline', 'The update check timed out.'));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetchLatestRelease(fetch, currentVersion, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

type InstallResult = { kind: 'started' } | { kind: 'failed' };

export interface UpdateInstaller {
  install(update: AvailableUpdate): Promise<InstallResult>;
}

export const browserUpdateInstaller = (openExternal: (url: string) => Promise<void>): UpdateInstaller => ({
  async install(update) {
    try {
      await openExternal(update.downloadUrl);
      return { kind: 'started' };
    } catch {
      return { kind: 'failed' };
    }
  },
});
