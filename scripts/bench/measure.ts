import { openReadOnlyDatabase, SqliteClient } from '../../adapters/db/sqlite-client.js';

export interface TrialSummary {
  coldMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
}

export const nearestRank = (samples: readonly number[], fraction: number): number => {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
};

export const summarizeTrials = (coldMs: number, warm: readonly number[]): TrialSummary => ({
  coldMs,
  medianMs: nearestRank(warm, 0.5),
  p95Ms: nearestRank(warm, 0.95),
  maxMs: nearestRank(warm, 1),
});

export interface RecordedStatement {
  sql: string;
  calls: number;
  totalMs: number;
  plan: string[];
}

export interface SqlRecorder {
  statements: () => RecordedStatement[];
  stop: () => void;
}

export const recordSql = (): SqlRecorder => {
  const recorded = new Map<string, { calls: number; totalMs: number }>();
  const originalExec = Reflect.get(SqliteClient.prototype, 'exec');
  const originalPrepare = Reflect.get(SqliteClient.prototype, 'prepare');
  let depth = 0;
  const timed = <T>(sql: string, calls: number, operation: () => T): T => {
    depth += 1;
    const startedAt = performance.now();
    try {
      return operation();
    } finally {
      depth -= 1;
      if (depth === 0) {
        const entry = recorded.get(sql) ?? { calls: 0, totalMs: 0 };
        entry.calls += calls;
        entry.totalMs += performance.now() - startedAt;
        recorded.set(sql, entry);
      }
    }
  };
  SqliteClient.prototype.exec = function (this: SqliteClient, sql, params) {
    return timed(sql, 1, () => originalExec.call(this, sql, params));
  };
  SqliteClient.prototype.prepare = function (this: SqliteClient, sql, params) {
    const statement = timed(sql, 1, () => originalPrepare.call(this, sql, params));
    const { step, all, get, run } = statement;
    statement.step = () => timed(sql, 0, () => step.call(statement));
    statement.all = () => timed(sql, 0, () => all.call(statement));
    statement.get = (values) => timed(sql, 0, () => get.call(statement, values));
    statement.run = (values) => { timed(sql, 0, () => { run.call(statement, values); }); };
    return statement;
  };
  return {
    statements: () => [...recorded].map(([sql, entry]) => ({ sql, ...entry, plan: [] })),
    stop: () => {
      SqliteClient.prototype.exec = originalExec;
      SqliteClient.prototype.prepare = originalPrepare;
    },
  };
};

export const explainQueryPlan = (databasePaths: readonly string[], sql: string): string[] => {
  for (const databasePath of databasePaths) {
    const client = openReadOnlyDatabase(databasePath);
    try {
      return (client.exec(`EXPLAIN QUERY PLAN ${sql}`)[0]?.values ?? []).map((row) => String(row[3]));
    } catch {
      continue;
    } finally {
      client.close();
    }
  }
  return [];
};
