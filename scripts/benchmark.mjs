// Measures whole runs on the production image, in a disposable Compose stack with its own datasets and volumes.
// Usage: npm run benchmark -- [--runs=20] [--warmup=2] [--out=docs/benchmarks]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, loadavg, release, totalmem, type } from 'node:os';
import { createStack, until } from './lib/stack.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const RUNS = Number(args.runs ?? 20);
const WARMUP = Number(args.warmup ?? 2);
const OUT = args.out ?? 'docs/benchmarks';
if (!(RUNS >= 10 && WARMUP >= 1)) throw new Error('At least 10 measured runs and 1 warm-up run are required');
const SIZES = [10_000, 50_000, 100_000];
const CAP = 100_000;
const OVERFLOW_RUNS = 3;

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8' }).trim();
const round = (n) => Math.round(n * 10) / 10;
/** Nearest-rank percentile: always one of the measured values, never interpolated. */
const percentile = (sorted, p) => sorted[Math.ceil((p / 100) * sorted.length) - 1];
function stats(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length / 2;
  const median = Number.isInteger(mid) ? (v[mid - 1] + v[mid]) / 2 : v[Math.floor(mid)];
  return { median: round(median), p95: round(percentile(v, 95)), min: round(v[0]), max: round(v.at(-1)) };
}

// Runs inside the image, where the source databases are reachable. Every thousandth amount differs downstream.
const LOADER = `
const { MongoClient } = require('mongodb'); const { Client } = require('pg');
const { referenceRows } = require('/app/apps/api/dist/setup/fixtures.js');
const { insertPostgres, toDocument } = require('/app/apps/api/dist/setup/seed-sources.js');
(async () => {
  const pg = new Client({ connectionString: process.env.SOURCE_POSTGRES_ADMIN_URL }); await pg.connect();
  const mongo = await MongoClient.connect(process.env.SOURCE_MONGODB_ADMIN_URL);
  const orders = mongo.db(process.env.SOURCE_MONGODB_DATABASE).collection('orders');
  const counts = {};
  for (const n of ${JSON.stringify([...SIZES, CAP + 1])}) {
    const rows = referenceRows('bench-' + n, n);
    await insertPostgres(pg, rows);
    await orders.insertMany(rows.map((r, i) => toDocument((i + 1) % 1000 === 0 ? { ...r, amount_minor: r.amount_minor + 101 } : r)));
    counts[n] = [Number((await pg.query('SELECT count(*) FROM ops.orders WHERE batch_id = $1', ['bench-' + n])).rows[0].count), await orders.countDocuments({ batch_id: 'bench-' + n })];
  }
  await pg.query('VACUUM ANALYZE ops.orders');
  console.log(JSON.stringify(counts));
  await pg.end(); await mongo.close();
})().catch((e) => { console.error(e.name); process.exit(1); });`;

const stack = createStack({ project: 'dataguard-bench', port: 18081, image: 'dataguard:bench' });
const { api, compose, controlSql, step } = stack;

/** Queues all runs at once; the single worker takes them one after another, oldest first. */
async function execute(size, count) {
  const [datasetId, batchId] = controlSql(
    `SELECT d.id, b.id FROM datasets d JOIN batches b ON b.dataset_id = d.id WHERE d.code = 'bench-${size}'`,
  ).split('|');
  const ids = [];
  for (let i = 0; i < count; i++) ids.push(await stack.startRun(datasetId, batchId));
  const details = [];
  for (const id of ids) {
    details.push(await until(`run ${id}`, async () => {
      const r = await api('GET', `/runs/${id}`);
      return ['COMPLETED', 'FAILED'].includes(r.state) ? r : null;
    }, 180));
  }
  const at = {};
  for (const line of compose('logs', '--no-color', '--no-log-prefix', 'worker').split('\n')) {
    if (!line.startsWith('{')) continue;
    const { msg, runId, ts } = JSON.parse(line);
    if (msg === 'run claimed' || msg === 'run completed') (at[runId] ??= {})[msg] = Date.parse(ts);
  }
  return details.map((r) => ({
    run: r,
    executionMs: at[r.id]['run completed'] - at[r.id]['run claimed'],
    readMs: { reference: r.metrics.referenceReadMs, downstream: r.metrics.downstreamReadMs },
    latencyMs: { reference: result(r, 'CONNECTIVITY', 'REFERENCE')?.metrics.latencyMs, downstream: result(r, 'CONNECTIVITY', 'DOWNSTREAM')?.metrics.latencyMs },
    validationMs: r.results.reduce((sum, x) => sum + x.durationMs, 0),
  }));
}

