// Full-stack gate: builds the real images, starts a disposable Compose project on fresh volumes, runs the browser
// suite, then checks restart persistence, worker crash recovery and port exposure. Removes only what it created.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createStack, sleep, until } from './lib/stack.mjs';

const stack = createStack({ project: 'dataguard-e2e', port: process.env.E2E_PORT ?? '18080', image: 'dataguard:e2e' });
const { api, compose, controlSql, secrets, signIn, sourceSql, step } = stack;
const env = { ...stack.env, E2E_BASE_URL: stack.base };
function assert(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}

async function startRun(batchCode) {
  const dataset = (await api('GET', '/datasets')).items[0];
  const batch = (await api('GET', `/datasets/${dataset.id}/batches`)).items.find((b) => b.batchCode === batchCode);
  return stack.startRun(dataset.id, batch.id);
}
const finished = (id) => until(`run ${id}`, async () => {
  const r = await api('GET', `/runs/${id}`);
  return ['COMPLETED', 'FAILED'].includes(r.state) ? r : null;
});

let code = 1;
try {
  step('build image');
  compose('build', '--quiet', 'api');
  step('image contents');
  // `dev` marks packages reachable only through development dependencies. `devOptional` ones, here type declarations,
  // are also optional peers of production packages, so the production audit covers them.
  const devOnly = Object.entries(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages).filter(([, p]) => p.dev).map(([path]) => path);
  const inspect = `const {existsSync}=require('fs'),{execSync}=require('child_process');
    const dev=JSON.parse(require('fs').readFileSync(0,'utf8')).filter((p)=>existsSync('/app/'+p));
    const other=execSync("find / -xdev -type d -name node_modules -not -path '/app/*' -prune",{encoding:'utf8'}).split('\\n').filter(Boolean);
    console.log(JSON.stringify({dev,other}))`;
  const found = JSON.parse(
    spawnSync('docker', ['run', '--rm', '-i', '--network', 'none', '--user', 'root', 'dataguard:e2e', 'node', '-e', inspect], { input: JSON.stringify(devOnly), encoding: 'utf8' }).stdout,
  );
  assert(devOnly.length > 100 && found.dev.length === 0, `none of the ${devOnly.length} development-only packages is in the image`);
  assert(found.other.length === 0, 'the image has no other Node packages, such as the npm bundled with the base image');

  step('start on fresh volumes');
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
  const lock = spawn('docker', [...stack.prefix, ...stack.psql.source, 'BEGIN; LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(30)'], { env, stdio: 'ignore' });
  const locks = () => sourceSql("SELECT count(*) FROM pg_locks WHERE mode = 'AccessExclusiveLock' AND granted AND relation = 'ops.orders'::regclass");
  await until('the source lock', async () => locks() === '1');
  const interrupted = await startRun('demo-affected');
  await until('the run to start', async () => (await api('GET', `/runs/${interrupted}`)).state === 'RUNNING');
  compose('kill', '-s', 'KILL', 'worker');
  const midRun = await api('GET', `/runs/${interrupted}`);
  assert(midRun.state === 'RUNNING' && midRun.results.length === 0, 'the killed worker leaves a RUNNING run with nothing published');
  sourceSql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid()");
  lock.kill();
  // Stands in for waiting out the 120 s lease; tests/integration/crash.test.ts waits for a real, shorter one.
  controlSql(`UPDATE runs SET lease_until = now() WHERE id = '${interrupted}'`);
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
  if (process.env.E2E_KEEP) stack.discardSecrets();
  else {
    step('remove the disposable project');
    stack.destroy();
  }
}
step(code === 0 ? 'stack verification passed' : 'stack verification failed');
process.exit(code);
