import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { config, createConfigSchemaSql, schema } from './schema.js';
import { openFolderDatabase, type SqliteClient } from './sqlite-client.js';
import { drizzleSqlite, type SqliteDatabase } from './sqlite-drizzle.js';

let directory: string;
let client: SqliteClient;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sqlite-drizzle-'));
  client = openFolderDatabase(join(directory, 'catalog.db'));
  client.run(createConfigSchemaSql);
});

afterEach(() => {
  client.close();
  rmSync(directory, { recursive: true, force: true });
});

it('runs inserts, mapped selects, updates and deletes with compatible SQLite result shapes', () => {
  const logQuery = vi.fn();
  const db: SqliteDatabase<typeof schema> = drizzleSqlite(client, { schema, logger: { logQuery } });
  expect(db.insert(config).values([{ key: 'first', value: '01' }, { key: 'second', value: '02' }]).run()).toBeUndefined();
  const query = db.select({ id: config.key, data: { number: sql`${config.value}`.mapWith(Number) } })
    .from(config).where(eq(config.key, sql.placeholder('key'))).prepare();
  expect(query.get({ key: 'first' })).toEqual({ id: 'first', data: { number: 1 } });
  expect(query.all({ key: 'second' })).toEqual([{ id: 'second', data: { number: 2 } }]);
  expect(query.get({ key: 'missing' })).toBeUndefined();
  expect(logQuery).toHaveBeenLastCalledWith(expect.stringContaining('where "config"."key" = ?'), ['missing']);
  expect(db.update(config).set({ value: '7' }).where(eq(config.key, 'second')).returning().get()).toEqual({ key: 'second', value: '7' });
  expect(db.delete(config).where(eq(config.key, 'first')).returning({ id: config.key }).all()).toEqual([{ id: 'first' }]);
  expect(db.select().from(config).all()).toEqual([{ key: 'second', value: '7' }]);
  expect(db.query.config.findMany().sync()).toEqual([{ key: 'second', value: '7' }]);
});

it('uses column names for raw results and keeps duplicate columns distinct in array mode and join mapping', () => {
  const db = drizzleSqlite(client);
  expect(db.run(sql`INSERT INTO config VALUES ('base', '1'), ('other', '2')`)).toBeUndefined();
  expect(db.all(sql`SELECT key, value FROM config ORDER BY key`)).toEqual([
    { key: 'base', value: '1' }, { key: 'other', value: '2' },
  ]);
  expect(db.get(sql`SELECT value FROM config WHERE key = ${'other'}`)).toEqual({ value: '2' });
  expect(db.get(sql`SELECT value FROM config WHERE key = ${'missing'}`)).toEqual({ value: undefined });
  expect(db.values(sql`SELECT 1 AS duplicate, 2 AS duplicate`)).toEqual([[1, 2]]);
  const other = alias(config, 'other_config');
  const join = (key: string) => db.select().from(config)
    .leftJoin(other, eq(other.key, key)).where(eq(config.key, 'base')).get();
  expect(join('other')).toEqual({ config: { key: 'base', value: '1' }, other_config: { key: 'other', value: '2' } });
  expect(join('missing')).toEqual({ config: { key: 'base', value: '1' }, other_config: null });
});

it('rolls back failed transactions and isolates nested rollback from other writes', () => {
  const db = drizzleSqlite(client);
  const failure = new Error('transaction failed');
  expect(() => db.transaction((tx) => {
    tx.insert(config).values({ key: 'lost', value: '0' }).run();
    throw failure;
  })).toThrow(failure);
  expect(db.select().from(config).all()).toEqual([]);
  expect(db.transaction((tx) => {
    tx.insert(config).values({ key: 'kept', value: '1' }).run();
    expect(() => tx.transaction((nested) => {
      nested.update(config).set({ value: '2' }).run();
      nested.rollback();
    })).toThrow('Rollback');
    return tx.select().from(config).get();
  }, { behavior: 'immediate' })).toEqual({ key: 'kept', value: '1' });
  expect(client.isTransaction).toBe(false);
  expect(db.select().from(config).all()).toEqual([{ key: 'kept', value: '1' }]);
});
