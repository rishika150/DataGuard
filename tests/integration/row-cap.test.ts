import type { RunDetailDto } from '@dataguard/contracts';
import { orderId, referenceRows } from '../../apps/api/src/setup/fixtures';
import { insertPostgres } from '../../apps/api/src/setup/seed-sources';
import { MAX_ROWS } from '../../apps/api/src/sources/catalog';
import { doc, Harness, Session } from '../support/harness';

let h: Harness;
beforeAll(async () => {
  h = await Harness.create();
});
afterAll(() => h.close());

test('exactly 100,000 rows are fully checked; one more is never compared', async () => {
  expect(MAX_ROWS).toBe(100_000);
  const operator = await Session.login(await h.api(), 'operator');
  const { worker } = await h.worker();
  const rows = referenceRows('cap', MAX_ROWS);
  // The last row differs, so a read that stopped short of the boundary would be noticed.
  const downstream = rows.map((r, i) => doc(i === MAX_ROWS - 1 ? { ...r, amount_minor: r.amount_minor + 1 } : r));
  const batch = await h.batch('cap', rows, downstream);
  await h.source.query('ANALYZE ops.orders');
  const run = async (): Promise<RunDetailDto> => {
    const id = await operator.run(h.datasetId, batch);
    await worker.tick();
    return (await operator.get(`/runs/${id}`).expect(200)).body;
  };
  const find = (r: RunDetailDto, code: string, scope = 'CROSS_SOURCE') => r.results.find((x) => x.code === code && x.scope === scope)!;
  const CROSS = ['ROW_COUNT', 'KEY_COVERAGE', 'AMOUNT_MATCH'];

  const full = await run();
  expect(full).toMatchObject({ state: 'COMPLETED', outcome: 'FAIL', attemptCount: 1, metrics: { referenceRowsRead: 100_000, downstreamRowsRead: 100_000 } });
  expect(full.results.filter((r) => r.status !== 'PASS').map((r) => r.code)).toEqual(['AMOUNT_MATCH']);
  expect(find(full, 'AMOUNT_MATCH')).toMatchObject({ metrics: { comparable: 100_000, matching: 99_999, mismatches: 1 } });
  expect(JSON.stringify(find(full, 'AMOUNT_MATCH').evidence)).toContain(orderId(MAX_ROWS));
  for (const scope of ['REFERENCE', 'DOWNSTREAM']) {
    expect(find(full, 'SCHEMA_CONTRACT', scope).metrics).toMatchObject({ batchCoverage: 'FULL', batchRowsChecked: 100_000 });
  }

  const extra = referenceRows('cap', MAX_ROWS + 1).slice(-1);
  await h.mongo.collection('orders').insertMany(extra.map(doc));
  const oneSide = await run();
  expect(oneSide).toMatchObject({ outcome: 'INCONCLUSIVE', incidents: [], metrics: { downstreamRowsRead: 100_000 } });
  expect(find(oneSide, 'SCHEMA_CONTRACT', 'REFERENCE').status).toBe('PASS');
  expect(find(oneSide, 'SCHEMA_CONTRACT', 'DOWNSTREAM')).toMatchObject({ status: 'INCONCLUSIVE', metrics: { batchCoverage: 'PARTIAL' } });
  expect(CROSS.map((c) => find(oneSide, c).status)).toEqual(Array(3).fill('INCONCLUSIVE'));

  await insertPostgres(h.source, extra);
  const both = await run();
  expect(both).toMatchObject({ outcome: 'INCONCLUSIVE', incidents: [], metrics: { referenceRowsRead: 100_000, downstreamRowsRead: 100_000 } });
  expect(find(both, 'SCHEMA_CONTRACT', 'REFERENCE').status).toBe('INCONCLUSIVE');
  expect(CROSS.map((c) => find(both, c).status)).toEqual(Array(3).fill('INCONCLUSIVE'));
}, 60_000);
