import { createHash } from 'node:crypto';
import { constants, createReadStream, renameSync, rmSync } from 'node:fs';
import { access, copyFile, link, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  appError,
  canonicalPath,
  ok,
  type AppError,
  type Result,
} from '@core/domain/index.js';
import {
  SQLITE_SIDECAR_SUFFIXES,
  type DirectoryEntry,
  type FileStat,
  type FileSystemPort,
} from '@core/server/index.js';
import { z } from 'zod';

const PARTIAL_HASH_CHUNK_SIZE = 1024 * 1024;
const MAC_VOLUMES_DIRECTORY = '/Volumes';
const MISSING_ERRNO_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);
const errnoCodeSchema = z.object({ code: z.string() });
const READ_ONLY_ERRNO_CODES: ReadonlySet<string> = new Set(['EACCES', 'EROFS', 'EPERM']);

export interface NodeFileSystemPortOptions {
  workingDirectory?: string | undefined;
  tempDirectory?: string | undefined;
  homeDirectory?: string | undefined;
  volumesDirectory?: string | undefined;
}

export class NodeFileSystemPort implements FileSystemPort {
  private readonly workingDirectory: string;
  private readonly tempRoot: string;
  private readonly homeRoot: string;
  private readonly volumesRoot: string;

  constructor(options: NodeFileSystemPortOptions = {}) {
    this.workingDirectory = options.workingDirectory ?? process.cwd();
    this.tempRoot = options.tempDirectory ?? tmpdir();
    this.homeRoot = options.homeDirectory ?? homedir();
    this.volumesRoot = options.volumesDirectory ?? MAC_VOLUMES_DIRECTORY;
  }

  cwd(): string {
    return canonicalPath(this.workingDirectory);
  }

  resolve(value: string): string {
    return canonicalPath(path.resolve(this.workingDirectory, value));
  }

  dirname(value: string): string {
    return canonicalPath(path.dirname(value));
  }

  basename(value: string): string {
    return canonicalPath(path.basename(value));
  }

  basenameWithoutExtension(value: string): string {
    return canonicalPath(path.basename(value, path.extname(value)));
  }

  extname(value: string): string {
    return path.extname(value);
  }

  join(...segments: string[]): string {
    return canonicalPath(path.join(...segments));
  }

  async isDirectory(value: string): Promise<Result<boolean, AppError>> {
    try {
      const stats = await stat(value);
      return ok(stats.isDirectory());
    } catch (cause) {
      if (isMissing(cause)) return ok(false);
      return failure('read_error', cause, `Failed to stat: ${value}`);
    }
  }

  async isFile(value: string): Promise<Result<boolean, AppError>> {
    try {
      const stats = await stat(value);
      return ok(stats.isFile());
    } catch (cause) {
      if (isMissing(cause)) return ok(false);
      return failure('read_error', cause, `Failed to stat: ${value}`);
    }
  }

  async exists(value: string): Promise<Result<boolean, AppError>> {
    try {
      await access(value);
      return ok(true);
    } catch (cause) {
      if (isMissing(cause)) return ok(false);
      return failure('read_error', cause, `Failed to access: ${value}`);
    }
  }

  // macOS APFS and exFAT lookups are normalization-insensitive (measured on this machine), so
  // handing back NFC here is safe: opening an NFD-named file with its NFC path still resolves.
  async listDirectory(value: string): Promise<Result<DirectoryEntry[], AppError>> {
    try {
      const entries = await readdir(value, { withFileTypes: true });
      return ok(entries.map((entry) => ({
        name: canonicalPath(entry.name),
        path: canonicalPath(path.join(value, entry.name)),
        kind: directoryEntryKind(entry),
      })));
    } catch (cause) {
      if (isMissing(cause)) return ok([]);
      return failure('read_error', cause, `Failed to list directory: ${value}`);
    }
  }

  async stat(value: string): Promise<Result<FileStat, AppError>> {
    try {
      const stats = await stat(value);
      return ok({ size: stats.size, mtimeMs: stats.mtimeMs });
    } catch (cause) {
      if (isMissing(cause)) return { ok: false, error: appError('file_not_found', `File not found: ${value}`) };
      return failure('read_error', cause, `Failed to stat: ${value}`);
    }
  }

  async readTextFile(value: string): Promise<Result<string | null, AppError>> {
    try {
      return ok(await readFile(value, 'utf8'));
    } catch (cause) {
      if (isMissing(cause)) return ok(null);
      return failure('read_error', cause, `Failed to read file: ${value}`);
    }
  }

