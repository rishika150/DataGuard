// Real worker processes, killed or paused at points held open by database locks. Leases expire on their own.
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import type { RunDetailDto } from '@dataguard/contracts';
import type { PoolClient } from 'pg';
import { referenceRows } from '../../apps/api/src/setup/fixtures';
import { doc, Harness, Session } from '../support/harness';

const WORKER = resolve(__dirname, '../../apps/api/dist/worker-main.js');
const LEASE_SECONDS = 7;

interface LogLine {
  msg: string;
  workerId?: string;
  runId?: string;
  attempt?: number;
}

class WorkerProcess {
  readonly logs: LogLine[] = [];
  readonly child: ChildProcess;
  constructor(h: Harness) {
    this.child = spawn(process.execPath, [WORKER], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        NODE_ENV: 'test',
        CONTROL_DATABASE_URL: h.config.CONTROL_DATABASE_URL,
        SOURCE_POSTGRES_URL: h.config.SOURCE_POSTGRES_URL,
        SOURCE_MONGODB_URL: h.config.SOURCE_MONGODB_URL,
        LEASE_SECONDS: String(LEASE_SECONDS),
        RUN_BUDGET_MS: '4000',
        WORKER_POLL_MS: '50',
      },
    });
    let rest = '';
    this.child.stdout!.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split('\n');
      rest = lines.pop()!;
      this.logs.push(...lines.map((l) => JSON.parse(l) as LogLine));
    });
  }
  claims = (runId: string) => this.logs.filter((l) => l.msg === 'run claimed' && l.runId === runId);
  async end(signal: NodeJS.Signals) {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = once(this.child, 'exit');
    this.child.kill(signal);
    await exited;
  }
}

let h: Harness;
let operator: Session;
let batch: string;
const workers: WorkerProcess[] = [];

