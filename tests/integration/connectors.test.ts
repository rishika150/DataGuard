import { Double, Long, MongoClient } from 'mongodb';
import { Client } from 'pg';
import { referenceRows } from '../../apps/api/src/setup/fixtures';
import { MAPPINGS } from '../../apps/api/src/sources/catalog';
import { MongoAdapter } from '../../apps/api/src/sources/mongo.adapter';
import { PostgresAdapter } from '../../apps/api/src/sources/postgres.adapter';
import { doc, Harness, MONGO_HOST, mongoReader, PG_HOST, pgReader } from '../support/harness';

const opts = { connectTimeoutMs: 1000, queryTimeoutMs: 5000 };
const reference = { mapping: MAPPINGS.reference };
const downstream = { mapping: MAPPINGS.downstream };
let h: Harness;
let pg: PostgresAdapter;
let mongo: MongoAdapter;

beforeAll(async () => {
  h = await Harness.create();
  pg = new PostgresAdapter(h.config.SOURCE_POSTGRES_URL!, opts);
  mongo = new MongoAdapter(h.config.SOURCE_MONGODB_URL!, opts);
  await h.batch('small', referenceRows('small', 5), referenceRows('small', 5).map(doc));
});
afterAll(async () => {
  await Promise.all([pg.close(), mongo.close()]);
  await h.close();
});

test('both sources return identical canonical rows', async () => {
  const [a, b] = await Promise.all([pg.readBatch(reference, 'small', 100), mongo.readBatch(downstream, 'small', 100)]);
  expect(a.rows).toHaveLength(5);
  expect(a.rows).toEqual(b.rows);
  expect(a.rows[0]).toMatchObject({ orderId: 'ORD-000001', amountMinor: 8919, businessDate: '2026-12-23', issues: {} });
});

test('reads one row past the cap and reports overflow', async () => {
  for (const batch of [await pg.readBatch(reference, 'small', 4), await mongo.readBatch(downstream, 'small', 4)]) {
    expect([batch.overflow, batch.rows.length]).toEqual([true, 4]);
  }
  expect((await pg.readBatch(reference, 'small', 5)).overflow).toBe(false);
  expect((await mongo.readBatch(downstream, 'small', 5)).overflow).toBe(false);
});

test('batch ids are bound as values', async () => {
  expect((await pg.readBatch(reference, "x' OR '1'='1", 10)).rows).toEqual([]);
  expect((await mongo.readBatch(downstream, '{"$ne": null}', 10)).rows).toEqual([]);
});

test('schema discovery uses real metadata, and Mongo is labelled as a sample', async () => {
  const a = await pg.discoverSchema(reference);
  expect(a.sampling.method).toBe('INFORMATION_SCHEMA');
  expect(a.fields.find((f) => f.name === 'amount_minor')).toEqual({ name: 'amount_minor', types: ['integer'], nullable: true });
  const b = await mongo.discoverSchema(downstream);
  expect(b.sampling).toMatchObject({ inferred: true, sampleSize: 5, sampleLimit: 200 });
});

test('batch sampling sees only its own batch and is bounded; PostgreSQL has nothing to sample', async () => {
  const rows = referenceRows('zz-other', 250);
  await h.mongo.collection('orders').insertMany(rows.map((r) => ({ ...doc(r), amount_minor: 'text', stray: true })));
  const small = await mongo.sampleBatchSchema(downstream, 'small');
  expect(small.sampling.sampleSize).toBe(5);
  expect(small.fields.find((f) => f.name === 'amount_minor')!.types).toEqual(['integer']);
  expect(small.fields.some((f) => f.name === 'stray')).toBe(false);
  expect((await mongo.sampleBatchSchema(downstream, 'zz-other')).sampling.sampleSize).toBe(200);
  expect((await mongo.discoverSchema(downstream)).fields.some((f) => f.name === 'stray')).toBe(true);
  expect(await pg.sampleBatchSchema()).toBeNull();
  await h.mongo.collection('orders').deleteMany({ batch_id: 'zz-other' });
});

test('statements are reported only after the source has answered them', async () => {
  const seen: string[] = [];
  const failing = new PostgresAdapter('postgres://u:hunter2@127.0.0.1:1/db', opts);
  await expect(failing.readBatch(reference, 'small', 10, { onRead: (s) => seen.push(s) })).rejects.toMatchObject({ code: 'UNREACHABLE' });
  await failing.close();
  expect(seen).toEqual([]);
  await mongo.readBatch(downstream, 'small', 10, { onRead: (s) => seen.push(s) });
  expect(seen).toEqual([
    'db.orders.find({"batch_id":{"$eq":<batch>}}, {"_id":1,"order_id":1,"batch_id":1,"business_date":1,"updated_at":1,"amount_minor":1,"status":1}).sort({"_id":1}).limit(<cap + 1>)',
  ]);
});

