import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  checkpointSqlite,
  copySqliteDatabase,
  openFolderDatabase,
  openHomeDatabase,
  openMemoryDatabase,
  openReadOnlyDatabase,
  removeSqliteSidecars,
  snapshotSqlite,
  sqliteErrorCode,
  sqliteSidecarPaths,
  verifySqliteIntegrity,
  withSqliteTransaction,
  type SqliteClient,
} from './sqlite-client.js';

let directory: string;
let connections: SqliteClient[];
const connect = (client: SqliteClient): SqliteClient => {
  connections.push(client);
  return client;
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sqlite-client-'));
  connections = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const client of connections.reverse()) client.close();
  rmSync(directory, { recursive: true, force: true });
});

it('filters just the first SQLite experimental warning at module load and restores the previous emitter', () => {
  const load = process.getBuiltinModule.bind(process);
  const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
  const text = 'SQLite is an experimental feature and might change at any time';
  const loadSpy = vi.spyOn(process, 'getBuiltinModule');
  loadSpy.mockReturnValueOnce(undefined);
  expect(() => openMemoryDatabase()).toThrow('This runtime does not provide the built-in node:sqlite module');
  expect(process.emitWarning).toBe(emit);
  loadSpy.mockImplementation((id) => {
    process.emitWarning(text, 'Warning');
    const builtin = load(id);
    process.emitWarning(text, 'ExperimentalWarning');
    return builtin;
  });
  connect(openMemoryDatabase());
  expect(process.emitWarning).toBe(emit);
  expect(emit.mock.calls).toEqual([[text, 'Warning'], [text, 'ExperimentalWarning']]);
  connect(openMemoryDatabase());
  expect(loadSpy.mock.calls).toEqual([['node:sqlite'], ['node:sqlite']]);
  process.emitWarning(text, 'ExperimentalWarning', 'AVC_TEST');
  expect(emit).toHaveBeenLastCalledWith(text, 'ExperimentalWarning', 'AVC_TEST');
});

it('executes a script and preserves order, column names, duplicate names, and empty results', () => {
  const db = connect(openMemoryDatabase());
  expect(db.exec(`
    CREATE TABLE entries (id, value);
    CREATE TRIGGER add_second AFTER INSERT ON entries WHEN new.id = 1 BEGIN
      INSERT INTO entries VALUES (2, 'second;value');
      UPDATE entries SET value = 'first;value' WHERE id = 1;
    END;
    INSERT INTO entries VALUES (1, 'initial');
    SELECT id AS item, value AS item FROM entries ORDER BY id;
    SELECT id FROM entries WHERE 0;
    SELECT count(*) AS total FROM entries;
    -- trailing statement separator and comment
    ;
  `)).toEqual([
    { columns: ['item', 'item'], values: [[1, 'first;value'], [2, 'second;value']] },
    { columns: ['total'], values: [[2]] },
  ]);
  expect(db.exec('UPDATE entries SET value = NULL')).toEqual([]);
  expect(db.getRowsModified()).toBe(2);
  expect(db.exec('')).toEqual([]);
});

it('binds positional and prefixed named values, converts booleans and returns Buffer BLOBs', () => {
  const db = connect(openMemoryDatabase());
  const bytes = Buffer.from([0, 128, 255]);
  expect(db.run('CREATE TABLE entries (id, value, bytes)')).toBe(db);
  db.run('INSERT INTO entries VALUES ($id, $value, $bytes)', { $id: 1, $value: true, $bytes: bytes });
  db.run('INSERT INTO entries VALUES (?, ?, ?)', [2, false, new Uint8Array(bytes)]);
  expect(db.getRowsModified()).toBe(1);
  expect(db.exec('SELECT value, bytes FROM entries WHERE id = ?', [1]))
    .toEqual([{ columns: ['value', 'bytes'], values: [[1, bytes]] }]);
  const result = db.exec('SELECT value, bytes FROM entries WHERE id = $id', { $id: 2 });
  expect(result).toEqual([{ columns: ['value', 'bytes'], values: [[0, bytes]] }]);
  expect(Buffer.isBuffer(result[0]?.values[0]?.[1])).toBe(true);
  expect(db.exec('SELECT $a; SELECT $b;', { $a: 'one', $b: 'two' })).toEqual([
    { columns: ['$a'], values: [['one']] }, { columns: ['$b'], values: [['two']] },
  ]);
  expect(() => db.run('INSERT INTO entries VALUES (?, ?, ?)', [3, undefined, bytes])).toThrow();
  expect(() => db.exec('SELECT $name', { $name: undefined })).toThrow();
  expect(db.exec('SELECT count(*) FROM entries')[0]?.values).toEqual([[2]]);
});

