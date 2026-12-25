// Full-stack gate: builds the real images, starts a disposable Compose project on fresh volumes, runs the browser
// suite, then checks restart persistence, worker crash recovery and port exposure. Removes only what it created.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const project = 'dataguard-e2e';
const port = process.env.E2E_PORT ?? '18080';
const base = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'dataguard-e2e-'));
const envFile = join(dir, 'env');
execFileSync(process.execPath, ['scripts/init-env.mjs', envFile], { stdio: 'ignore' });
const secrets = Object.fromEntries(
  readFileSync(envFile, 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const env = {
  ...process.env, ...secrets, APP_PORT: port, PUBLIC_ORIGIN: base, DEMO_MODE: 'true', DATAGUARD_IMAGE: 'dataguard:e2e', E2E_BASE_URL: base,
};
const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '--env-file', envFile, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = Date.now();
const step = (name) => console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${name}`);
function assert(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}

let cookie = '';
async function api(method, path, body, headers = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
  if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}`);
  return res.status === 204 ? null : res.json();
}
const signIn = () => api('POST', '/auth/login', { email: secrets.SEED_OPERATOR_EMAIL, password: secrets.SEED_OPERATOR_PASSWORD });
async function startRun(batchCode) {
  const dataset = (await api('GET', '/datasets')).items[0];
  const batch = (await api('GET', `/datasets/${dataset.id}/batches`)).items.find((b) => b.batchCode === batchCode);
  return (await api('POST', '/runs', { datasetId: dataset.id, batchId: batch.id }, { 'Idempotency-Key': crypto.randomUUID() })).id;
}
async function until(what, probe, seconds = 40) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    const value = await probe().catch(() => null);
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const finished = (id) => until(`run ${id}`, async () => {
  const r = await api('GET', `/runs/${id}`);
  return ['COMPLETED', 'FAILED'].includes(r.state) ? r : null;
});

let code = 1;
try {
  if (compose('ps', '-aq').trim()) throw new Error(`Compose project ${project} already exists; remove it before verifying`);
  step('build image and start on fresh volumes');
  compose('build', '--quiet', 'api');
  compose('up', '-d', '--wait');
  step('seed twice');
  assert(compose('--profile', 'setup', 'run', '--rm', 'seed').includes('(written)'), 'first seed writes the fixtures');
  assert(!compose('--profile', 'setup', 'run', '--rm', 'seed').includes('(written)'), 'second seed changes nothing');

  step('browser suite');
  const e2e = spawnSync('npx', ['playwright', 'test'], { env, stdio: 'inherit' });
  assert(e2e.status === 0, 'browser suite passed');

  step('port exposure');
  const published = compose('ps', '--format', '{{.Service}} {{.Publishers}}').split('\n').filter((l) => /127\.0\.0\.1|0\.0\.0\.0|\[::\]/.test(l));
  assert(published.length === 1 && published[0].startsWith('api ') && !/0\.0\.0\.0/.test(published[0]), 'only the API is published, on loopback');

  step('worker crash recovery');
  await signIn();
  const queued = [];
  compose('kill', '-s', 'KILL', 'worker');
  queued.push(await startRun('demo-affected'));
  await sleep(1500);
  assert((await api('GET', `/runs/${queued[0]}`)).state === 'QUEUED', 'a run requested while the worker is down stays queued');
  compose('up', '-d', '--wait', '--no-deps', 'worker');
  const recovered = await finished(queued[0]);
  assert(recovered.state === 'COMPLETED' && recovered.outcome === 'FAIL' && recovered.results.length === 13, 'the restarted worker completes it');

  step('worker killed in the middle of a run');
  const sql = (service, user, db, text) => ['exec', '-T', service, 'psql', '-qAt', '-U', user, '-d', db, '-c', text];
  const lock = spawn('docker', ['compose', '-p', project, '--env-file', envFile,
    ...sql('source-postgres', 'source_admin', 'retail', 'BEGIN; LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(30)')], { env, stdio: 'ignore' });
  const locks = () => compose(...sql('source-postgres', 'source_admin', 'retail', "SELECT count(*) FROM pg_locks WHERE mode = 'AccessExclusiveLock' AND granted AND relation = 'ops.orders'::regclass")).trim();
  await until('the source lock', async () => locks() === '1');
  const interrupted = await startRun('demo-affected');
  await until('the run to start', async () => (await api('GET', `/runs/${interrupted}`)).state === 'RUNNING');
  compose('kill', '-s', 'KILL', 'worker');
  const midRun = await api('GET', `/runs/${interrupted}`);
  assert(midRun.state === 'RUNNING' && midRun.results.length === 0, 'the killed worker leaves a RUNNING run with nothing published');
  compose(...sql('source-postgres', 'source_admin', 'retail', "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid()"));
  lock.kill();
  // Stands in for waiting out the 120 s lease.
  compose(...sql('control-db', 'dataguard_owner', 'dataguard', `UPDATE runs SET lease_until = now() WHERE id = '${interrupted}'`));
  compose('up', '-d', '--wait', '--no-deps', 'worker');
  const resumed = await finished(interrupted);
  assert(resumed.outcome === 'FAIL' && resumed.attemptCount === 2 && resumed.results.length === 13 && resumed.incidents.length === 4, 'after lease expiry another worker completes it once, on attempt 2');

  step('source outage');
  compose('stop', 'source-mongodb');
  const outage = await finished(await startRun('demo-affected'));
  assert(outage.state === 'COMPLETED' && outage.outcome === 'ERROR', 'an unavailable source gives a completed run with outcome ERROR');
  assert(outage.incidents.length === 1 && outage.incidents[0].severity === 'CRITICAL', 'and exactly one critical incident');

  step('full restart');
  const before = await api('GET', '/runs?pageSize=100');
  compose('down');
  compose('up', '-d', '--wait');
  // The synchronous commands block the event loop; let fetch notice that its pooled sockets were closed.
  await sleep(100);
  await signIn();
  const after = await api('GET', '/runs?pageSize=100');
  assert(after.total === before.total && after.items[0].id === before.items[0].id, `all ${before.total} runs survive removing and recreating every container`);
  assert((await finished(await startRun('demo-healthy'))).outcome === 'PASS', 'a new healthy run passes after the restart');

  step('log hygiene');
  const logs = compose('logs', '--no-color', 'api', 'worker', 'migrate');
  const leaked = Object.entries(secrets).filter(([k, v]) => /PASSWORD|SECRET/.test(k) && logs.includes(v)).map(([k]) => k);
  assert(leaked.length === 0, 'no configured secret appears in application logs');
  code = 0;
} catch (e) {
  console.error(e.message, e.cause?.code ?? '');
  try {
    console.error(compose('logs', '--no-color', '--tail', '30', 'api', 'worker', 'migrate'));
  } catch {
    // The project may not have started.
  }
} finally {
  if (!process.env.E2E_KEEP) {
    step('remove the disposable project');
    spawnSync('docker', ['compose', '-p', project, '--env-file', envFile, '--profile', 'setup', 'down', '-v'], { env, stdio: 'ignore' });
  }
  rmSync(dir, { recursive: true, force: true });
}
step(code === 0 ? 'stack verification passed' : 'stack verification failed');
process.exit(code);
