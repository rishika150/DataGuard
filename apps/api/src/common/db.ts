import { Pool, types, type PoolClient, type QueryResultRow } from 'pg';
import { errorTag, log } from './logger';

export interface Queryable {
  query<T extends QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
}

const TIMESTAMPTZ = 1184;
const typeOverrides = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === TIMESTAMPTZ) return (v: string) => new Date(v).toISOString();
    return types.getTypeParser(oid, format) as (v: string) => unknown;
  },
} as typeof types;

/** Control-plane database access. Monitored sources never go through this class. */
export class Db implements Queryable {
  private readonly pool: Pool;

  constructor(url: string, max = 10) {
    this.pool = new Pool({
      connectionString: url,
      max,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 30_000,
      types: typeOverrides,
    });
    this.pool.on('error', (e) => log.warn('control database connection lost', { error: errorTag(e) }));
  }

  async query<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await this.pool.query<T>(text, values)).rows;
  }

  async tx<R>(work: (q: Queryable) => Promise<R>): Promise<R> {
    const client: PoolClient = await this.pool.connect();
    let broken: Error | undefined;
    // A checked-out client has no pool listener; without one, a dropped connection would end the process.
    const onError = (e: Error) => {
      broken = e;
    };
    client.on('error', onError);
    try {
      await client.query('BEGIN');
      const result = await work({
        query: async <T extends QueryResultRow>(text: string, values: unknown[] = []) => (await client.query<T>(text, values)).rows,
      });
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch((err: Error) => {
        broken = err;
      });
      throw e;
    } finally {
      client.off('error', onError);
      client.release(broken);
    }
  }

  onModuleDestroy(): Promise<void> {
    return this.pool.end();
  }
}

/** Runs a filtered list query with a stable order supplied by the caller (never by the request). */
export async function paginate<T extends QueryResultRow>(
  db: Queryable,
  q: { select: string; from: string; where: [string, unknown][]; orderBy: string; page: number; pageSize: number },
): Promise<{ items: T[]; total: number; page: number; pageSize: number }> {
  const active = q.where.filter(([, v]) => v !== undefined);
  const clause = active.length ? `WHERE ${active.map(([col], i) => `${col} = $${i + 1}`).join(' AND ')}` : '';
  const values = active.map(([, v]) => v);
  const [count, items] = await Promise.all([
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q.from} ${clause}`, values),
    db.query<T>(
      `SELECT ${q.select} FROM ${q.from} ${clause} ORDER BY ${q.orderBy} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, q.pageSize, (q.page - 1) * q.pageSize],
    ),
  ]);
  return { items, total: count[0]?.n ?? 0, page: q.page, pageSize: q.pageSize };
}