/** Highest resident memory of the worker process since it started, as recorded by the kernel. */
function workerPeakMiB() {
  const script = 'for p in /proc/[0-9]*; do if tr "\\0" " " < $p/cmdline 2>/dev/null | grep -q "^node .*worker-main"; then grep VmHWM $p/status; fi; done';
  const kib = [...compose('exec', '-T', 'worker', 'sh', '-c', script).matchAll(/VmHWM:\s+(\d+) kB/g)].map((m) => Number(m[1]));
  if (kib.length !== 1) throw new Error('Could not identify the worker process');
  return round(kib[0] / 1024);
}
const freshWorker = () => compose('up', '-d', '--wait', '--no-deps', '--force-recreate', 'worker');
const result = (r, code, scope = 'CROSS_SOURCE') => r.results.find((x) => x.code === code && x.scope === scope);

function correct(r, size) {
  const amounts = result(r, 'AMOUNT_MATCH')?.metrics;
  return r.state === 'COMPLETED' && r.attemptCount === 1 && r.outcome === 'FAIL' && r.results.length === 13 &&
    r.metrics.referenceRowsRead === size && r.metrics.downstreamRowsRead === size &&
    amounts.comparable === size && amounts.mismatches === size / 1000 &&
    r.results.every((x) => x.status === (x.code === 'AMOUNT_MATCH' ? 'FAIL' : 'PASS'));
}

