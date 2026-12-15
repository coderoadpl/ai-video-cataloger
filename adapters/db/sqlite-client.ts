import { randomUUID } from 'node:crypto';
import { copyFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type * as sqlite from 'node:sqlite';
import { z } from 'zod';

const experimentalWarning = 'SQLite is an experimental feature and might change at any time';
const fileBusyTimeoutMs = 2000;
let sqliteModule: typeof sqlite | undefined;

const loadSqlite = (): typeof sqlite => {
  if (sqliteModule !== undefined) return sqliteModule;
  const previous = process.emitWarning;
  let dropped = false;
  process.emitWarning = function (this: typeof process, ...args: [string | Error, ...unknown[]]) {
    const [warning, type, code, ctor] = args;
    if (!dropped && warning === experimentalWarning && type === 'ExperimentalWarning' && code === undefined && ctor === undefined) {
      dropped = true;
      return;
    }
    Reflect.apply(previous, this, args);
  };
  try {
    const builtin = process.getBuiltinModule?.('node:sqlite');
    if (!builtin) throw new Error('This runtime does not provide the built-in node:sqlite module');
    sqliteModule = builtin;
    return builtin;
  } finally {
    process.emitWarning = previous;
  }
};

export type SqliteValue = null | number | string | Buffer;
type SqliteParams = readonly unknown[] | Readonly<Record<string, unknown>> | null;
type SqliteResult = { columns: string[]; values: SqliteValue[][] };
type BoundParams = { positional: sqlite.SQLInputValue[] } | { named: Record<string, sqlite.SQLInputValue> };
type NativeValue = null | number | string | Uint8Array;

const isNativeValue = (value: unknown): value is NativeValue =>
  value === null || typeof value === 'number' || typeof value === 'string' || value instanceof Uint8Array;

const bindValue = (value: unknown): sqlite.SQLInputValue => {
  if (value === null || typeof value === 'string' || typeof value === 'bigint' || value instanceof Uint8Array) {
    return value;
  }
  if (typeof value === 'boolean') return value ? 1n : 0n;
  if (typeof value === 'number') {
    // FTS4 rejects a REAL binding for docid even when the value is integral.
    return Number.isSafeInteger(value) ? BigInt(value) : value;
  }
  throw new Error('Expected a SQLite value; undefined and unsupported types cannot be bound');
};

const isPositional = (params: Exclude<SqliteParams, null>): params is readonly unknown[] => Array.isArray(params);

const bindParams = (params: SqliteParams | undefined): BoundParams => {
  if (params == null) return { positional: [] };
  if (isPositional(params)) {
    const positional = new Array<sqlite.SQLInputValue>(params.length);
    for (let index = 0; index < params.length; index += 1) {
      positional[index] = bindValue(params[index]);
    }
    return { positional };
  }
  const named: Record<string, sqlite.SQLInputValue> = {};
  for (const [key, value] of Object.entries(params)) {
    named[key] = bindValue(value);
  }
  return { named };
};

const readRow = (row: unknown): SqliteValue[] => {
  if (!Array.isArray(row)) throw new Error('Expected a SQLite row array');
  const out = new Array<SqliteValue>(row.length);
  for (let index = 0; index < row.length; index += 1) {
    const value: unknown = row[index];
    if (!isNativeValue(value)) throw new Error('Unexpected SQLite column value');
    out[index] = value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value;
  }
  return out;
};

class SqliteStatement {
  private statement: sqlite.StatementSync | null;
  private params: BoundParams = { positional: [] };
  private cursor: Iterator<unknown> | undefined;
  private row: SqliteValue[] = [];
  private readonly columns: string[];

  constructor(statement: sqlite.StatementSync) {
    this.statement = statement;
    this.columns = statement.columns().map((column) => column.name);
    statement.setReturnArrays(true);
    statement.setAllowBareNamedParameters(false);
    statement.setAllowUnknownNamedParameters(true);
  }

  private activeStatement(): sqlite.StatementSync {
    if (this.statement === null) throw new Error('SQLite statement has been freed');
    return this.statement;
  }

  getColumnNames(): string[] {
    return [...this.columns];
  }

  bind(params?: SqliteParams): boolean {
    this.activeStatement();
    this.reset();
    this.params = bindParams(params);
    return true;
  }

  step(): boolean {
    const statement = this.activeStatement();
    const params = this.params;
    this.cursor ??= 'positional' in params ? statement.iterate(...params.positional) : statement.iterate(params.named);
    const next = this.cursor.next();
    if (next.done === true) {
      this.cursor = undefined;
      this.row = [];
      return false;
    }
    this.row = readRow(next.value);
    return true;
  }

  all(): SqliteValue[][] {
    const statement = this.activeStatement();
    this.reset();
    const params = this.params;
    const rows = 'positional' in params ? statement.all(...params.positional) : statement.all(params.named);
    return rows.map(readRow);
  }

  get(params?: SqliteParams): SqliteValue[] {
    this.activeStatement();
    if (params != null) {
      this.bind(params);
      this.step();
    }
    return [...this.row];
  }

  getAsObject(params?: SqliteParams): Record<string, SqliteValue | undefined> {
    const row = this.get(params);
    return Object.fromEntries(this.columns.map((name, i) => [name, row[i]]));
  }

  run(params?: SqliteParams): void {
    try {
      if (params != null) this.bind(params);
      this.step();
    } finally {
      this.reset();
    }
  }

  private reset(): void {
    this.cursor?.return?.();
    this.cursor = undefined;
    this.row = [];
  }

  free(): boolean {
    this.reset();
    this.statement = null;
    return true;
  }
}

export class SqliteClient {
  private readonly database: sqlite.DatabaseSync;
  private closed = false;

  constructor(path: string, readOnly: boolean) {
    const { DatabaseSync } = loadSqlite();
    this.database = new DatabaseSync(path, {
      readOnly,
      timeout: path === ':memory:' ? 0 : fileBusyTimeoutMs,
      enableForeignKeyConstraints: false,
      enableDoubleQuotedStringLiterals: true,
    });
  }

  exec(sql: string, params?: SqliteParams): SqliteResult[] {
    const results: SqliteResult[] = [];
    let remaining = sql;
    while (remaining.length > 0) {
      const native = this.database.prepare(remaining);
      let source: string;
      try {
        source = native.sourceSQL;
      } catch (error) {
        // Node returns a finalized statement rather than null when SQLite consumes only trivia.
        if (error instanceof Error && 'code' in error && error.code === 'ERR_INVALID_STATE') break;
        throw error;
      }
      remaining = remaining.slice(source.length);
      const statement = new SqliteStatement(native);
      try {
        statement.bind(params);
        const values = statement.all();
        if (values.length > 0) results.push({ columns: statement.getColumnNames(), values });
      } finally {
        statement.free();
      }
    }
    return results;
  }

  run(sql: string, params?: SqliteParams): this {
    if (params == null) {
      this.database.exec(sql);
    } else {
      const statement = this.prepare(sql);
      try {
        statement.run(params);
      } finally {
        statement.free();
      }
    }
    return this;
  }

  prepare(sql: string, params?: SqliteParams): SqliteStatement {
    const statement = new SqliteStatement(this.database.prepare(sql));
    if (params != null) statement.bind(params);
    return statement;
  }

  getRowsModified(): number {
    return z.number().parse(this.database.prepare('SELECT changes() AS changed').get()?.changed);
  }

  get isTransaction(): boolean {
    return this.database.isTransaction;
  }

  get journalMode(): string {
    return z.string().parse(this.database.prepare('PRAGMA journal_mode').get()?.journal_mode);
  }

  get dataVersion(): number {
    return z.number().parse(this.database.prepare('PRAGMA data_version').get()?.data_version);
  }

  close(): void {
    if (this.closed) return;
    this.database.close();
    this.closed = true;
  }
}

const openConfigured = (path: string, configure: (client: SqliteClient) => void): SqliteClient => {
  const client = new SqliteClient(path, false);
  try {
    configure(client);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
};

export const sqliteErrorCode = (error: unknown): number | undefined =>
  error instanceof Error && 'errcode' in error && typeof error.errcode === 'number' ? error.errcode : undefined;

const sqliteBusy = 5;
const sqliteLocked = 6;
const sqliteReadonly = 8;

const sqlitePrimaryErrorCode = (error: unknown): number | undefined => {
  const code = sqliteErrorCode(error);
  return code === undefined ? undefined : code & 0xff;
};

const isBusyCode = (code: number | undefined): boolean => code === sqliteBusy || code === sqliteLocked;

const tryEnableMmap = (client: SqliteClient): void => {
  try {
    client.run('PRAGMA mmap_size = 268435456');
  } catch {
    // Ignore platforms or filesystems where SQLite mmap is unavailable.
  }
};

export const openHomeDatabase = (path: string, beforeJournalChange?: (client: SqliteClient) => void): SqliteClient => openConfigured(path, (client) => {
  beforeJournalChange?.(client);
  try {
    client.run('PRAGMA journal_mode = WAL');
  } catch (error) {
    const code = sqlitePrimaryErrorCode(error);
    if (!isBusyCode(code) && code !== sqliteReadonly) throw error;
  }
  client.run('PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32768');
  tryEnableMmap(client);
});

export const openFolderDatabase = (path: string): SqliteClient => openConfigured(path, (client) => {
  client.run('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL');
  if (client.journalMode !== 'delete') throw new Error('Could not put the folder database in DELETE journal mode');
});

export const openReadOnlyDatabase = (path: string): SqliteClient => {
  const client = new SqliteClient(path, true);
  try {
    client.run('PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32768');
    tryEnableMmap(client);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
};

export const openMemoryDatabase = (): SqliteClient => new SqliteClient(':memory:', false);

export const withSqliteTransaction = <T>(
  client: SqliteClient,
  operation: () => T,
  behavior: 'deferred' | 'immediate' | 'exclusive' = 'immediate',
): T => {
  const savepoint = client.isTransaction ? `avc_${randomUUID().replaceAll('-', '')}` : null;
  client.run(savepoint === null ? `BEGIN ${behavior}` : `SAVEPOINT ${savepoint}`);
  try {
    const result = operation();
    client.run(savepoint === null ? 'COMMIT' : `RELEASE ${savepoint}`);
    return result;
  } catch (error) {
    if (client.isTransaction) {
      client.run(savepoint === null ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    }
    throw error;
  }
};

export const checkpointSqlite = (client: SqliteClient): 'complete' | 'busy' => {
  if (client.isTransaction) return 'busy';
  try {
    const busy = client.exec('PRAGMA wal_checkpoint(TRUNCATE)')[0]?.values[0]?.[0];
    return z.union([z.literal(0), z.literal(1)]).parse(busy) === 0 ? 'complete' : 'busy';
  } catch (error) {
    if (isBusyCode(sqlitePrimaryErrorCode(error))) return 'busy';
    throw error;
  }
};

export const verifySqliteIntegrity = (path: string): void => {
  const client = openReadOnlyDatabase(path);
  try {
    const rows = client.exec('PRAGMA integrity_check')[0]?.values;
    if (rows?.length !== 1 || rows[0]?.[0] !== 'ok') throw new Error('SQLite integrity check failed');
  } finally {
    client.close();
  }
};

const sidecarSuffixes = ['-wal', '-shm', '-journal'] as const;

export const sqliteSidecarPaths = (path: string): string[] => sidecarSuffixes.map((suffix) => `${path}${suffix}`);

export const removeSqliteSidecars = (path: string): void => {
  for (const sidecar of sqliteSidecarPaths(path)) rmSync(sidecar, { force: true });
};

export const copySqliteDatabase = (source: string, target: string): void => {
  if (resolve(source) === resolve(target)) throw new Error('Cannot copy a SQLite database onto itself');
  copyFileSync(source, target);
  for (const suffix of sidecarSuffixes) {
    try {
      copyFileSync(`${source}${suffix}`, `${target}${suffix}`);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      rmSync(`${target}${suffix}`, { force: true });
    }
  }
};

export const snapshotSqlite = (client: SqliteClient, target: string): void => {
  const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}`);
  try {
    client.run('VACUUM INTO ?', [temporary]);
    verifySqliteIntegrity(temporary);
    removeSqliteSidecars(target);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
    removeSqliteSidecars(temporary);
  }
};
