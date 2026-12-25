// A disposable copy of the production Compose stack: own project, volumes, passwords, port and image tag.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(what, probe, seconds = 40) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    const value = await probe().catch(() => null);
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function createStack({ project, port, image }) {
  const base = `http://localhost:${port}`;
  const dir = mkdtempSync(join(tmpdir(), `${project}-`));
  const envFile = join(dir, 'env');
  execFileSync(process.execPath, ['scripts/init-env.mjs', envFile], { stdio: 'ignore' });
  const secrets = Object.fromEntries(
    readFileSync(envFile, 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  const env = { ...process.env, ...secrets, APP_PORT: String(port), PUBLIC_ORIGIN: base, DEMO_MODE: 'true', DATAGUARD_IMAGE: image };
  const prefix = ['compose', '-p', project, '--env-file', envFile];
  const run = (args, input) =>
    execFileSync('docker', [...prefix, ...args], { env, input, encoding: 'utf8', maxBuffer: 64 << 20, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'] });
  const compose = (...args) => run(args);
  if (compose('ps', '-aq').trim()) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`Compose project ${project} already exists; remove it first`);
  }

  const started = Date.now();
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
  const psql = {
    control: ['exec', '-T', 'control-db', 'psql', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'dataguard_owner', '-d', 'dataguard', '-c'],
    source: ['exec', '-T', 'source-postgres', 'psql', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'source_admin', '-d', 'retail', '-c'],
  };
  return {
    base, env, envFile, secrets, prefix, compose, api, psql,
    composeWithInput: (input, ...args) => run(args, input),
    controlSql: (text) => compose(...psql.control, text).trim(),
    sourceSql: (text) => compose(...psql.source, text).trim(),
    step: (name) => console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${name}`),
    signIn: () => api('POST', '/auth/login', { email: secrets.SEED_OPERATOR_EMAIL, password: secrets.SEED_OPERATOR_PASSWORD }),
    startRun: async (datasetId, batchId) =>
      (await api('POST', '/runs', { datasetId, batchId }, { 'Idempotency-Key': crypto.randomUUID() })).id,
    /** Removes the containers and volumes of this project only. */
    destroy() {
      spawnSync('docker', [...prefix, '--profile', 'setup', 'down', '-v'], { env, stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    },
    discardSecrets: () => rmSync(dir, { recursive: true, force: true }),
  };
}