test('invalid values are flagged, never coerced', async () => {
  await h.source.query(`INSERT INTO ops.orders VALUES
    ('n1', NULL, 'bad', NULL, 'infinity', 9007199254740993, 'PLACED'), ('n2', 'K', 'bad', '2026-01-01', '2026-01-01Z', -5, 'LOST')`);
  const base = { batch_id: 'bad', business_date: '2026-01-01', updated_at: new Date('2026-01-01'), status: 'PLACED' };
  await h.mongo.collection<{ _id: string }>('orders').insertMany([
    { _id: 'b1', ...base, order_id: 'K1', amount_minor: new Double(12) },
    { _id: 'b2', ...base, order_id: 'K2', amount_minor: '12' },
    { _id: 'b3', ...base, order_id: 'K3', amount_minor: Long.fromString('9007199254740993') },
    { _id: 'b4', ...base, order_id: 42, amount_minor: Long.fromNumber(7), updated_at: '2026-01-01' },
    { _id: 'b5', batch_id: 'bad' },
  ] as never[]);
  const a = (await pg.readBatch(reference, 'bad', 10)).rows.map((r) => r.issues);
  expect(a).toEqual([
    { order_id: 'NULL_FIELD', business_date: 'NULL_FIELD', updated_at: 'INVALID_TIMESTAMP', amount_minor: 'UNSAFE_AMOUNT' },
    { amount_minor: 'INVALID_AMOUNT', status: 'INVALID_STATUS' },
  ]);
  const b = (await mongo.readBatch(downstream, 'bad', 10)).rows;
  expect(b.map((r) => r.issues)).toEqual([
    { amount_minor: 'INVALID_TYPE' },
    { amount_minor: 'INVALID_TYPE' },
    { amount_minor: 'UNSAFE_AMOUNT' },
    { order_id: 'INVALID_TYPE', updated_at: 'INVALID_TYPE' },
    { order_id: 'MISSING_FIELD', business_date: 'MISSING_FIELD', updated_at: 'MISSING_FIELD', amount_minor: 'MISSING_FIELD', status: 'MISSING_FIELD' },
  ]);
  expect(b[3]!.amountMinor).toBe(7);
});

test('PostgreSQL reader cannot write, even with read-only mode switched off', async () => {
  const c = new Client({ connectionString: pgReader(`${h.name}_src`) });
  await c.connect();
  await expect(c.query('DELETE FROM ops.orders')).rejects.toMatchObject({ code: '25006' });
  await c.query('SET default_transaction_read_only = off');
  for (const sql of ['DELETE FROM ops.orders', "UPDATE ops.orders SET status = 'X'", 'CREATE TABLE ops.t (a int)', 'CREATE TABLE public.t (a int)']) {
    await expect(c.query(sql)).rejects.toMatchObject({ code: '42501' });
  }
  await c.end();
});

test('MongoDB reader cannot write', async () => {
  const c = await MongoClient.connect(mongoReader(`${h.name}_src`));
  const orders = c.db().collection('orders');
  await expect(orders.insertOne({ a: 1 })).rejects.toMatchObject({ code: 13 });
  await expect(orders.deleteMany({})).rejects.toMatchObject({ code: 13 });
  await expect(orders.drop()).rejects.toMatchObject({ code: 13 });
  await c.close();
});

test.each([
  ['closed port', 'postgres://u:hunter2@127.0.0.1:1/db', 'mongodb://u:hunter2@127.0.0.1:1/db', 'UNREACHABLE'],
  ['wrong password', `postgres://dataguard_reader:hunter2@${PG_HOST}/dgt_golden`, `mongodb://dataguard_reader:hunter2@${MONGO_HOST}/dgt_golden`, 'AUTH_FAILED'],
])('%s gives a sanitized health failure', async (_name, pgUrl, mongoUrl, errorCode) => {
  for (const adapter of [new PostgresAdapter(pgUrl, opts), new MongoAdapter(mongoUrl, opts)]) {
    const health = await adapter.health();
    expect(health).toMatchObject({ ok: false, errorCode });
    expect(JSON.stringify(health)).not.toMatch(/hunter2|127\.0\.0\.1/);
    await adapter.close();
  }
});

test('a slow read is cut off by the query timeout', async () => {
  await h.source.query('BEGIN');
  await h.source.query('LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE');
  const quick = new PostgresAdapter(h.config.SOURCE_POSTGRES_URL!, { connectTimeoutMs: 1000, queryTimeoutMs: 300 });
  await expect(quick.readBatch(reference, 'small', 10)).rejects.toMatchObject({ code: 'TIMEOUT' });
  await h.source.query('ROLLBACK');
  await quick.close();
});