let code = 1;
try {
  const environment = {
    commit: git('rev-parse', 'HEAD'),
    workingTreeClean: git('status', '--porcelain') === '',
    host: { cpu: cpus()[0].model, logicalCores: cpus().length, memoryGiB: round(totalmem() / 2 ** 30), os: `${type()} ${release()} ${arch()}` },
    docker: Object.fromEntries(['ServerVersion', 'NCPU', 'KernelVersion'].map((k) => [k, docker('info', '--format', `{{.${k}}}`)])),
    otherRunningContainers: docker('ps', '-q').split('\n').filter(Boolean).length,
    loadAverage1m: round(loadavg()[0]),
  };
  environment.docker.memoryGiB = round(Number(docker('info', '--format', '{{.MemTotal}}')) / 2 ** 30);

  step('build image and start on fresh volumes');
  compose('build', '--quiet', 'api');
  compose('up', '-d', '--wait');
  compose('--profile', 'setup', 'run', '--rm', 'seed');
  environment.runtime = {
    node: compose('exec', '-T', 'worker', 'node', '-v').trim(),
    postgres: stack.sourceSql('SHOW server_version'),
    postgresSharedBuffers: stack.sourceSql('SHOW shared_buffers'),
    mongodb: compose('exec', '-T', 'source-mongodb', 'mongod', '--version').match(/v([\d.]+)/)[1],
    mongodbCacheGB: 0.5,
    workers: 1,
    containerLimits: 'none',
  };

  step('load benchmark datasets');
  const loaded = JSON.parse(stack.composeWithInput(LOADER, '--profile', 'setup', 'run', '--rm', '-T', 'seed', 'node', '-').trim().split('\n').at(-1));
  for (const n of [...SIZES, CAP + 1]) {
    if (loaded[n].some((c) => c !== n)) throw new Error(`Dataset bench-${n} was not loaded completely`);
    controlSql(`WITH d AS (INSERT INTO datasets (code, display_name, reference_source_id, downstream_source_id, mappings, max_rows, freshness_hours)
        SELECT 'bench-${n}', 'Benchmark ${n}', reference_source_id, downstream_source_id, mappings, ${CAP}, freshness_hours FROM datasets WHERE code NOT LIKE 'bench-%' RETURNING id)
      INSERT INTO batches (dataset_id, batch_code, as_of, expected_count) SELECT d.id, 'bench-${n}', (SELECT max(as_of) FROM batches), ${n} FROM d`);
  }
  await stack.signIn();

  const sizes = [];
  for (const size of SIZES) {
    freshWorker();
    const all = await execute(size, WARMUP + RUNS);
    const measured = all.slice(WARMUP);
    const errors = all.filter((m) => !correct(m.run, size)).length;
    sizes.push({
      recordsPerSource: size,
      recordsProcessedPerRun: measured[0].run.metrics.referenceRowsRead + measured[0].run.metrics.downstreamRowsRead,
      warmupRuns: WARMUP,
      measuredRuns: measured.length,
      executionMs: stats(measured.map((m) => m.executionMs)),
      databaseReadMs: { postgres: stats(measured.map((m) => m.readMs.reference)), mongodb: stats(measured.map((m) => m.readMs.downstream)) },
      connectivityLatencyMs: { postgres: stats(measured.map((m) => m.latencyMs.reference)), mongodb: stats(measured.map((m) => m.latencyMs.downstream)) },
      validationMs: stats(measured.map((m) => m.validationMs)),
      workerPeakMemoryMiB: workerPeakMiB(),
      errors,
      samples: measured.map((m) => ({
        executionMs: m.executionMs,
        postgresReadMs: m.readMs.reference,
        mongodbReadMs: m.readMs.downstream,
        postgresLatencyMs: m.latencyMs.reference,
        mongodbLatencyMs: m.latencyMs.downstream,
        validationMs: Math.round(m.validationMs * 1000) / 1000,
      })),
    });
    step(`${size} records per source: median ${sizes.at(-1).executionMs.median} ms, ${errors} errors`);
  }

  freshWorker();
  const over = await execute(CAP + 1, OVERFLOW_RUNS);
  const refused = over.every(({ run }) =>
    run.state === 'COMPLETED' && run.outcome === 'INCONCLUSIVE' && run.incidents.length === 0 &&
    run.metrics.referenceRowsRead === CAP && run.metrics.downstreamRowsRead === CAP &&
    ['ROW_COUNT', 'KEY_COVERAGE', 'AMOUNT_MATCH'].every((c) => result(run, c).status === 'INCONCLUSIVE') &&
    ['REFERENCE', 'DOWNSTREAM'].every((s) => result(run, 'SCHEMA_CONTRACT', s).metrics.batchCoverage === 'PARTIAL'));
  const boundary = {
    atCap: { recordsPerSource: CAP, runs: RUNS + WARMUP, fullyCompared: sizes.at(-1).errors === 0 },
    overCap: { recordsPerSource: CAP + 1, runs: OVERFLOW_RUNS, refusedAsInconclusive: refused, executionMs: over.map((m) => m.executionMs) },
  };
  step(`cap + 1 refused: ${refused}`);

  const report = { finishedAt: new Date().toISOString(), environment, sizes, boundary };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/results.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(`${OUT}/REPORT.md`, markdown(report));
  if (sizes.some((s) => s.errors) || !refused) throw new Error('Some runs did not produce the expected results; see results.json');
  code = 0;
} catch (e) {
  console.error(e.message);
} finally {
  stack.destroy();
}
step(code === 0 ? `benchmark finished; results in ${OUT}` : 'benchmark failed');
process.exit(code);