it('reads all bound rows without leaving an active cursor', () => {
  const db = connect(openMemoryDatabase());
  const statement = db.prepare("SELECT $value, X'0080FF' UNION ALL SELECT 2, NULL", { $value: 1 });
  expect(statement.step()).toBe(true);
  expect(statement.all()).toEqual([[1, Buffer.from([0, 128, 255])], [2, null]]);
  expect(statement.get()).toEqual([]);
  expect(statement.step()).toBe(true);
  expect(statement.get()).toEqual([1, Buffer.from([0, 128, 255])]);
  statement.free();
  expect(() => statement.all()).toThrow('SQLite statement has been freed');
});

it('steps rows, rebinds, reads objects and discards a prepared statement', () => {
  const db = connect(openMemoryDatabase());
  const stmt = db.prepare('SELECT $value AS item UNION ALL SELECT 2', { $value: 1 });
  expect(stmt.get()).toEqual([]);
  expect(stmt.getAsObject()).toEqual({ item: undefined });
  expect(stmt.getColumnNames()).toEqual(['item']);
  expect(stmt.step()).toBe(true);
  expect(stmt.get()).toEqual([1]);
  expect(stmt.bind({ $value: 3 })).toBe(true);
  expect(stmt.step()).toBe(true);
  expect(stmt.getAsObject()).toEqual({ item: 3 });
  expect(stmt.step()).toBe(true);
  expect(stmt.get()).toEqual([2]);
  expect(stmt.step()).toBe(false);
  expect(stmt.get()).toEqual([]);
  expect(stmt.step()).toBe(true);
  expect(stmt.get()).toEqual([3]);
  expect(stmt.get({ $value: 4 })).toEqual([4]);
  expect(stmt.getAsObject({ $value: 5 })).toEqual({ item: 5 });
  const positional = db.prepare('SELECT ?');
  expect(positional.get([6])).toEqual([6]);
  positional.free();
  expect(stmt.free()).toBe(true);
  expect(stmt.free()).toBe(true);
  expect(() => stmt.step()).toThrow('freed');
  db.close();
  expect(() => db.exec('SELECT 1')).toThrow();
});

it('runs prepared writes repeatedly without retaining the cursor', () => {
  const db = connect(openMemoryDatabase());
  db.run('CREATE TABLE entries (id PRIMARY KEY)');
  const statement = db.prepare('INSERT INTO entries VALUES (?)');
  expect(statement.run([1])).toBeUndefined();
  expect(db.getRowsModified()).toBe(1);
  statement.bind([2]);
  statement.run();
  expect(() => statement.run([2])).toThrow();
  statement.run([3]);
  expect(statement.free()).toBe(true);
  expect(db.exec('SELECT id FROM entries ORDER BY id')[0]?.values).toEqual([[1], [2], [3]]);
});

