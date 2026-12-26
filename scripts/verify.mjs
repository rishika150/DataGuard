// Runs every local gate and records what actually ran. CI runs gates sequentially; any failure fails the run.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { jestFailures, safeTail } from './lib/diagnostics.mjs';

const results = [];
const failures = [];
// Hosted runners have few cores. Overlapping gates starve the timing tests, so CI runs one gate at a time.
const onActions = process.env.GITHUB_ACTIONS === 'true';
const jestReport = (name) => `reports/${name}-jest.json`;
const jest = (name) => `npm run test:${name} -- --json --outputFile=${jestReport(name)}`;

/** Prints which tests failed and where. Returns false if Jest left no report, for example when its setup failed. */
function showFailures(name) {
  try {
    const failed = jestFailures(JSON.parse(readFileSync(jestReport(name), 'utf8')));
    for (const f of failed) console.log(`  FAILED  ${f.at}  ${f.kind}  ${f.test ?? ''}`);
    failures.push(...failed.map((f) => ({ gate: name, ...f })));
    return failed.length > 0;
  } catch {
    return false;
  }
}
mkdirSync('reports', { recursive: true });
function gate(name, command, extraEnv = {}) {
  rmSync(jestReport(name), { force: true });
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, env: { ...process.env, FORCE_COLOR: '0', ...extraEnv } });
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (output += d));
    child.on('close', (code) => {
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      writeFileSync(`reports/${name}.log`, output);
      results.push({ name, command, exitCode: code, seconds });
      console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name} (${seconds}s, exit ${code})`);
      if (code !== 0) {
        const listed = showFailures(name);
        // Test output holds request logs and assertion values. CI logs get the list of failed tests instead.
        if (!(listed && onActions)) console.log(safeTail(output));
      }
      rmSync(jestReport(name), { force: true });
      resolve(code === 0);
    });
  });
}
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' }).stdout.trim();
const testDbs = 'docker compose -p dataguard-test -f compose.test.yaml';
const wasRunning = spawnSync(`${testDbs} ps -q`, { shell: true, encoding: 'utf8' }).stdout.trim() !== '';

let ok = await gate('build', 'npm run build');
if (ok) {
  const tasks = [
    () => gate('typecheck', 'npm run typecheck'),
    () => gate('lint', 'npm run lint'),
    () => gate('unit', jest('unit')),
    () => gate('openapi', 'node apps/api/dist/openapi-main.js reports/openapi.json && diff openapi.json reports/openapi.json'),
    () => gate('audit-production', 'npm audit --omit=dev --audit-level=moderate'),
    () => gate('integration', `npm run test:db:up && ${jest('integration')}`, onActions ? { INTEGRATION_WORKERS: '2' } : {}),
    () => gate('stack', 'npm run verify:stack'),
  ];
  const stage = [];
  if (onActions) {
    for (const run of tasks) stage.push(await run());
  } else {
    stage.push(...await Promise.all(tasks.map(run => run())));
  }
  ok = stage.every(Boolean);
}
if (!wasRunning) spawnSync(`${testDbs} down -v`, { shell: true });
const report = {
  finishedAt: new Date().toISOString(),
  commit: git('rev-parse', 'HEAD'),
  workingTreeClean: git('status', '--porcelain') === '',
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  version: JSON.parse(readFileSync('package.json', 'utf8')).version,
  passed: ok,
  results,
  failures,
};
writeFileSync('reports/verify.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${ok ? 'All gates passed' : 'Verification failed'} at ${report.commit}${report.workingTreeClean ? '' : ' (uncommitted changes)'}`);
process.exit(ok ? 0 : 1);
