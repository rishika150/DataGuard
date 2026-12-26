import type { INestApplicationContext } from '@nestjs/common';
import type { RunDetailDto } from '@dataguard/contracts';
import { CheckEngine } from '../../apps/api/src/checks/engine';
import * as budget from '../../apps/api/src/common/budget';
import { CONFIG, type Config } from '../../apps/api/src/common/config';
import { referenceRows } from '../../apps/api/src/setup/fixtures';
import { doc, Harness, Session } from '../support/harness';

let h: Harness;
let operator: Session;
let batch: string;

beforeAll(async () => {
  h = await Harness.create();
  operator = await Session.login(await h.api(), 'operator');
  batch = await h.batch('iso', referenceRows('iso', 20), referenceRows('iso', 19).map(doc));
});
afterAll(() => h.close());
beforeEach(async () => {
  await h.control.query(`DELETE FROM runs WHERE state IN ('QUEUED', 'RUNNING')`);
  await h.control.query('UPDATE schedules SET enabled = false');
});
afterEach(() => jest.restoreAllMocks());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const detail = async (id: string): Promise<RunDetailDto> => (await operator.get(`/runs/${id}`).expect(200)).body;
const makeAvailable = (id: string) => h.control.query('UPDATE runs SET available_at = now() WHERE id = $1', [id]);
const schemaOf = (r: RunDetailDto, scope: string) => r.results.find((x) => x.code === 'SCHEMA_CONTRACT' && x.scope === scope)!;

describe('schema validation is scoped to the selected batch', () => {
  test('two MongoDB batches with different schemas do not affect each other, in either order', async () => {
    const { worker } = await h.worker();
    const run = async (id: string) => {
      const runId = await operator.run(h.datasetId, id);
      await worker.tick();
      return detail(runId);
    };
    const good = referenceRows('m-good', 5);
    const bad = referenceRows('z-bad', 5);
    const goodId = await h.batch('m-good', good, good.map(doc));
    expect(schemaOf(await run(goodId), 'DOWNSTREAM').status).toBe('PASS');

    // Sorts last by _id, so it dominates the collection-wide sample.
    const badId = await h.batch('z-bad', bad, bad.map((r) => ({ ...doc(r), amount_minor: 'text', stray: 1 })));
    const clean = await run(goodId);
    expect(clean.outcome).toBe('PASS');
    expect(schemaOf(clean, 'DOWNSTREAM').metrics).toMatchObject({ additionalFields: 0, driftDetected: false, collectionDriftDetected: true });

    const broken = schemaOf(await run(badId), 'DOWNSTREAM');
    expect(broken).toMatchObject({ status: 'FAIL', metrics: { typeMismatches: 1, additionalFields: 1 } });
    expect(broken.evidence.details.typeChanged).toEqual({ amount_minor: { expected: 'integer', observed: ['string'] } });
    expect((await run(goodId)).outcome).toBe('PASS');

    await h.mongo.collection('orders').updateMany({ batch_id: 'm-good' }, { $set: { note: 'x' } });
    expect(schemaOf(await run(goodId), 'DOWNSTREAM')).toMatchObject({ status: 'WARN', metrics: { driftDetected: true, additionalFields: 1 } });
    await h.mongo.collection('orders').deleteMany({ batch_id: { $in: ['m-good', 'z-bad'] } });
  });
});

