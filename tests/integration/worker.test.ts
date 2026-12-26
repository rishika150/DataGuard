import type { RunDetailDto } from '@dataguard/contracts';
import { CheckEngine } from '../../apps/api/src/checks/engine';
import { referenceRows } from '../../apps/api/src/setup/fixtures';
import { StaleLeaseError } from '../../apps/api/src/worker/queue';
import { doc, Harness, Session } from '../support/harness';

let h: Harness;
let operator: Session;
let small: string;

beforeAll(async () => {
  h = await Harness.create();
  operator = await Session.login(await h.api(), 'operator');
  small = await h.batch('small', referenceRows('small', 20), referenceRows('small', 19).map(doc));
});
afterAll(() => h.close());
beforeEach(async () => {
  // Each test starts with an idle queue.
  await h.control.query(`DELETE FROM runs WHERE state IN ('QUEUED', 'RUNNING')`);
  await h.control.query('UPDATE schedules SET enabled = false');
});

const detail = async (id: string): Promise<RunDetailDto> => (await operator.get(`/runs/${id}`).expect(200)).body;
const row = async (id: string) => (await h.control.query('SELECT * FROM runs WHERE id = $1', [id])).rows[0];
const expireLease = (id: string) => h.control.query(`UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1`, [id]);
const makeAvailable = (id: string) => h.control.query('UPDATE runs SET available_at = now() WHERE id = $1', [id]);

test('concurrent claims never return the same run', async () => {
  const [a, b] = await Promise.all([h.worker(), h.worker()]);
  const ids = await Promise.all(Array.from({ length: 6 }, () => operator.run(h.datasetId, small)));
  const claims = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).queue.claim()));
  const claimed = claims.filter((c) => c !== null).map((c) => c.id);
  expect(claimed.sort()).toEqual(ids.sort());
});

test('two running workers finish every run exactly once', async () => {
  const workers = await Promise.all([h.worker(), h.worker()]);
  const ids = await Promise.all(Array.from({ length: 8 }, () => operator.run(h.datasetId, small)));
  workers.forEach((w) => w.worker.start());
  const deadline = Date.now() + 20_000;
  let runs = await Promise.all(ids.map(detail));
  while (runs.some((r) => r.state !== 'COMPLETED') && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    runs = await Promise.all(ids.map(detail));
  }
  await Promise.all(workers.map((w) => w.worker.stop()));
  for (const r of runs) {
    expect(r).toMatchObject({ state: 'COMPLETED', outcome: 'FAIL', attemptCount: 1 });
    expect(r.results).toHaveLength(13);
    expect(r.incidents).toHaveLength(2);
  }
});

test('a crashed worker is replaced after lease expiry and its late result is refused', async () => {
  const [crashed, rescuer] = await Promise.all([h.worker(), h.worker()]);
  const id = await operator.run(h.datasetId, small);
  const first = (await crashed.queue.claim())!;
  expect(await rescuer.queue.claim()).toBeNull();
  await expireLease(id);
  const second = (await rescuer.queue.claim())!;
  expect([second.id, second.attempt_count]).toEqual([id, 2]);
  expect(second.lease_token).not.toBe(first.lease_token);

  const result = await crashed.ctx.get(CheckEngine).run(first.config_snapshot, new Date(first.as_of), {});
  await expect(crashed.queue.finalize(first, result)).rejects.toBeInstanceOf(StaleLeaseError);
  await expect(crashed.queue.release(first, 'late')).rejects.toBeInstanceOf(StaleLeaseError);
  expect(await crashed.queue.extendLease(first)).toBe(false);
  expect((await detail(id)).results).toEqual([]);

  await rescuer.queue.finalize(second, result);
  await expect(rescuer.queue.finalize(second, result)).rejects.toBeInstanceOf(StaleLeaseError);
  const done = await detail(id);
  expect(done).toMatchObject({ state: 'COMPLETED', attemptCount: 2 });
  expect([done.results.length, done.incidents.length]).toEqual([13, 2]);
});

test('a failed finalization leaves nothing behind', async () => {
  const { queue, ctx } = await h.worker();
  const id = await operator.run(h.datasetId, small);
  const run = (await queue.claim())!;
  const result = await ctx.get(CheckEngine).run(run.config_snapshot, new Date(run.as_of), {});
  const duplicate = { ...result, results: [...result.results, result.results[0]!] };
  await expect(queue.finalize(run, duplicate)).rejects.toMatchObject({ code: '23505' });
  const after = await detail(id);
  expect([after.state, after.results.length, after.incidents.length]).toEqual(['RUNNING', 0, 0]);
});

