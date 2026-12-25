// Prepares template databases once; suites then clone them and can run in parallel without sharing state.
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { Client } = require('pg');

const PG = 'postgres://test_admin:test-only-password@127.0.0.1:55432';
const MONGO = 'mongodb://test_admin:test-only-password@127.0.0.1:57017/?authSource=admin';
const dist = resolve(__dirname, '../../apps/api/dist');

module.exports = async () => {
  const c = new Client({ connectionString: `${PG}/postgres`, connectionTimeoutMillis: 3000 });
  await c.connect().catch(() => {
    throw new Error('Test databases are not running; start them with: npm run test:db:up');
  });
  const { rows } = await c.query(`SELECT datname FROM pg_database WHERE datname LIKE 'dgt\\_%'`);
  for (const r of rows) await c.query(`DROP DATABASE "${r.datname}" WITH (FORCE)`);
  await c.query('CREATE DATABASE dgt_control_template');
  await c.query('CREATE DATABASE dgt_source_template');
  await c.query('CREATE DATABASE dgt_golden');
  await c.end();
  const env = {
    ...process.env,
    CONTROL_ADMIN_DATABASE_URL: `${PG}/dgt_control_template`,
    CONTROL_APP_PASSWORD: 'test-app-password',
    SEED_ADMIN_EMAIL: 'admin@test.local',
    SEED_ADMIN_PASSWORD: 'test-admin-password',
    SEED_OPERATOR_EMAIL: 'operator@test.local',
    SEED_OPERATOR_PASSWORD: 'test-operator-password',
    SEED_VIEWER_EMAIL: 'viewer@test.local',
    SEED_VIEWER_PASSWORD: 'test-viewer-password',
  };
  const migrate = () => execFileSync(process.execPath, [`${dist}/setup/migrate-main.js`], { env, encoding: 'utf8' });
  migrate();
  if (!migrate().includes('migrations applied: 0')) throw new Error('Repeating the migration step was not a no-op');
  const { preparePostgres, prepareMongo, seedGolden } = require(`${dist}/setup/seed-sources.js`);
  await preparePostgres(`${PG}/dgt_source_template`, 'test-reader-password');
  await preparePostgres(`${PG}/dgt_golden`, 'test-reader-password');
  await prepareMongo(MONGO, 'dgt_golden', 'test-reader-password');
  await seedGolden(`${PG}/dgt_golden`, MONGO, 'dgt_golden');
  const again = await seedGolden(`${PG}/dgt_golden`, MONGO, 'dgt_golden');
  if (!again.every((line) => line.endsWith('(unchanged)'))) throw new Error('Reseeding was not idempotent');
};
