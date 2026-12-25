// Runs every local gate and records what actually ran. Independent gates run concurrently; any failure fails the run.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const results = [];
mkdirSync('reports', { recursive: true });
function gate(name, command) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, env: { ...process.env, FORCE_COLOR: '0' } });
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (output += d));
    child.on('close', (code) => {
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      writeFileSync(`reports/${name}.log`, output);
      results.push({ name, command, exitCode: code, seconds });
      console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name} (${seconds}s, exit ${code})`);
      if (code !== 0) console.log(output.split('\n').slice(-60).join('\n'));
      resolve(code === 0);
    });
  });
}
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' }).stdout.trim();
const testDbs = 'docker compose -p dataguard-test -f compose.test.yaml';
const wasRunning = spawnSync(`${testDbs} ps -q`, { shell: true, encoding: 'utf8' }).stdout.trim() !== '';

let ok = await gate('build', 'npm run build');
if (ok) {
  const stage = await Promise.all([
    gate('typecheck', 'npm run typecheck'),
    gate('lint', 'npm run lint'),
    gate('unit', 'npm run test:unit'),
    gate('openapi', 'node apps/api/dist/openapi-main.js reports/openapi.json && diff openapi.json reports/openapi.json'),
    gate('audit-production', 'npm audit --omit=dev --audit-level=moderate'),
    gate('integration', 'npm run test:db:up && npm run test:integration'),
    gate('stack', 'npm run verify:stack'),
  ]);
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
};
writeFileSync('reports/verify.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${ok ? 'All gates passed' : 'Verification failed'} at ${report.commit}${report.workingTreeClean ? '' : ' (uncommitted changes)'}`);
process.exit(ok ? 0 : 1);