test('worker errors retry with backoff, then the run is FAILED without results', async () => {
  const { worker, ctx } = await h.worker();
  jest.spyOn(ctx.get(CheckEngine), 'run').mockRejectedValue(new Error('secret-internal-detail'));
  const id = await operator.run(h.datasetId, small);
  for (const [attempt, delay] of [[1, 5], [2, 15]] as const) {
    expect(await worker.tick()).toBe(true);
    const r = await row(id);
    expect([r.state, r.attempt_count]).toEqual(['QUEUED', attempt]);
    const wait = (r.available_at.getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(delay - 3);
    expect(wait).toBeLessThanOrEqual(delay + 1);
    expect(await worker.tick()).toBe(false);
    await makeAvailable(id);
  }
  expect(await worker.tick()).toBe(true);
  const failed = await detail(id);
  expect(failed).toMatchObject({ state: 'FAILED', outcome: null, attemptCount: 3, results: [], investigationRequired: true });
  expect(failed.errorSummary).not.toContain('secret-internal-detail');
  expect(await worker.tick()).toBe(false);
});

test('a run that crashes its worker on the last attempt is closed as FAILED', async () => {
  const { queue } = await h.worker();
  const id = await operator.run(h.datasetId, small);
  await h.control.query('UPDATE runs SET attempt_count = 2 WHERE id = $1', [id]);
  await queue.claim();
  await expireLease(id);
  expect(await queue.claim()).toBeNull();
  expect(await queue.failExhausted()).toBe(1);
  expect((await detail(id)).state).toBe('FAILED');
});

test('the run budget is enforced', async () => {
  const { worker, ctx } = await h.worker({ RUN_BUDGET_MS: 100 });
  // An engine that ignores cancellation altogether must still not hold the worker.
  jest.spyOn(ctx.get(CheckEngine), 'run').mockReturnValue(new Promise(() => undefined));
  const id = await operator.run(h.datasetId, small);
  await worker.tick();
  expect(await row(id)).toMatchObject({ state: 'QUEUED', error_summary: 'The run exceeded its time budget' });
});

test('a result computed synchronously past the budget is never published', async () => {
  const { worker, ctx } = await h.worker({ RUN_BUDGET_MS: 300 });
  const engine = ctx.get(CheckEngine);
  const id = await operator.run(h.datasetId, small);
  const { config_snapshot, as_of } = await row(id);
  const result = await engine.run(config_snapshot, new Date(as_of), {});
  jest.spyOn(engine, 'run').mockImplementation(() => {
    for (const end = performance.now() + 400; performance.now() < end; );
    return Promise.resolve(result);
  });
  await worker.tick();
  expect(await detail(id)).toMatchObject({ state: 'QUEUED', outcome: null, results: [], incidents: [], errorSummary: 'The run exceeded its time budget' });
});

test('a due schedule creates one run per slot and skips missed slots', async () => {
  const [a, b] = await Promise.all([h.worker(), h.worker()]);
  const { rows } = await h.control.query(
    `UPDATE schedules SET enabled = true, interval_seconds = 60, next_due_at = now() - interval '250 seconds' RETURNING id, next_due_at`,
  );
  const due = rows[0].next_due_at as Date;
  const created = await Promise.all([a.queue.enqueueDue(), b.queue.enqueueDue(), a.queue.enqueueDue()]);
  expect(created.reduce((x, y) => x + y, 0)).toBe(1);
  const runs = await h.control.query('SELECT trigger, scheduled_for, requested_by FROM runs WHERE schedule_id = $1', [rows[0].id]);
  expect(runs.rows).toEqual([{ trigger: 'SCHEDULED', scheduled_for: due, requested_by: null }]);
  const next = (await h.control.query('SELECT next_due_at FROM schedules')).rows[0].next_due_at as Date;
  expect(next.getTime() - due.getTime()).toBe(300_000);
  await expect(
    h.control.query(
      `INSERT INTO runs (dataset_id, batch_id, trigger, schedule_id, scheduled_for, config_snapshot)
       SELECT dataset_id, batch_id, trigger, schedule_id, scheduled_for, config_snapshot FROM runs WHERE schedule_id = $1`,
      [rows[0].id],
    ),
  ).rejects.toMatchObject({ code: '23505' });
});

test('a disabled schedule creates nothing', async () => {
  const { queue } = await h.worker();
  await h.control.query(`UPDATE schedules SET next_due_at = now() - interval '1 hour'`);
  expect(await queue.enqueueDue()).toBe(0);
});

test('an unavailable source completes the run with ERROR instead of retrying', async () => {
  // CONNECT_TIMEOUT_MS also applies to the healthy source, so it keeps its default: a short one can fail both on a busy machine.
  const { worker } = await h.worker({ SOURCE_MONGODB_URL: 'mongodb://u:hunter2@127.0.0.1:1/x' });
  const id = await operator.run(h.datasetId, small);
  await worker.tick();
  const r = await detail(id);
  expect(r).toMatchObject({ state: 'COMPLETED', outcome: 'ERROR', attemptCount: 1 });
  expect(r.incidents).toEqual([expect.objectContaining({ severity: 'CRITICAL' })]);
  expect(r.results.find((x) => x.code === 'KEY_COVERAGE')!.status).toBe('INCONCLUSIVE');
  expect(JSON.stringify(r)).not.toMatch(/hunter2|127\.0\.0\.1/);
});

test('empty, oversize and live-clock batches', async () => {
  const { worker } = await h.worker();
  const run = async (batch: string) => {
    const id = await operator.run(h.datasetId, batch);
    await worker.tick();
    return detail(id);
  };
  const status = (r: RunDetailDto, code: string) => r.results.find((x) => x.code === code && x.scope !== 'DOWNSTREAM')!.status;

  const expected = await run(await h.batch('empty-expected', [], [], { expected: 5 }));
  expect([expected.outcome, status(expected, 'ROW_COUNT')]).toEqual(['FAIL', 'FAIL']);
  const unknown = await run(await h.batch('empty-unknown', [], []));
  expect([unknown.outcome, unknown.investigationRequired, unknown.incidents]).toEqual(['INCONCLUSIVE', true, []]);

  await h.control.query('UPDATE datasets SET max_rows = 10');
  const over = await run(small);
  await h.control.query('UPDATE datasets SET max_rows = 100000');
  expect(over.outcome).toBe('INCONCLUSIVE');
  expect(['SCHEMA_CONTRACT', 'ROW_COUNT', 'KEY_COVERAGE', 'AMOUNT_MATCH', 'DUPLICATE_KEYS'].map((c) => status(over, c))).toEqual(Array(5).fill('INCONCLUSIVE'));

  const fresh = referenceRows('live', 2).map((r) => ({ ...r, updated_at: new Date() }));
  const live = await run(await h.batch('live', fresh, fresh.map(doc), { asOf: null }));
  expect(live.outcome).toBe('PASS');
  expect(Math.abs(Date.parse(live.asOf!) - Date.now())).toBeLessThan(60_000);
});

test('schema drift between runs is a warning first and a failure when the contract breaks', async () => {
  const { worker } = await h.worker();
  const rows = referenceRows('drift', 3);
  const batch = await h.batch('drift', rows, rows.map(doc));
  const schema = async () => {
    const id = await operator.run(h.datasetId, batch);
    await worker.tick();
    return (await detail(id)).results.find((r) => r.code === 'SCHEMA_CONTRACT' && r.scope === 'REFERENCE')!;
  };
  expect((await schema()).status).toBe('PASS');
  await h.source.query('ALTER TABLE ops.orders ADD COLUMN note text');
  expect(await schema()).toMatchObject({ status: 'WARN', severity: 'LOW', metrics: { driftDetected: true, additionalFields: 1 } });
  await h.source.query('ALTER TABLE ops.orders DROP COLUMN note, ALTER COLUMN amount_minor TYPE numeric');
  expect(await schema()).toMatchObject({ status: 'FAIL', severity: 'HIGH', evidence: { details: { drift: { removed: ['note'], retyped: ['amount_minor'] } } } });
  await h.source.query('ALTER TABLE ops.orders ALTER COLUMN amount_minor TYPE bigint');
});

test('a queued run keeps the configuration it was created with', async () => {
  const { worker } = await h.worker();
  const id = await operator.run(h.datasetId, small);
  await h.control.query('UPDATE datasets SET freshness_hours = 1');
  await worker.tick();
  await h.control.query('UPDATE datasets SET freshness_hours = 24');
  expect((await detail(id)).results.find((r) => r.code === 'FRESHNESS')!.metrics.maxAgeHours).toBe(24);
});
