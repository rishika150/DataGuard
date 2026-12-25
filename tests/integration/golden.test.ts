import type { RunDetailDto } from '@dataguard/contracts';
import { Harness, Session } from '../support/harness';

/** Written out by hand from the specification rather than derived from the fixture or engine code. */
const id = (n: number) => `ORD-${String(n).padStart(6, '0')}`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => id(from + i));

let h: Harness;
let operator: Session;
const runs: Record<string, RunDetailDto> = {};

beforeAll(async () => {
  h = await Harness.create({ golden: true });
  const app = await h.api();
  operator = await Session.login(app, 'operator');
  const { worker } = await h.worker();
  for (const code of ['demo-healthy', 'demo-affected']) {
    const runId = await operator.run(h.datasetId, await h.batchId(code));
    expect(await worker.tick()).toBe(true);
    runs[code] = (await operator.get(`/runs/${runId}`).expect(200)).body;
  }
});
afterAll(() => h.close());

const result = (batch: string, code: string, scope = 'CROSS_SOURCE') => {
  const r = runs[batch]!.results.find((x) => x.code === code && x.scope === scope);
  if (!r) throw new Error(`${code} ${scope} missing`);
  return r;
};

test('source databases physically hold the specified rows', async () => {
  const pg = await h.source.query(
    'SELECT batch_id, count(*)::int AS rows, count(DISTINCT order_id)::int AS ids FROM ops.orders GROUP BY 1 ORDER BY 1',
  );
  expect(pg.rows).toEqual([
    { batch_id: 'demo-affected', rows: 10_000, ids: 10_000 },
    { batch_id: 'demo-healthy', rows: 10_000, ids: 10_000 },
  ]);
  const orders = h.mongo.collection('orders');
  const count = async (batch_id: string) => [await orders.countDocuments({ batch_id }), (await orders.distinct('order_id', { batch_id })).length];
  expect(await count('demo-healthy')).toEqual([10_000, 10_000]);
  expect(await count('demo-affected')).toEqual([9975, 9970]);
});

test('healthy batch: every check passes with zero discrepancies and no incident', () => {
  const run = runs['demo-healthy']!;
  expect(run).toMatchObject({ state: 'COMPLETED', outcome: 'PASS', investigationRequired: false, asOf: '2026-12-24T00:00:00.000Z' });
  expect(run.results).toHaveLength(13);
  expect(new Set(run.results.map((r) => r.code)).size).toBe(8);
  expect(run.results.filter((r) => r.status !== 'PASS')).toEqual([]);
  expect(run.incidents).toEqual([]);
  expect(result('demo-healthy', 'ROW_COUNT').metrics).toEqual({ referenceRows: 10_000, downstreamRows: 10_000, delta: 0, expectedRows: 10_000 });
  expect(result('demo-healthy', 'KEY_COVERAGE').metrics).toMatchObject({ missing: 0, extra: 0 });
  expect(result('demo-healthy', 'DUPLICATE_KEYS', 'DOWNSTREAM').metrics).toMatchObject({ duplicateGroups: 0, excessRows: 0 });
  expect(result('demo-healthy', 'AMOUNT_MATCH').metrics).toMatchObject({ comparable: 10_000, matching: 10_000, mismatches: 0 });
});

test('affected batch: exact counts', () => {
  expect(runs['demo-affected']).toMatchObject({ state: 'COMPLETED', outcome: 'FAIL', investigationRequired: true });
  expect(result('demo-affected', 'ROW_COUNT').metrics).toEqual({ referenceRows: 10_000, downstreamRows: 9975, delta: -25, expectedRows: 10_000 });
  expect(result('demo-affected', 'KEY_COVERAGE').metrics).toMatchObject({ referenceKeys: 10_000, downstreamKeys: 9970, missing: 30, extra: 0 });
  expect(result('demo-affected', 'DUPLICATE_KEYS', 'REFERENCE').status).toBe('PASS');
  expect(result('demo-affected', 'DUPLICATE_KEYS', 'DOWNSTREAM').metrics).toMatchObject({ distinctKeys: 9970, duplicateGroups: 5, excessRows: 5 });
  expect(result('demo-affected', 'AMOUNT_MATCH').metrics).toEqual({
    comparable: 9965,
    matching: 9953,
    mismatches: 12,
    excludedDuplicateKeys: 5,
    excludedInvalidAmounts: 0,
  });
});

test('affected batch: exact evidence ids', () => {
  expect(result('demo-affected', 'KEY_COVERAGE').evidence.sampleIds).toEqual(range(1, 30));
  expect(result('demo-affected', 'DUPLICATE_KEYS', 'DOWNSTREAM').evidence.sampleIds).toEqual(range(31, 35));
  expect(result('demo-affected', 'AMOUNT_MATCH').evidence.sampleIds).toEqual(range(36, 47));
});

test('affected batch: exactly the four failing checks open incidents with rule severities', async () => {
  const { body } = await operator.get(`/incidents?runId=${runs['demo-affected']!.id}`).expect(200);
  const seen = body.items.map((i: { checkCode: string; severity: string; status: string }) => `${i.checkCode} ${i.severity} ${i.status}`);
  expect(seen.sort()).toEqual(['AMOUNT_MATCH HIGH OPEN', 'DUPLICATE_KEYS MEDIUM OPEN', 'KEY_COVERAGE HIGH OPEN', 'ROW_COUNT MEDIUM OPEN']);
});

test('dashboard reports the same numbers', async () => {
  const { body } = await operator.get('/dashboard').expect(200);
  expect(body.latestByBatch.find((b: { batchCode: string }) => b.batchCode === 'demo-affected')).toMatchObject({
    outcome: 'FAIL', missing: 30, extra: 0, duplicateGroups: 5, amountMismatches: 12, countDelta: -25,
  });
  expect(body.incidents).toMatchObject({ active: 4, open: 4, acknowledged: 0 });
  expect(body.recentRuns.map((r: { batchCode: string; checksPassed: number; checksTotal: number }) => [r.batchCode, r.checksPassed, r.checksTotal])).toEqual([
    ['demo-affected', 9, 13],
    ['demo-healthy', 13, 13],
  ]);
  expect(body.worker.status).toBe('ACTIVE');
});

test('Mongo schema is labelled as inferred and Oracle as not configured', async () => {
  const { body } = await operator.get('/sources').expect(200);
  const by = Object.fromEntries(body.items.map((s: { kind: string }) => [s.kind, s]));
  expect(by.ORACLE.verificationState).toBe('NOT_CONFIGURED');
  expect(by.POSTGRES.verificationState).toBe('HEALTHY');
  const mongo = (await operator.get(`/sources/${by.MONGODB.id}`).expect(200)).body;
  expect(mongo.snapshots[0].sampling).toMatchObject({ method: 'BOUNDED_SAMPLE', inferred: true, sampleSize: 200 });
});
