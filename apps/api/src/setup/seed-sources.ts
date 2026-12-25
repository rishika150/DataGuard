import { createHash } from 'node:crypto';
import { Int32, MongoClient } from 'mongodb';
import { Client } from 'pg';
import { AFFECTED_BATCH, HEALTHY_BATCH } from '../sources/catalog';
import { downstreamRows, type OrderRow, referenceRows } from './fixtures';

export const READER = 'dataguard_reader';
const DEMO_BATCHES = [HEALTHY_BATCH, AFFECTED_BATCH];

const digest = (rows: OrderRow[]) => {
  const h = createHash('sha256');
  for (const r of [...rows].sort((a, b) => (a.row_id < b.row_id ? -1 : 1))) {
    h.update(
      [r.row_id, r.order_id, r.batch_id, r.business_date, r.updated_at.toISOString(), r.amount_minor, r.status].join('|') + '\n',
    );
  }
  return h.digest('hex');
};

/** Columns are nullable on purpose: this models an external system whose defects DataGuard must detect. */
export async function preparePostgres(adminUrl: string, readerPassword: string) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(727002)');
    await c.query(`
      CREATE SCHEMA IF NOT EXISTS ops;
      CREATE TABLE IF NOT EXISTS ops.orders (
        row_id text PRIMARY KEY, order_id text, batch_id text NOT NULL, business_date date,
        updated_at timestamptz, amount_minor bigint, status text);
      CREATE INDEX IF NOT EXISTS orders_batch ON ops.orders (batch_id, row_id);`);
    const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [READER]);
    if (exists.rowCount === 0) await c.query(`CREATE ROLE ${READER}`);
    const { rows } = await c.query<{ sql: string }>(
      `SELECT format('ALTER ROLE ${READER} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', $1::text) AS sql`,
      [readerPassword],
    );
    await c.query(rows[0]?.sql ?? '');
    await c.query(`
      ALTER ROLE ${READER} SET default_transaction_read_only = on;
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA ops TO ${READER};
      GRANT SELECT ON ops.orders TO ${READER};`);
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
}

export async function prepareMongo(adminUrl: string, database: string, readerPassword: string) {
  const client = await MongoClient.connect(adminUrl, { serverSelectionTimeoutMS: 5000 });
  try {
    const db = client.db(database);
    await db.collection('orders').createIndex({ batch_id: 1, _id: 1 });
    const user = { pwd: readerPassword, roles: [{ role: 'read', db: database }] };
    const { users } = await db.command({ usersInfo: READER });
    await db.command((users as unknown[]).length ? { updateUser: READER, ...user } : { createUser: READER, ...user });
  } finally {
    await client.close();
  }
}

export async function insertPostgres(c: Client, rows: OrderRow[]) {
  const col = (k: keyof OrderRow) => rows.map((r) => r[k]);
  await c.query(
    `INSERT INTO ops.orders (row_id, order_id, batch_id, business_date, updated_at, amount_minor, status)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::date[], $5::timestamptz[], $6::bigint[], $7::text[])`,
    [
      col('row_id'),
      col('order_id'),
      col('batch_id'),
      col('business_date'),
      rows.map((r) => r.updated_at.toISOString()),
      col('amount_minor'),
      col('status'),
    ],
  );
}
export const toDocument = ({ row_id, ...r }: OrderRow) => ({ _id: row_id as never, ...r, amount_minor: new Int32(r.amount_minor) });

/** Leaves matching demo batches alone and rewrites only those two batch ids when they differ. */
export async function seedGolden(pgAdminUrl: string, mongoAdminUrl: string, mongoDatabase: string) {
  const summary: string[] = [];
  const c = new Client({ connectionString: pgAdminUrl });
  await c.connect();
  try {
    for (const batch of DEMO_BATCHES) {
      const wanted = referenceRows(batch);
      const { rows } = await c.query<OrderRow & { amount_minor: string }>(
        `SELECT row_id, order_id, batch_id, business_date::text, updated_at, amount_minor, status FROM ops.orders WHERE batch_id = $1`,
        [batch],
      );
      const current = rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor) }));
      const same = current.every((r) => r.updated_at) && digest(current) === digest(wanted);
      if (!same) {
        await c.query('BEGIN');
        await c.query('DELETE FROM ops.orders WHERE batch_id = $1', [batch]);
        await insertPostgres(c, wanted);
        await c.query('COMMIT');
      }
      summary.push(`postgres ${batch}: ${wanted.length} rows (${same ? 'unchanged' : 'written'})`);
    }
    await c.query('ANALYZE ops.orders');
  } finally {
    await c.end();
  }
  const client = await MongoClient.connect(mongoAdminUrl, { serverSelectionTimeoutMS: 5000 });
  try {
    const orders = client.db(mongoDatabase).collection('orders');
    for (const batch of DEMO_BATCHES) {
      const wanted = downstreamRows(batch);
      const docs = await orders.find({ batch_id: batch }).toArray();
      const current = docs.map(({ _id, ...d }) => ({ ...d, row_id: String(_id) }) as unknown as OrderRow);
      const same = current.every((r) => r.updated_at instanceof Date) && digest(current) === digest(wanted);
      if (!same) {
        await orders.deleteMany({ batch_id: batch });
        await orders.insertMany(wanted.map(toDocument));
      }
      summary.push(`mongodb ${batch}: ${wanted.length} documents (${same ? 'unchanged' : 'written'})`);
    }
  } finally {
    await client.close();
  }
  return summary;
}
