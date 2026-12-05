import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  openHomeDatabase, openMemoryDatabase, openReadOnlyDatabase,
  removeSqliteSidecars, snapshotSqlite, type SqliteClient,
} from './sqlite-client.js';

export type HomeDatabaseConnection<Db> = { client: SqliteClient; db: Db } & (
  | { kind: 'writable' | 'read-only' }
  | { kind: 'detached'; fileState: string; directory?: string }
);

interface HomeDatabaseOptions<Db> {
  filePath: string;
  canPersist: boolean;
  connect: (client: SqliteClient) => Db;
  needsMigration: (client: SqliteClient) => boolean;
  migrate: (client: SqliteClient, directory?: string) => void;
}

export const ensureHomeDatabase = <Db>(
  state: HomeDatabaseConnection<Db> | null,
  options: HomeDatabaseOptions<Db>,
): HomeDatabaseConnection<Db> => {
  const { canPersist, filePath } = options;
  if (state?.kind === 'writable' || (!canPersist && state?.kind === 'read-only')) return state;
  const fileState = canPersist ? '' : homeDatabaseFileState(filePath);
  if (!canPersist && state?.kind === 'detached' && state.fileState === fileState) return state;
  const connection = canPersist ? openWritable(options) : openReader(options, fileState);
  try {
    closeHomeDatabase(state);
  } catch (cause) {
    closeHomeDatabase(connection);
    throw cause;
  }
  return connection;
};

export const closeHomeDatabase = (state: HomeDatabaseConnection<unknown> | null): void => {
  if (state === null) return;
  try {
    state.client.close();
  } finally {
    if (state.kind === 'detached' && state.directory !== undefined) rmSync(state.directory, { recursive: true, force: true });
  }
};

const openWritable = <Db>({ filePath, connect, migrate }: HomeDatabaseOptions<Db>): HomeDatabaseConnection<Db> => {
  const directory = path.dirname(filePath);
  mkdirSync(directory, { recursive: true });
  const existed = existsSync(filePath);
  try {
    const client = openHomeDatabase(filePath, (opening) => migrate(opening, directory));
    try {
      return { kind: 'writable', client, db: connect(client) };
    } catch (cause) {
      client.close();
      throw cause;
    }
  } catch (cause) {
    if (!existed) {
      removeSqliteSidecars(filePath);
      rmSync(filePath, { force: true });
    }
    throw cause;
  }
};

const openReader = <Db>(options: HomeDatabaseOptions<Db>, fileState: string): HomeDatabaseConnection<Db> => {
  if (!existsSync(options.filePath)) return openDetached(options, openMemoryDatabase(), fileState);
  const reader = openReadOnlyDatabase(options.filePath);
  try {
    if (!options.needsMigration(reader)) return { kind: 'read-only', client: reader, db: options.connect(reader) };
    const detached = copyDetached(options, reader, fileState);
    reader.close();
    return detached;
  } catch (cause) {
    reader.close();
    throw cause;
  }
};

const openDetached = <Db>(
  { connect, migrate }: HomeDatabaseOptions<Db>,
  client: SqliteClient,
  fileState: string,
  directory?: string,
): HomeDatabaseConnection<Db> => {
  try {
    migrate(client, directory);
    return { kind: 'detached', client, db: connect(client), fileState, ...(directory === undefined ? {} : { directory }) };
  } catch (cause) {
    client.close();
    throw cause;
  }
};

const copyDetached = <Db>(options: HomeDatabaseOptions<Db>, reader: SqliteClient, fileState: string): HomeDatabaseConnection<Db> => {
  const name = path.basename(options.filePath);
  const directory = mkdtempSync(path.join(tmpdir(), `avc-detached-${name}-`));
  const copy = path.join(directory, name);
  try {
    snapshotSqlite(reader, copy);
    return openDetached(options, openHomeDatabase(copy), fileState, directory);
  } catch (cause) {
    rmSync(directory, { recursive: true, force: true });
    throw cause;
  }
};

const homeDatabaseFileState = (databasePath: string): string => [databasePath, `${databasePath}-wal`].map((file) => {
  try {
    const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
    return [ino, size, mtimeNs, ctimeNs].map(String).join(':');
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return '';
    throw cause;
  }
}).join('|');
