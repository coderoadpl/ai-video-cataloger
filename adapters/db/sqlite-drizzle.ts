import {
  createTableRelationsHelpers,
  DefaultLogger,
  entityKind,
  extractTablesRelationalConfig,
  fillPlaceholders,
  NoopLogger,
  type DrizzleConfig,
  type ExtractTablesWithRelations,
  type Logger,
  type Query,
  type RelationalSchemaConfig,
  type TablesRelationalConfig,
} from 'drizzle-orm';
import {
  BaseSQLiteDatabase,
  SQLitePreparedQuery,
  SQLiteSession,
  SQLiteSyncDialect,
  SQLiteTransaction,
  type SelectedFieldsOrdered,
  type SQLiteExecuteMethod,
  type SQLiteTransactionConfig,
} from 'drizzle-orm/sqlite-core';
import * as drizzleUtils from 'drizzle-orm/utils';

import { withSqliteTransaction, type SqliteClient } from './sqlite-client.js';

const loadRowMapper = () => {
  // Drizzle's runtime export is omitted from its declarations by stripInternal.
  if (!('mapResultRow' in drizzleUtils) || typeof drizzleUtils.mapResultRow !== 'function') {
    throw new Error('Drizzle no longer provides its SQLite row mapper');
  }
  const mapper = drizzleUtils.mapResultRow;
  return (fields: SelectedFieldsOrdered, row: unknown[], joins: Record<string, boolean> | undefined): unknown =>
    Reflect.apply(mapper, undefined, [fields, row, joins]);
};

const mapRow = loadRowMapper();

type ResultMapper = (rows: unknown[][], mapColumnValue?: (value: unknown) => unknown) => unknown;

type PreparedConfig = { type: 'sync'; run: undefined; all: unknown; get: unknown; values: unknown[][]; execute: unknown };

class SqlitePreparedQuery extends SQLitePreparedQuery<PreparedConfig> {
  static override readonly [entityKind] = 'SqlitePreparedQuery';

  joinsNotNullableMap?: Record<string, boolean>;

  constructor(
    private readonly client: SqliteClient,
    query: Query,
    private readonly logger: Logger,
    private readonly fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    private readonly arrayMode: boolean,
    private readonly customMapper?: ResultMapper,
  ) {
    super('sync', executeMethod, query);
  }

  private withStatement<T>(
    placeholders: Record<string, unknown> | undefined,
    operation: (statement: ReturnType<SqliteClient['prepare']>) => T,
  ): T {
    const params: unknown[] = fillPlaceholders(this.query.params, placeholders ?? {});
    this.logger.logQuery(this.query.sql, params);
    const statement = this.client.prepare(this.query.sql, params);
    try {
      return operation(statement);
    } finally {
      statement.free();
    }
  }

  override run(placeholders?: Record<string, unknown>): undefined {
    this.withStatement(placeholders, (statement) => statement.run());
  }

  override all(placeholders?: Record<string, unknown>): unknown {
    const fields = this.fields;
    if (this.customMapper) return this.customMapper(this.values(placeholders), (value) => value);
    if (fields) return this.values(placeholders).map((row) => mapRow(fields, row, this.joinsNotNullableMap));
    return this.withStatement(placeholders, (statement) => {
      const rows = [];
      while (statement.step()) rows.push(statement.getAsObject());
      return rows;
    });
  }

  override get(placeholders?: Record<string, unknown>): unknown {
    return this.withStatement(placeholders, (statement) => {
      const found = statement.step();
      if (this.customMapper) return found ? this.customMapper([statement.get()], (value) => value) : undefined;
      if (this.fields) return found ? mapRow(this.fields, statement.get(), this.joinsNotNullableMap) : undefined;
      return statement.getAsObject();
    });
  }

  override values(placeholders?: Record<string, unknown>): unknown[][] {
    return this.withStatement(placeholders, (statement) => {
      const rows = [];
      while (statement.step()) rows.push(statement.get());
      return rows;
    });
  }

  isResponseInArrayMode(): boolean {
    return this.arrayMode;
  }
}

class SqliteSession<TFullSchema extends Record<string, unknown>, TSchema extends TablesRelationalConfig>
  extends SQLiteSession<'sync', void, TFullSchema, TSchema> {
  static override readonly [entityKind] = 'SqliteSession';

  constructor(
    private readonly client: SqliteClient,
    private readonly syncDialect: SQLiteSyncDialect,
    private readonly schema: RelationalSchemaConfig<TSchema> | undefined,
    private readonly logger: Logger,
  ) {
    super(syncDialect);
  }

  override prepareQuery(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customMapper?: ResultMapper,
  ): SqlitePreparedQuery {
    return new SqlitePreparedQuery(this.client, query, this.logger, fields, executeMethod, isResponseInArrayMode, customMapper);
  }

  override transaction<T>(
    operation: (tx: SQLiteTransaction<'sync', void, TFullSchema, TSchema>) => T,
    config?: SQLiteTransactionConfig,
  ): T {
    const tx = new SqliteTransaction(this.syncDialect, this, this.schema);
    return withSqliteTransaction(this.client, () => operation(tx), config?.behavior ?? 'deferred');
  }
}

class SqliteTransaction<TFullSchema extends Record<string, unknown>, TSchema extends TablesRelationalConfig>
  extends SQLiteTransaction<'sync', void, TFullSchema, TSchema> {
  static override readonly [entityKind] = 'SqliteTransaction';

  constructor(
    dialect: SQLiteSyncDialect,
    private readonly owner: SqliteSession<TFullSchema, TSchema>,
    schema: RelationalSchemaConfig<TSchema> | undefined,
  ) {
    super('sync', dialect, owner, schema);
  }

  override transaction<T>(operation: (tx: SQLiteTransaction<'sync', void, TFullSchema, TSchema>) => T): T {
    return this.owner.transaction(operation);
  }
}

export type SqliteDatabase<TSchema extends Record<string, unknown> = Record<string, never>> =
  BaseSQLiteDatabase<'sync', void, TSchema>;

export function drizzleSqlite<TSchema extends Record<string, unknown> = Record<string, never>>(
  client: SqliteClient,
  config: DrizzleConfig<TSchema> = {},
): SqliteDatabase<TSchema> {
  const dialect = new SQLiteSyncDialect(config.casing === undefined ? undefined : { casing: config.casing });
  const logger = config.logger === true ? new DefaultLogger() : config.logger || new NoopLogger();
  let schema;
  if (config.schema) {
    const tables = extractTablesRelationalConfig<ExtractTablesWithRelations<TSchema>>(config.schema, createTableRelationsHelpers);
    schema = { fullSchema: config.schema, schema: tables.tables, tableNamesMap: tables.tableNamesMap };
  }
  const session = new SqliteSession<TSchema, ExtractTablesWithRelations<TSchema>>(client, dialect, schema, logger);
  return new BaseSQLiteDatabase('sync', dialect, session, schema);
}
