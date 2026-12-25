import { hostname } from 'node:os';
import { Client } from 'pg';

/** Container health check: this host's worker must have written a heartbeat recently. */
async function main() {
  const c = new Client({ connectionString: process.env.CONTROL_DATABASE_URL, connectionTimeoutMillis: 3000 });
  await c.connect();
  const { rowCount } = await c.query(
    `SELECT 1 FROM worker_heartbeats WHERE split_part(worker_id, ':', 1) = $1 AND last_seen_at > now() - interval '45 seconds' LIMIT 1`,
    [hostname()],
  );
  await c.end();
  process.exit(rowCount === 1 ? 0 : 1);
}
main().catch(() => process.exit(1));