describe('a broken schedule cannot starve healthy work', () => {
  let broken: string;
  let healthy: string;
  beforeAll(async () => {
    healthy = (await h.control.query('INSERT INTO schedules (dataset_id, batch_id, interval_seconds) VALUES ($1, $2, 60) RETURNING id', [h.datasetId, batch])).rows[0].id;
    const { rows } = await h.control.query(
      `WITH d AS (INSERT INTO datasets (code, display_name, reference_source_id, downstream_source_id, mappings, max_rows, freshness_hours)
         SELECT 'broken', 'Broken', reference_source_id, downstream_source_id, '{"reference": {}}', 10, 24 FROM datasets LIMIT 1 RETURNING id),
       b AS (INSERT INTO batches (dataset_id, batch_code) SELECT id, 'broken' FROM d RETURNING id, dataset_id)
       INSERT INTO schedules (dataset_id, batch_id, interval_seconds) SELECT dataset_id, id, 60 FROM b RETURNING id`,
    );
    broken = rows[0].id;
  });
  const due = (id: string, seconds: number) =>
    h.control.query(`UPDATE schedules SET enabled = true, next_due_at = now() - make_interval(secs => $2) WHERE id = $1`, [id, seconds]);
  const failures = async () =>
    (await h.control.query(`SELECT summary FROM audit_events WHERE action = 'SCHEDULE_FAILED' AND entity_id = $1`, [broken])).rows;

  test('malformed configuration: other schedules and queued runs proceed, with one audit entry per slot', async () => {
    const { worker } = await h.worker();
    const manual = await operator.run(h.datasetId, batch);
    await due(broken, 130); // older, so it is considered first
    await due(healthy, 10);
    expect(await worker.tick()).toBe(true);
    expect(await worker.tick()).toBe(true);
    for (let i = 0; i < 5; i++) expect(await worker.tick()).toBe(false);
    expect((await detail(manual)).state).toBe('COMPLETED');
    const scheduled = await h.control.query('SELECT state FROM runs WHERE schedule_id = $1', [healthy]);
    expect(scheduled.rows).toEqual([{ state: 'COMPLETED' }]);
    const audit = await failures();
    expect(audit).toHaveLength(1);
    expect(audit[0].summary).toContain('configuration is invalid');
    const next = await h.control.query('SELECT enabled, next_due_at > now() AS future FROM schedules WHERE id = $1', [broken]);
    expect(next.rows).toEqual([{ enabled: true, future: true }]);

    await due(broken, 1);
    await worker.tick();
    expect(await failures()).toHaveLength(2);
  });

  test('a schedule whose failure cannot even be recorded is set aside without blocking others', async () => {
    const { queue } = await h.worker();
    await h.control.query(`CREATE FUNCTION reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`);
    await h.control.query(
      `CREATE TRIGGER reject BEFORE UPDATE ON schedules FOR EACH ROW WHEN (current_user = 'dataguard_app' AND old.id = '${broken}') EXECUTE FUNCTION reject()`,
    );
    await due(broken, 30);
    await due(healthy, 10);
    const tx = jest.spyOn((queue as unknown as { db: { tx: () => unknown } }).db, 'tx');
    expect(await queue.enqueueDue()).toBe(1);
    expect(tx).toHaveBeenCalledTimes(2);
    expect(await queue.enqueueDue()).toBe(0);
    expect(tx).toHaveBeenCalledTimes(2);
    await h.control.query('DROP TRIGGER reject ON schedules');
  });

  test('a failing maintenance stage does not stop claiming and is not retried in a tight loop', async () => {
    const { worker, queue } = await h.worker();
    const enqueue = jest.spyOn(queue, 'enqueueDue').mockRejectedValue(new Error('x'));
    const id = await operator.run(h.datasetId, batch);
    expect(await worker.tick()).toBe(true);
    await worker.tick();
    expect((await detail(id)).state).toBe('COMPLETED');
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  test('a queued run with a corrupt frozen configuration fails permanently and the next run completes', async () => {
    const { worker } = await h.worker();
    const corrupt = await operator.run(h.datasetId, batch);
    await h.control.query(`UPDATE runs SET config_snapshot = config_snapshot - 'reference' WHERE id = $1`, [corrupt]);
    const next = await operator.run(h.datasetId, batch);
    await worker.tick();
    await worker.tick();
    expect(await detail(corrupt)).toMatchObject({ state: 'FAILED', attemptCount: 1, results: [] });
    expect((await detail(next)).state).toBe('COMPLETED');
  });
});

describe('time budget and cancellation', () => {
  const lockOrders = () => h.source.query('BEGIN; LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE');
  // Asked from another connection: inside the locking transaction, pg_stat_activity would be a frozen snapshot.
  const readerQueries = async () =>
    (
      await h.control.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND usename = 'dataguard_reader' AND state = 'active'`,
        [`${h.name}_src`],
      )
    ).rows[0].n as number;
  /** Waits for the batch read itself to be stuck on the table lock; other reads may still be active before that. */
  const untilBlocked = async (): Promise<number> => {
    for (;;) {
      const { rows } = await h.control.query(
        `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND usename = 'dataguard_reader' AND wait_event_type = 'Lock'`,
        [`${h.name}_src`],
      );
      if (rows[0]) return rows[0].pid as number;
      await sleep(20);
    }
  };
  const namespace = () => `${h.mongo.databaseName}.orders`;
  const delayMongo = (blockTimeMS: number) =>
    h.mongoClient.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: 'alwaysOn',
      data: { failCommands: ['find'], blockConnection: true, blockTimeMS, namespace: namespace() },
    });
  const restoreMongo = () => h.mongoClient.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });

  /** The short budget only provokes the first timeout. The retry is an ordinary run and gets the ordinary budget. */
  const useDefaultBudget = (ctx: INestApplicationContext) => {
    ctx.get<Config>(CONFIG).RUN_BUDGET_MS = h.config.RUN_BUDGET_MS;
  };
  // A failed test must not leave a lock or a failpoint behind for the next one.
  afterEach(async () => {
    await h.source.query('ROLLBACK');
    await restoreMongo();
  });

  test('a blocked PostgreSQL read is cancelled on the server, and the retry succeeds on the same worker', async () => {
    const { worker, ctx } = await h.worker({ RUN_BUDGET_MS: 500 });
    const id = await operator.run(h.datasetId, batch);
    await lockOrders();
    // The real budget starts once the read is stuck. Connecting can take longer than 500 ms on a busy machine, and the
    // budget would then expire before there was anything to cancel.
    const { withBudget } = budget;
    let started = 0;
    const spy = jest.spyOn(budget, 'withBudget').mockImplementation(async (ms, work, controller = new AbortController()) => {
      const reads = work(controller.signal);
      await untilBlocked();
      started = Date.now();
      return withBudget(ms, () => reads, controller);
    });
    await worker.tick();
    spy.mockRestore();
    const elapsed = Date.now() - started;
    // The lock is still held, so only cancellation can have ended the reader's statement.
    expect(await readerQueries()).toBe(0);
    await h.source.query('ROLLBACK');
    expect(elapsed).toBeLessThan(2000);
    expect(await detail(id)).toMatchObject({ state: 'QUEUED', attemptCount: 1, results: [], errorSummary: 'The run exceeded its time budget' });
    await makeAvailable(id);
    useDefaultBudget(ctx);
    await worker.tick();
    const done = await detail(id);
    expect(done).toMatchObject({ state: 'COMPLETED', outcome: 'FAIL', attemptCount: 2, errorSummary: null });
    expect([done.results.length, done.incidents.length]).toEqual([13, 2]);
  });

  test('a delayed MongoDB read is abandoned promptly, and the retry succeeds on the same worker', async () => {
    const { worker, ctx } = await h.worker({ RUN_BUDGET_MS: 500 });
    const id = await operator.run(h.datasetId, batch);
    await delayMongo(4000);
    const started = Date.now();
    await worker.tick();
    const elapsed = Date.now() - started;
    await restoreMongo();
    expect(elapsed).toBeLessThan(2000);
    expect(await detail(id)).toMatchObject({ state: 'QUEUED', results: [] });
    await makeAvailable(id);
    useDefaultBudget(ctx);
    await worker.tick();
    expect(await detail(id)).toMatchObject({ state: 'COMPLETED', attemptCount: 2 });
  });

  test('repeated timeouts exhaust the attempts without leaking connections', async () => {
    const { worker } = await h.worker({ RUN_BUDGET_MS: 200 });
    const id = await operator.run(h.datasetId, batch);
    await lockOrders();
    for (let i = 0; i < 3; i++) {
      await makeAvailable(id);
      await worker.tick();
    }
    expect(await readerQueries()).toBe(0);
    await h.source.query('ROLLBACK');
    expect(await detail(id)).toMatchObject({ state: 'FAILED', attemptCount: 3, results: [], incidents: [] });
  });

  test('a result that arrives after the budget is never published', async () => {
    const { worker, ctx } = await h.worker({ RUN_BUDGET_MS: 100 });
    const engine = ctx.get(CheckEngine);
    const real = engine.run.bind(engine);
    let delivered = false;
    let deliver!: () => void;
    const delivery = new Promise<void>((r) => (deliver = r));
    jest.spyOn(engine, 'run').mockImplementation(async (config, asOf, prior) => {
      const result = await real(config, asOf, prior);
      await sleep(400);
      delivered = true;
      deliver();
      return result;
    });
    const id = await operator.run(h.datasetId, batch);
    await worker.tick();
    await delivery;
    await sleep(500);
    expect(delivered).toBe(true);
    expect(await detail(id)).toMatchObject({ state: 'QUEUED', outcome: null, results: [], incidents: [] });
  });

  test('losing the lease cancels the reads', async () => {
    const { worker } = await h.worker({ LEASE_SECONDS: 1 });
    const id = await operator.run(h.datasetId, batch);
    await lockOrders();
    const tick = worker.tick();
    await untilBlocked();
    await h.control.query('UPDATE runs SET lease_token = gen_random_uuid() WHERE id = $1', [id]);
    const started = Date.now();
    await tick;
    expect(Date.now() - started).toBeLessThan(1500);
    expect(await readerQueries()).toBe(0);
    await h.source.query('ROLLBACK');
    expect(await detail(id)).toMatchObject({ state: 'RUNNING', results: [] });
  });

  test('shutdown cancels an active run after the grace period and requeues it', async () => {
    const { worker } = await h.worker();
    const id = await operator.run(h.datasetId, batch);
    await lockOrders();
    worker.start();
    await untilBlocked();
    await worker.stop(100);
    expect(await readerQueries()).toBe(0);
    await h.source.query('ROLLBACK');
    expect(await detail(id)).toMatchObject({ state: 'QUEUED', results: [], errorSummary: 'The worker shut down before the run finished' });
  });

  test('a source connection dropped mid-query becomes a check ERROR and the worker carries on', async () => {
    const { worker } = await h.worker();
    const id = await operator.run(h.datasetId, batch);
    await lockOrders();
    const tick = worker.tick();
    await h.control.query('SELECT pg_terminate_backend($1)', [await untilBlocked()]);
    await tick;
    await h.source.query('ROLLBACK');
    const r = await detail(id);
    expect(r).toMatchObject({ state: 'COMPLETED', outcome: 'ERROR' });
    expect(r.results.find((x) => x.code === 'FIELD_VALIDITY' && x.scope === 'REFERENCE')!.status).toBe('ERROR');
    expect(schemaOf(r, 'REFERENCE').status).toBe('INCONCLUSIVE');
    const again = await operator.run(h.datasetId, batch);
    await worker.tick();
    expect((await detail(again)).outcome).toBe('FAIL');
  });
});
