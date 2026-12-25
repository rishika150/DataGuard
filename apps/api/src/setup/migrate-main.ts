import { resolve } from 'node:path';
import { Client } from 'pg';
import { DEMO_VIEWER_EMAIL } from '../auth/auth.service';
import { hashPassword } from '../auth/password';
import {
  AFFECTED_BATCH,
  CHECK_DEFINITIONS,
  DATASET_CODE,
  DEMO_AS_OF,
  DEMO_ROWS,
  HEALTHY_BATCH,
  MAPPINGS,
  MAX_ROWS,
  SOURCES,
} from '../sources/catalog';
import { required, retry, runMain, secret } from './setup-env';

const SETUP_LOCK = 727_001;

/** Applies migrations, sets the app role password, and loads the catalog and initial users. Safe to repeat. */
async function main() {
  const url = required('CONTROL_ADMIN_DATABASE_URL');
  const client = await retry('Control database', async () => {
    const c = new Client({ connectionString: url });
    try {
      await c.connect();
      return c;
    } catch (e) {
      await c.end().catch(() => undefined);
      throw e;
    }
  });
  try {
    await client.query('SELECT pg_advisory_lock($1)', [SETUP_LOCK]);
    const { runner } = await import('node-pg-migrate');
    const applied = await runner({
      dbClient: client,
      dir: resolve(process.env.MIGRATIONS_DIR ?? 'db/migrations'),
      direction: 'up',
      migrationsTable: 'schema_migrations',
      log: () => undefined,
    });
    console.log(`migrations applied: ${applied.length}`);
    await client.query('GRANT SELECT ON schema_migrations TO dataguard_app');
    await client.query('BEGIN');
    // ALTER ROLE takes no bind parameters, so the server quotes the literal itself.
    const { rows } = await client.query<{ sql: string }>(
      `SELECT format('ALTER ROLE dataguard_app LOGIN PASSWORD %L', $1::text) AS sql`,
      [secret('CONTROL_APP_PASSWORD')],
    );
    await client.query(rows[0]?.sql ?? '');
    await seedCatalog(client);
    await seedUsers(client);
    await client.query('COMMIT');
    console.log('control database ready');
  } finally {
    await client.end();
  }
}

async function seedCatalog(c: Client) {
  for (const s of SOURCES) {
    await c.query(
      `INSERT INTO sources (code, kind, display_name, config_ref, enabled) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO NOTHING`,
      [s.code, s.kind, s.displayName, s.configRef, s.enabled],
    );
  }
  for (const d of CHECK_DEFINITIONS) {
    await c.query(
      `INSERT INTO check_definitions (code, version, description) VALUES ($1, $2, $3)
       ON CONFLICT (code) DO UPDATE SET version = excluded.version, description = excluded.description`,
      [d.code, d.version, d.description],
    );
  }
  await c.query(
    `INSERT INTO datasets (code, display_name, reference_source_id, downstream_source_id, mappings, max_rows, freshness_hours)
     SELECT $1, 'Retail orders', r.id, d.id, $2, $3, 24 FROM sources r, sources d WHERE r.code = $4 AND d.code = $5
     ON CONFLICT (code) DO NOTHING`,
    [DATASET_CODE, MAPPINGS, MAX_ROWS, SOURCES[0]?.code, SOURCES[1]?.code],
  );
  for (const batch of [HEALTHY_BATCH, AFFECTED_BATCH]) {
    await c.query(
      `INSERT INTO batches (dataset_id, batch_code, demo, as_of, expected_count)
       SELECT id, $2, true, $3, $4 FROM datasets WHERE code = $1 ON CONFLICT (dataset_id, batch_code) DO NOTHING`,
      [DATASET_CODE, batch, DEMO_AS_OF, DEMO_ROWS],
    );
  }
  // Disabled until an admin turns it on.
  await c.query(
    `INSERT INTO schedules (dataset_id, batch_id, enabled, interval_seconds)
     SELECT dataset_id, id, false, 900 FROM batches WHERE batch_code = $1 ON CONFLICT (batch_id) DO NOTHING`,
    [HEALTHY_BATCH],
  );
}

async function seedUsers(c: Client) {
  const add = async (email: string, password: string, role: string) => {
    const { rowCount } = await c.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING',
      [email.toLowerCase(), await hashPassword(password), role],
    );
    console.log(`${role.toLowerCase()} account ${rowCount ? 'created' : 'already exists (unchanged)'}`);
  };
  await add(required('SEED_ADMIN_EMAIL'), secret('SEED_ADMIN_PASSWORD'), 'ADMIN');
  await add(required('SEED_OPERATOR_EMAIL'), secret('SEED_OPERATOR_PASSWORD'), 'OPERATOR');
  await add(required('SEED_VIEWER_EMAIL'), secret('SEED_VIEWER_PASSWORD'), 'VIEWER');
  // The demo viewer signs in only through the DEMO_MODE endpoint; its stored hash can never match a password.
  await c.query(`INSERT INTO users (email, password_hash, role) VALUES ($1, '!', 'VIEWER') ON CONFLICT (email) DO NOTHING`, [
    DEMO_VIEWER_EMAIL,
  ]);
}

runMain(main);