  async writeTextFile(value: string, content: string): Promise<Result<void, AppError>> {
    try {
      await writeFile(value, content, 'utf8');
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to write file: ${value}`);
    }
  }

  async ensureDirectory(value: string): Promise<Result<void, AppError>> {
    try {
      await mkdir(value, { recursive: true });
      return ok(undefined);
    } catch (cause) {
      return failure('internal', await unmaskedCause(value, cause), `Failed to create directory: ${value}`);
    }
  }

  async linkFile(from: string, to: string): Promise<Result<void, AppError>> {
    try {
      await link(from, to);
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to link ${from} to ${to}`);
    }
  }

  async copyFile(from: string, to: string): Promise<Result<void, AppError>> {
    try {
      await copyFile(from, to);
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to copy ${from} to ${to}`);
    }
  }

  async renamePath(from: string, to: string): Promise<Result<void, AppError>> {
    try {
      await rename(from, to);
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to rename ${from} to ${to}`);
    }
  }

  replaceSqliteDatabase(stagedPath: string, livePath: string): Result<void, AppError> {
    try {
      for (const suffix of SQLITE_SIDECAR_SUFFIXES) rmSync(`${livePath}${suffix}`, { force: true });
      renameSync(stagedPath, livePath);
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to replace SQLite database: ${livePath}`);
    }
  }

  async syncFile(value: string): Promise<Result<void, AppError>> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(value, 'r');
      await handle.sync();
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to sync file: ${value}`);
    } finally {
      await handle?.close();
    }
  }

  async syncDirectory(value: string): Promise<Result<void, AppError>> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(value, 'r');
      await handle.sync();
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to sync directory: ${value}`);
    } finally {
      await handle?.close();
    }
  }

  async deleteFile(value: string): Promise<Result<void, AppError>> {
    try {
      await rm(value, { force: true });
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to delete file: ${value}`);
    }
  }

  async deletePath(value: string): Promise<Result<void, AppError>> {
    try {
      await rm(value, { force: true, recursive: true });
      return ok(undefined);
    } catch (cause) {
      return failure('internal', cause, `Failed to delete path: ${value}`);
    }
  }

  async partialContentHash(value: string): Promise<Result<string | null, AppError>> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(value, 'r');
      const { size } = await handle.stat();
      const hash = createHash('sha256');
      hash.update(Buffer.from(size.toString()));
      hash.update(await readExactly(handle, 0, Math.min(PARTIAL_HASH_CHUNK_SIZE, size), value));
      if (size > PARTIAL_HASH_CHUNK_SIZE) {
        const lastChunkSize = Math.min(PARTIAL_HASH_CHUNK_SIZE, size - PARTIAL_HASH_CHUNK_SIZE);
        hash.update(await readExactly(handle, size - lastChunkSize, lastChunkSize, value));
      }
      return ok(hash.digest('hex').substring(0, 16));
    } catch (cause) {
      if (isMissingPath(cause)) return ok(null);
      return failure('read_error', cause, `Failed to hash file: ${value}`);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async fullContentHash(value: string): Promise<Result<string | null, AppError>> {
    try {
      const hash = createHash('sha256');
      await pipeline(createReadStream(value), hash);
      return ok(hash.digest('hex'));
    } catch (cause) {
      if (isMissing(cause)) return ok(null);
      return failure('read_error', cause, `Failed to hash file: ${value}`);
    }
  }

  async isWritable(value: string): Promise<Result<boolean, AppError>> {
    try {
      await access(value, constants.W_OK);
      return ok(true);
    } catch (cause) {
      if (isMissing(cause)) return ok(false);
      const parsed = errnoCodeSchema.safeParse(cause);
      if (parsed.success && READ_ONLY_ERRNO_CODES.has(parsed.data.code)) return ok(false);
      return failure('read_error', cause, `Failed to check writability: ${value}`);
    }
  }

  async isVolumeMounted(value: string): Promise<Result<boolean, AppError>> {
    const mountPoint = volumeMountPointOf(this.volumesRoot, value);
    if (mountPoint === null) return ok(true);
    try {
      const [volume, volumesRoot] = await Promise.all([stat(mountPoint), stat(this.volumesRoot)]);
      return ok(volume.isDirectory() && volume.dev !== volumesRoot.dev);
    } catch (cause) {
      if (isMissingPath(cause)) return ok(false);
      return failure('read_error', cause, `Failed to check volume mount: ${mountPoint}`);
    }
  }

  tempDirectory(): string {
    return canonicalPath(this.tempRoot);
  }

  homeDirectory(): string {
    return canonicalPath(this.homeRoot);
  }
}

const isMissing = (cause: unknown): boolean =>
  cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';

const isMissingPath = (cause: unknown): boolean => {
  const parsed = errnoCodeSchema.safeParse(cause);
  return parsed.success && MISSING_ERRNO_CODES.has(parsed.data.code);
};

const volumeMountPointOf = (volumesRoot: string, value: string): string | null => {
  const prefix = `${volumesRoot}/`;
  if (!value.startsWith(prefix)) return null;
  const volumeName = value.slice(prefix.length).split('/')[0];
  return volumeName === undefined || volumeName === '' ? null : path.join(volumesRoot, volumeName);
};

const readExactly = async (
  handle: Awaited<ReturnType<typeof open>>,
  position: number,
  length: number,
  filePath: string,
): Promise<Buffer> => {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) throw new Error(`Short read at byte ${String(position + filled)} of ${filePath}`);
    filled += bytesRead;
  }
  return buffer;
};

const directoryEntryKind = (entry: { isDirectory(): boolean; isSymbolicLink(): boolean }): DirectoryEntry['kind'] => {
  if (entry.isSymbolicLink()) return 'symlink';
  if (entry.isDirectory()) return 'directory';
  return 'file';
};

const nearestExistingAncestor = async (target: string): Promise<string> => {
  let current = target;
  while (current !== path.dirname(current)) {
    try {
      await access(current);
      return current;
    } catch {
      current = path.dirname(current);
    }
  }
  return current;
};

// node 22 recursive mkdir reports EROFS as ENOENT on read-only exFAT/fskit mounts
const unmaskedCause = async (target: string, cause: unknown): Promise<unknown> => {
  const parsed = errnoCodeSchema.safeParse(cause);
  if (!parsed.success || parsed.data.code !== 'ENOENT') return cause;
  try {
    await access(await nearestExistingAncestor(target), constants.W_OK);
    return cause;
  } catch (denial) {
    const parsedDenial = errnoCodeSchema.safeParse(denial);
    return parsedDenial.success && READ_ONLY_ERRNO_CODES.has(parsedDenial.data.code) ? denial : cause;
  }
};

const failure = <T>(code: 'read_error' | 'internal', cause: unknown, fallbackMessage: string): Result<T, AppError> => ({
  ok: false,
  error: appError(code, cause instanceof Error ? cause.message : fallbackMessage, cause),
});