const startWorker = () => {
  const w = new WorkerProcess(h);
  workers.push(w);
  return w;
};
/** Polls a condition; the Jest timeout is the only deadline. */
async function when<T>(probe: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (;;) {
    const value = await probe();
    if (value !== undefined && value !== false) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
}
const detail = async (id: string): Promise<RunDetailDto> => (await operator.get(`/runs/${id}`).expect(200)).body;
const blocked = (database: string, query: string) =>
  when(async () => {
    const { rows } = await h.control.query(
      `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock' AND query LIKE $2`,
      [database, query],
    );
    return rows[0]?.pid as number | undefined;
  });
const lockSource = () => h.source.query('BEGIN; LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE');
const blockedRead = () => blocked(`${h.name}_src`, 'SELECT%"ops"."orders"%');

/** Everything a run has published, straight from the tables. */
async function published(id: string) {
  const one = async (sql: string) => (await h.control.query(sql, [id])).rows;
  const [run] = await one('SELECT state, outcome, attempt_count, lease_token, lease_until, completed_at, error_summary FROM runs WHERE id = $1');
  const results = await one('SELECT id, code, scope FROM check_results WHERE run_id = $1');
  const incidents = await one('SELECT id, check_result_id FROM incidents WHERE run_id = $1');
  const audit = await one(
    `SELECT action, count(*)::int AS n FROM audit_events
     WHERE entity_id = $1 OR entity_id IN (SELECT id FROM incidents WHERE run_id = $1) GROUP BY action ORDER BY action`,
  );
  const snapshots = (await h.control.query('SELECT count(*)::int AS n FROM schema_snapshots')).rows[0].n as number;
  return { run, results, incidents, audit: Object.fromEntries(audit.map((a) => [a.action, a.n])), snapshots };
}

async function expectUnpublished(id: string) {
  const p = await published(id);
  expect(p.run).toMatchObject({ state: 'RUNNING', attempt_count: 1, outcome: null, completed_at: null });
  expect(p.run.lease_token).not.toBeNull();
  expect([p.results, p.incidents, p.snapshots]).toEqual([[], [], 0]);
  expect(p.audit).toEqual({ RUN_REQUESTED: 1 });
}

/** The run was finished once, by `rescuer`, and only after the first lease had run out. */
async function expectRecovered(id: string, first: WorkerProcess, rescuer: WorkerProcess) {
  const p = await published(id);
  expect(p.run).toMatchObject({ state: 'COMPLETED', outcome: 'FAIL', attempt_count: 2, lease_token: null, lease_until: null, error_summary: null });
  expect(p.results).toHaveLength(13);
  expect(new Set(p.results.map((r) => `${r.code}:${r.scope}`)).size).toBe(13);
  expect(p.incidents).toHaveLength(2);
  expect(new Set(p.incidents.map((i) => i.check_result_id)).size).toBe(2);
  expect(p.audit).toEqual({ RUN_REQUESTED: 1, INCIDENT_OPENED: 2, RUN_COMPLETED: 1 });
  // One snapshot of each source and one of the MongoDB batch: a single finalization.
  expect(p.snapshots).toBe(3);

  const { rows } = await h.control.query('SELECT state, attempt, expired FROM run_history WHERE run_id = $1 ORDER BY seq', [id]);
  expect(rows).toEqual([
    { state: 'RUNNING', attempt: 1, expired: null },
    { state: 'RUNNING', attempt: 2, expired: true },
    { state: 'COMPLETED', attempt: 2, expired: false },
  ]);
  const [a, b] = [first.claims(id), rescuer.claims(id)];
  expect([a.map((l) => l.attempt), b.map((l) => l.attempt)]).toEqual([[1], [2]]);
  expect(a[0]!.workerId).not.toBe(b[0]!.workerId);
}

beforeAll(async () => {
  h = await Harness.create();
  operator = await Session.login(await h.api(), 'operator');
  batch = await h.batch('crash', referenceRows('crash', 20), referenceRows('crash', 19).map(doc));
  // Records every state or attempt change, and whether the previous lease had expired by the database clock.
  await h.control.query(`
    CREATE TABLE run_history (seq bigserial, run_id uuid, state text, attempt int, expired boolean);
    CREATE FUNCTION record_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      INSERT INTO public.run_history (run_id, state, attempt, expired) VALUES (new.id, new.state, new.attempt_count, old.lease_until < now());
      RETURN NULL; END $$;
    CREATE TRIGGER record_run AFTER UPDATE ON runs FOR EACH ROW
      WHEN (old.state IS DISTINCT FROM new.state OR old.attempt_count <> new.attempt_count) EXECUTE FUNCTION record_run();`);
});
beforeEach(() => h.control.query('DELETE FROM schema_snapshots'));
afterEach(async () => {
  await h.source.query('ROLLBACK');
  await Promise.all(workers.splice(0).map((w) => w.end('SIGKILL')));
});
afterAll(() => h.close());

test('a worker killed while reading a source is replaced by another worker after its lease expires', async () => {
  await lockSource();
  const id = await operator.run(h.datasetId, batch);
  const first = startWorker();
  await blockedRead();
  await first.end('SIGKILL');
  expect(first.child.signalCode).toBe('SIGKILL');
  await h.source.query('ROLLBACK');
  await expectUnpublished(id);

  const rescuer = startWorker();
  await when(async () => (await detail(id)).state === 'COMPLETED' || undefined);
  await expectRecovered(id, first, rescuer);
});

test('a worker killed inside the finalizing transaction leaves nothing behind', async () => {
  const id = await operator.run(h.datasetId, batch);
  const blocker: PoolClient = await h.control.connect();
  try {
    // Blocks inserts only. Check results are written before their incidents, so the transaction is half done here.
    await blocker.query('BEGIN; LOCK TABLE incidents IN EXCLUSIVE MODE');
    const first = startWorker();
    const backend = await blocked(h.name, 'INSERT INTO incidents%');
    await first.end('SIGKILL');
    await expectUnpublished(id);
    await blocker.query('ROLLBACK');
    // The orphaned backend finds its client gone and rolls back.
    await when(async () => (await h.control.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [backend])).rowCount === 0 || undefined);
    await expectUnpublished(id);

    const rescuer = startWorker();
    await when(async () => (await detail(id)).state === 'COMPLETED' || undefined);
    await expectRecovered(id, first, rescuer);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
});

test('a paused worker that wakes up after another has finished the run publishes nothing', async () => {
  await lockSource();
  const id = await operator.run(h.datasetId, batch);
  const first = startWorker();
  await blockedRead();
  first.child.kill('SIGSTOP');
  await h.source.query('ROLLBACK');
  await expectUnpublished(id);

  const rescuer = startWorker();
  await when(async () => (await detail(id)).state === 'COMPLETED' || undefined);
  await expectRecovered(id, first, rescuer);
  const before = await published(id);
  first.child.kill('SIGCONT');
  // It notices either the lost lease or its spent time budget; the fence refuses it in both cases.
  await when(() => first.logs.some((l) => l.msg.startsWith('stale lease') || l.msg === 'run released') || undefined);
  expect(first.logs.some((l) => l.msg === 'run completed')).toBe(false);
  expect(await published(id)).toEqual(before);
  await expectRecovered(id, first, rescuer);
});