function markdown({ finishedAt, environment: e, sizes, boundary }) {
  const n = (x) => x.toLocaleString('en-US');
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const spread = (s) => `${n(s.median)} / ${n(s.p95)}`;
  return `# Benchmark

Local measurements on one machine, written by \`npm run benchmark\`. They do not predict performance on other hardware, over a network, or under concurrent load. Raw data: [results.json](results.json).

${row(['Records per source', 'Read per run', 'Runs', 'Median', 'P95', 'Min', 'Max', 'Errors'])}
|---:|---:|---:|---:|---:|---:|---:|---:|
${sizes.map((s) => row([n(s.recordsPerSource), n(s.recordsProcessedPerRun), s.measuredRuns, `${n(s.executionMs.median)} ms`, `${n(s.executionMs.p95)} ms`, `${n(s.executionMs.min)} ms`, `${n(s.executionMs.max)} ms`, s.errors])).join('\n')}

Where the time goes (median / P95, ms), and memory:

${row(['Records per source', 'PostgreSQL read', 'MongoDB read', 'PostgreSQL ping', 'MongoDB ping', 'Rule evaluation', 'Worker peak memory'])}
|---:|---:|---:|---:|---:|---:|---:|
${sizes.map((s) => row([n(s.recordsPerSource), spread(s.databaseReadMs.postgres), spread(s.databaseReadMs.mongodb), spread(s.connectivityLatencyMs.postgres), spread(s.connectivityLatencyMs.mongodb), spread(s.validationMs), `${n(s.workerPeakMemoryMiB)} MiB`])).join('\n')}

## Row cap
- **${n(boundary.atCap.recordsPerSource)} per source:** ${boundary.atCap.fullyCompared ? 'every row was compared' : 'NOT fully compared'} in all ${boundary.atCap.runs} runs.
- **${n(boundary.overCap.recordsPerSource)} per source:** ${boundary.overCap.refusedAsInconclusive ? 'reported as INCONCLUSIVE, with no comparison and no incident,' : 'NOT handled as expected'} in all ${boundary.overCap.runs} runs.

## Method
- Production image, one worker, in a separate Compose project with fresh volumes, removed afterwards. Each size has its own dataset and batch, and a newly started worker.
- ${sizes[0].warmupRuns} warm-up runs per size are left out of the timings but count towards errors and peak memory.
- **Execution** runs from claim to committed results, from the worker's log timestamps. Time spent queued is excluded.
- **Read** covers fetching and converting one batch. Both sources are read at the same time in one process, so the two figures overlap and must not be added.
- **Ping** is the round trip of the connectivity probe before each read, stored to 0.1 ms.
- **Rule evaluation** is the sum of the 13 check durations stored with the results, measured on the monotonic clock. It contains no source access. Reports before 2026-12-26 added the ping latencies to this figure, so the two are not comparable.
- The remainder of the execution time is schema discovery, waiting between steps and writing the results; it is not measured separately.
- **Peak memory** is the worker process's highest resident size (VmHWM). Databases are not included.
- **P95** is the nearest-rank value of ${sizes[0].measuredRuns} runs.
- An error is any run that failed, retried or gave a wrong result. Every thousandth amount differs, so each run has a known answer.

## Environment
- ${e.host.cpu}, ${e.host.logicalCores} cores, ${e.host.memoryGiB} GiB; ${e.host.os}
- Docker ${e.docker.ServerVersion} with ${e.docker.NCPU} CPUs and ${e.docker.memoryGiB} GiB; no container limits
- Node ${e.runtime.node}, PostgreSQL ${e.runtime.postgres} (shared_buffers ${e.runtime.postgresSharedBuffers}), MongoDB ${e.runtime.mongodb} (cache ${e.runtime.mongodbCacheGB} GB)
- ${e.otherRunningContainers} other containers were running; load average at the start was ${e.loadAverage1m}
- Commit \`${e.commit}\`${e.workingTreeClean ? '' : ' with uncommitted changes'}, ${finishedAt}
`;
}
