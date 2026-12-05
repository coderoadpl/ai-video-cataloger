import { vi } from 'vitest';

import { SqliteClient, openReadOnlyDatabase } from '../sqlite-client.js';

export interface CapturedStatement {
  sql: string;
  params: Parameters<SqliteClient['exec']>[1];
}

export const observeSqliteQueries = (statements: CapturedStatement[]): void => {
  const exec = SqliteClient.prototype.exec;
  const prepare = SqliteClient.prototype.prepare;
  vi.spyOn(SqliteClient.prototype, 'exec').mockImplementation(function (this: SqliteClient, ...args) {
    statements.push({ sql: args[0], params: args[1] });
    return exec.apply(this, args);
  });
  vi.spyOn(SqliteClient.prototype, 'prepare').mockImplementation(function (this: SqliteClient, ...args) {
    statements.push({ sql: args[0], params: args[1] });
    return prepare.apply(this, args);
  });
};

export const failCheckpoints = () => {
  const exec = SqliteClient.prototype.exec;
  return vi.spyOn(SqliteClient.prototype, 'exec').mockImplementation(function (this: SqliteClient, ...args) {
    if (args[0] === 'PRAGMA wal_checkpoint(TRUNCATE)') throw new Error('Injected checkpoint failure');
    return exec.apply(this, args);
  });
};

export const sqlitePlanLines = (databasePath: string, statement: CapturedStatement): Promise<string[]> => {
  const client = openReadOnlyDatabase(databasePath);
  try {
    const result = client.exec(`EXPLAIN QUERY PLAN ${statement.sql}`, statement.params);
    return Promise.resolve((result[0]?.values ?? []).map((row) => String(row[3])));
  } finally {
    client.close();
  }
};
