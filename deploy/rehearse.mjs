// Run from the DataGuard repository root with Node 22+. Fresh, isolated local HTTPS rehearsal.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
import { parseEnv } from 'node:util';

const project = 'dg-local-' + randomBytes(8).toString('hex');
const dir = mkdtempSync(join(tmpdir(), project));
const file = join(dir, 'secrets');
const origin = 'https://localhost:18443';
const env = { ...process.env, DG_SITE: 'localhost:18443', AI_MODE: 'off', DATAGUARD_IMAGE: project + ':test' };
const dc = (...args) => execFileSync('docker', ['compose', '-p', project, '--env-file', file,
  '-f', 'compose.yaml', '-f', 'deploy/compose.https.yaml', ...args],
{ env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16777216 });
let ca, cookie = '', headers = {}, started = false;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const checks = [];
function pass(label) { checks.push(label); console.log('PASS', label); }
function call(path, body, expected = [200], source = origin) {
  return new Promise((resolve, reject) => {
    const req = request(origin + path, { ca, family: 4, rejectUnauthorized: true,
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: source, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      signal: globalThis.AbortSignal.timeout(8000) }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('error', reject);
      headers = res.headers;
      res.on('end', () => {
        try {
          assert(expected.includes(res.statusCode), path + ' HTTP ' + res.statusCode);
          const value = res.headers['set-cookie']?.find(c => c.startsWith('dg_session='));
          if (value) {
            for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax']) assert(value.toLowerCase().includes(flag.toLowerCase()), 'Cookie missing ' + flag);
            cookie = value.split(';')[0];
          }
          resolve(data ? JSON.parse(data) : {});
        } catch { reject(new Error('Invalid response, status or cookie at ' + path + ' (HTTP ' + res.statusCode + ')')); }
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const api = (p, ...args) => call('/api/v1' + p, ...args);
async function waitFor(task, name) {
  const end = Date.now() + 90000;
  while (Date.now() < end) {
    const out = await task();
    if (out) return out;
    await delay(500);
  }
  throw new Error('Timed out waiting for ' + name);
}
try {
  const context = execFileSync('docker', ['context','inspect','--format','{{.Endpoints.docker.Host}}'], { encoding:'utf8' }).trim();
  assert(context.startsWith('unix://') && (!env.DOCKER_HOST || env.DOCKER_HOST.startsWith('unix://')), 'Local Docker context required');
  execFileSync(process.execPath, ['scripts/init-env.mjs', file], {stdio:'ignore'});
  const credentials = parseEnv(readFileSync(file,'utf8'));
  Object.assign(env, credentials, {AI_MODE:'off',DG_SITE:'localhost:18443',DATAGUARD_IMAGE:project+':test'});
  const cfg = JSON.parse(dc('config','--format','json'));
  for (const [name, svc] of Object.entries(cfg.services)) {
    if (name !== 'proxy') assert(!svc.ports?.length, name + ' publishes a port');
    assert(!svc.container_name, 'Fixed container name in ' + name);
  }
  for (const volume of Object.values(cfg.volumes)) assert(!volume.external && volume.name.startsWith(project+'_'));
  const ports = cfg.services.proxy.ports;
  assert(ports.length === 1 && ports[0].host_ip === '127.0.0.1' && String(ports[0].published) === '18443');
  assert(cfg.services.api.environment.PUBLIC_ORIGIN === origin);
  pass('Isolated volumes and loopback-only proxy');
  const privileged = Object.entries(credentials).filter(([k]) => /OWNER|_ADMIN_PASSWORD|^SEED_.*PASSWORD/.test(k)).map(([, v]) => v);
  assert(privileged.length === 6, 'Unexpected credential set');
  for (const name of ['api', 'worker', 'proxy']) {
    const given = JSON.stringify(cfg.services[name].environment);
    assert(!privileged.some(v => given.includes(v)), name + ' receives a setup credential');
  }
  assert(!('AI_API_KEY' in cfg.services.worker.environment) && !('JWT_SECRET' in cfg.services.worker.environment), 'Worker receives an API secret');
  pass('Runtime services receive no setup credential');
  started = true;
  dc('build','--quiet','api');
  dc('up','-d','--no-build','--wait');
  dc('--profile','setup','run','--rm','seed');
  await waitFor(async () => {
    try {
      ca = dc('exec','-T','proxy','cat','/data/caddy/pki/authorities/local/root.crt');
      return (await call('/health/ready')).status === 'ready';
    } catch { return false; }
  },'local TLS readiness');
  pass('Verified HTTPS via temporary local CA');
  assert(/max-age=\d{7,}/.test(headers['strict-transport-security'] ?? '') && /default-src 'self'/.test(headers['content-security-policy'] ?? ''), 'Missing security headers');
  pass('HSTS and content security policy through the proxy');
  await api('/auth/login',{ email:credentials.SEED_OPERATOR_EMAIL, password:credentials.SEED_OPERATOR_PASSWORD });
  assert(cookie && (await api('/auth/me')).user.role === 'OPERATOR');
  pass('Operator login and secure cookie');
  const d = (await api('/datasets')).items.find(x=>x.code==='retail-orders');
  assert(d,'Missing retail dataset');
  const batches = (await api('/datasets/'+d.id+'/batches')).items;
  const ids = [];
  let incidents = [];
  let payload;
  for (const name of ['demo-healthy','demo-affected']) {
    payload = {datasetId:d.id, batchId:batches.find(x=>x.batchCode===name).id};
    const {id} = await api('/runs',payload,[200,201,202]);
    ids.push(id);
    const r = await waitFor(async () => {
      const item = await api('/runs/'+id);
      assert(item.state !== 'FAILED','Run execution failed');
      return item.state === 'COMPLETED' && item;
    },name);
    const ok = name === 'demo-healthy';
    assert.equal(r.outcome,ok?'PASS':'FAIL');
    assert.equal(r.results.length,13);
    assert.equal(r.incidents.length,ok?0:4);
    const metric = code => r.results.find(x=>x.code===code).metrics;
    assert.equal(metric('KEY_COVERAGE').missing,ok?0:30);
    assert.equal(metric('AMOUNT_MATCH').mismatches,ok?0:12);
    assert.equal(metric('AMOUNT_MATCH').comparable,ok?10000:9965);
    incidents = r.incidents;
    pass(name+' reconciliation');
  }
  const incident = incidents[0].id;
  const note = 'Rehearsal note ' + randomUUID();
  await api('/incidents/'+incident+'/acknowledge',{});
  const proposal = await api('/incidents/'+incident+'/investigations',{},[201]);
  assert(proposal.ai.mode === 'off' && proposal.investigation.origin === 'DETERMINISTIC' && proposal.investigation.aiOutcome === 'OFF');
  const plan = '/investigations/'+proposal.investigation.id;
  await api(plan+'/execute',{},[409]);
  await api(plan+'/approve',{});
  assert.equal((await api(plan+'/execute',{})).state,'EXECUTED');
  await api('/incidents/'+incident+'/resolve',{note});
  pass('Operator incident and approved diagnostic, AI off');
  cookie = '';
  await api('/auth/demo',{},[403],'https://invalid.example');
  await api('/auth/demo',{});
  assert(cookie && (await api('/auth/me')).user.role === 'VIEWER');
  await api('/runs',payload,[403]);
  await api('/incidents/'+incident+'/investigations',{},[403]);
  await api(plan+'/execute',{},[403]);
  pass('Origin rejection and demo viewer write denial');
  const seen = await api('/incidents/'+incident);
  const audit = await api('/audit?pageSize=100');
  assert(seen.status === 'RESOLVED' && seen.resolvedAt && !seen.resolvedBy && !seen.acknowledgedBy && !seen.resolutionNote);
  assert(audit.items.length > 5 && audit.items.every(e => e.actor === null && e.requestId === null));
  assert(!JSON.stringify([seen, audit, await api('/dashboard'), await api('/sources')]).match(new RegExp([note, credentials.SEED_OPERATOR_EMAIL, credentials.SEED_ADMIN_EMAIL].join('|'))));
  pass('Demo viewer sees no staff identity, note or trace id');
  // Recreates every container, databases included; only the named volumes carry over.
  dc('--profile','setup','down');
  dc('up','-d','--no-build','--wait');
  await waitFor(async()=>{try{return (await call('/health/ready')).status==='ready';}catch{return false;}},'restart');
  for (const id of ids) assert.equal((await api('/runs/'+id)).state,'COMPLETED');
  assert.equal((await api('/incidents/'+incident)).status,'RESOLVED');
  pass('Viewer can read both persisted runs after recreating all containers');
  mkdirSync('reports',{recursive:true});
  writeFileSync('reports/https.json', JSON.stringify({commit:git('rev-parse','HEAD'),clean:!git('status','--porcelain'),finishedAt:new Date(),checks},null,2));
} catch (e) {
  console.error('Rehearsal failed:', e.message.split('\n')[0].slice(0,180));
  process.exitCode=1;
} finally {
  try {
    if(started) {
      dc('--profile','setup','down','-v','--remove-orphans');
      execFileSync('docker',['image','rm',env.DATAGUARD_IMAGE],{stdio:'ignore'});
    }
  }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