describe('connections and durability', () => {
  it('uses the requested home and folder settings and preserves connection parity', () => {
    const home = connect(openHomeDatabase(join(directory, 'home.db')));
    const folderPath = join(directory, 'folder.db');
    const folder = connect(openFolderDatabase(folderPath));
    expect(home.journalMode).toBe('wal');
    expect(folder.journalMode).toBe('delete');
    expect(connect(openHomeDatabase(':memory:')).journalMode).toBe('memory');
    expect(home.exec('PRAGMA synchronous; PRAGMA temp_store; PRAGMA cache_size')
      .map((result) => result.values)).toEqual([[[1]], [[2]], [[-32768]]]);
    expect(folder.exec('PRAGMA synchronous')[0]?.values).toEqual([[2]]);
    const readonly = connect(openReadOnlyDatabase(folderPath));
    const memory = connect(openMemoryDatabase());
    for (const db of [home, folder, readonly]) {
      expect(db.exec('PRAGMA busy_timeout')[0]?.values).toEqual([[2000]]);
    }
    expect(memory.exec('PRAGMA busy_timeout')[0]?.values).toEqual([[0]]);
    for (const db of [home, folder, readonly, memory]) {
      expect(db.exec('PRAGMA foreign_keys; SELECT "literal" AS value').map((result) => result.values))
        .toEqual([[[0]], [['literal']]]);
    }
    folder.exec('CREATE TABLE parent (id PRIMARY KEY); CREATE TABLE child (pid REFERENCES parent(id)); INSERT INTO child VALUES (3)');
    expect(readonly.exec('SELECT pid FROM child')[0]?.values).toEqual([[3]]);
    try {
      readonly.run('INSERT INTO child VALUES (9)');
      expect.unreachable('A read-only connection accepted a write');
    } catch (error) {
      expect(sqliteErrorCode(error)).toBe(8);
    }
    expect(sqliteErrorCode(new Error('not SQLite'))).toBeUndefined();
    expect(sqliteErrorCode(null)).toBeUndefined();
  });

  it('rolls back only the failed savepoint, then can commit or roll back the entire transaction', () => {
    const db = connect(openMemoryDatabase());
    db.run('CREATE TABLE entries (id)');
    const entries = () => db.exec('SELECT id FROM entries ORDER BY id')[0]?.values;
    const insert = (id: number) => db.run('INSERT INTO entries VALUES (?)', [id]);
    expect(db.isTransaction).toBe(false);
    expect(withSqliteTransaction(db, () => {
      expect(db.isTransaction).toBe(true);
      insert(1);
      const failure = new Error('inner');
      expect(() => withSqliteTransaction(db, () => {
        insert(2);
        throw failure;
      })).toThrow(failure);
      expect(db.isTransaction).toBe(true);
      withSqliteTransaction(db, () => insert(3));
      return 'committed';
    })).toBe('committed');
    expect(db.isTransaction).toBe(false);
    expect(entries()).toEqual([[1], [3]]);
    expect(() => withSqliteTransaction(db, () => {
      insert(4);
      withSqliteTransaction(db, () => insert(5));
      throw new Error('outer');
    })).toThrow('outer');
    expect(db.isTransaction).toBe(false);
    expect(entries()).toEqual([[1], [3]]);
  });

  it('starts write transactions immediately and checkpoints only when readers and transactions allow', () => {
    const path = join(directory, 'home.db');
    const db = connect(openHomeDatabase(path));
    const writer = connect(openHomeDatabase(path));
    db.run('PRAGMA busy_timeout = 0; CREATE TABLE entries (id); INSERT INTO entries VALUES (1)');
    writer.run('PRAGMA busy_timeout = 0');
    expect(checkpointSqlite(db)).toBe('complete');
    withSqliteTransaction(db, () => {
      expect(checkpointSqlite(db)).toBe('busy');
      expect(() => writer.run('INSERT INTO entries VALUES (2)')).toThrow('locked');
    });
    const active = db.prepare('SELECT id FROM entries');
    expect(active.step()).toBe(true);
    expect(checkpointSqlite(db)).toBe('busy');
    active.free();
    const reader = connect(openReadOnlyDatabase(path));
    const statement = reader.prepare('SELECT id FROM entries');
    expect(statement.step()).toBe(true);
    db.run('INSERT INTO entries VALUES (3)');
    expect(checkpointSqlite(db)).toBe('busy');
    statement.free();
    expect(checkpointSqlite(db)).toBe('complete');
    expect(db.exec('SELECT id FROM entries ORDER BY id')[0]?.values).toEqual([[1], [3]]);
  });

  it('snapshots into a verified self-contained file, replacing the target and its sidecars', () => {
    const db = connect(openHomeDatabase(join(directory, 'home.db')));
    db.run('CREATE TABLE entries (id); INSERT INTO entries VALUES (1)');
    const target = join(directory, "existing's copy.db");
    writeFileSync(target, 'previous contents');
    for (const sidecar of sqliteSidecarPaths(target)) writeFileSync(sidecar, 'stale');
    snapshotSqlite(db, target);
    verifySqliteIntegrity(target);
    const readonly = connect(openReadOnlyDatabase(target));
    expect(readonly.journalMode).toBe('delete');
    expect(readonly.exec('SELECT id FROM entries')[0]?.values).toEqual([[1]]);
    readonly.close();
    for (const sidecar of sqliteSidecarPaths(target)) expect(existsSync(sidecar)).toBe(false);
    const before = readFileSync(target);
    checkpointSqlite(db);
    snapshotSqlite(db, target);
    expect(readFileSync(target)).toEqual(before);
  });

  it('keeps the previous snapshot and removes the temporary file when integrity verification fails', () => {
    const db = connect(openMemoryDatabase());
    db.run('CREATE TABLE entries (id INTEGER); CREATE INDEX entries_id ON entries (id); INSERT INTO entries VALUES (1)');
    const target = join(directory, 'existing.db');
    snapshotSqlite(db, target);
    const previous = readFileSync(target);
    const run = db.run.bind(db);
    vi.spyOn(db, 'run').mockImplementation((sql, params) => {
      const result = run(sql, params);
      const temporary = Array.isArray(params) ? params[0] : undefined;
      if (sql === 'VACUUM INTO ?' && typeof temporary === 'string') {
        const candidate = openFolderDatabase(temporary);
        try {
          candidate.run(`
            PRAGMA writable_schema = ON;
            UPDATE sqlite_schema SET sql = 'CREATE INDEX entries_id ON entries (id + 1)' WHERE name = 'entries_id';
          `);
        } finally {
          candidate.close();
        }
      }
      return result;
    });
    expect(() => snapshotSqlite(db, target)).toThrow('SQLite integrity check failed');
    expect(readFileSync(target)).toEqual(previous);
    expect(readdirSync(directory)).toEqual(['existing.db']);
  });

  it('copies sidecars with a live WAL database and removes orphaned sidecars', () => {
    const source = join(directory, 'home.db');
    const target = join(directory, 'copy.db');
    const db = connect(openHomeDatabase(source));
    db.run('CREATE TABLE entries (id); INSERT INTO entries VALUES (1)');
    expect(sqliteSidecarPaths(target)).toEqual([`${target}-wal`, `${target}-shm`, `${target}-journal`]);
    writeFileSync(`${target}-journal`, 'stale');
    copySqliteDatabase(source, target);
    expect(readFileSync(`${target}-wal`)).toEqual(readFileSync(`${source}-wal`));
    expect(readFileSync(`${target}-shm`)).toEqual(readFileSync(`${source}-shm`));
    expect(existsSync(`${target}-journal`)).toBe(false);
    const copy = connect(openReadOnlyDatabase(target));
    expect(copy.exec('SELECT id FROM entries')[0]?.values).toEqual([[1]]);
    copy.close();
    writeFileSync(`${source}-journal`, 'journal fixture');
    copySqliteDatabase(source, target);
    expect(readFileSync(`${target}-journal`, 'utf8')).toBe('journal fixture');
    removeSqliteSidecars(target);
    removeSqliteSidecars(target);
    expect(sqliteSidecarPaths(target).some(existsSync)).toBe(false);
    expect(existsSync(target)).toBe(true);
  });
});
