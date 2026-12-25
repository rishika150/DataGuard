import { Controller, Get, Inject } from '@nestjs/common';
import type { DashboardDto } from '@dataguard/contracts';
import { CONFIG, type Config } from '../common/config';
import { Db } from '../common/db';
import { aiStatus } from '../investigations/ai/provider';
import { RUN_FROM, RUN_SELECT } from '../runs/runs.service';
import { SourcesService } from '../sources/sources.service';

const LATEST = `latest AS (SELECT DISTINCT ON (r.batch_id) r.id, r.outcome, r.completed_at, r.as_of, r.dataset_id, r.batch_id, b.batch_code, b.demo
  FROM runs r JOIN batches b ON b.id = r.batch_id WHERE r.state = 'COMPLETED' ORDER BY r.batch_id, r.completed_at DESC, r.id)`;
const metric = (code: string, scope: string, key: string) =>
  `(SELECT (metrics->>'${key}')::int FROM check_results WHERE run_id = l.id AND code = '${code}' AND scope = '${scope}')`;

@Controller('api/v1/dashboard')
export class DashboardController {
  constructor(
    private readonly db: Db,
    private readonly sources: SourcesService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Get()
  async get(): Promise<DashboardDto> {
    const [sources, runOutcomes, runStates, bySeverity, byStatus, recentRuns, freshness, latestByBatch, [worker]] = await Promise.all([
      this.sources.list({ page: 1, pageSize: 100 }),
      this.db.query<DashboardDto['runOutcomes'][number]>(
        'SELECT outcome, count(*)::int AS count FROM runs WHERE outcome IS NOT NULL GROUP BY 1 ORDER BY 1',
      ),
      this.db.query<DashboardDto['runStates'][number]>('SELECT state, count(*)::int AS count FROM runs GROUP BY 1 ORDER BY 1'),
      this.db.query<DashboardDto['incidents']['bySeverity'][number]>(
        `SELECT severity, count(*)::int AS count FROM incidents WHERE status <> 'RESOLVED' GROUP BY 1
         ORDER BY array_position(ARRAY['CRITICAL','HIGH','MEDIUM','LOW'], severity)`,
      ),
      this.db.query<{ status: string; count: number }>('SELECT status, count(*)::int AS count FROM incidents GROUP BY 1'),
      this.db.query<DashboardDto['recentRuns'][number]>(
        `SELECT ${RUN_SELECT} FROM ${RUN_FROM} ORDER BY r.created_at DESC, r.id LIMIT 8`,
      ),
      this.db.query<DashboardDto['freshness'][number]>(
        `WITH ${LATEST} SELECT l.dataset_id AS "datasetId", l.batch_id AS "batchId", l.batch_code AS "batchCode", c.scope, c.status, c.summary, c.metrics, l.id AS "runId", l.as_of AS "asOf"
         FROM latest l JOIN check_results c ON c.run_id = l.id AND c.code = 'FRESHNESS' ORDER BY l.batch_code, l.batch_id, c.scope DESC LIMIT 50`,
      ),
      this.db.query<DashboardDto['latestByBatch'][number]>(
        `WITH ${LATEST} SELECT l.dataset_id AS "datasetId", l.batch_id AS "batchId", l.batch_code AS "batchCode", l.demo, l.id AS "runId", l.outcome, l.completed_at AS "completedAt",
           ${metric('KEY_COVERAGE', 'CROSS_SOURCE', 'missing')} AS missing,
           ${metric('KEY_COVERAGE', 'CROSS_SOURCE', 'extra')} AS extra,
           ${metric('DUPLICATE_KEYS', 'DOWNSTREAM', 'duplicateGroups')} AS "duplicateGroups",
           ${metric('AMOUNT_MATCH', 'CROSS_SOURCE', 'mismatches')} AS "amountMismatches",
           ${metric('ROW_COUNT', 'CROSS_SOURCE', 'delta')} AS "countDelta"
         FROM latest l ORDER BY l.batch_code DESC, l.batch_id LIMIT 20`,
      ),
      this.db.query<{ seen: string | null; active: boolean | null }>(
        `SELECT max(last_seen_at) AS seen, max(last_seen_at) > now() - interval '45 seconds' AS active FROM worker_heartbeats`,
      ),
    ]);
    const count = (s: string) => byStatus.find((i) => i.status === s)?.count ?? 0;
    const open = count('OPEN');
    const acknowledged = count('ACKNOWLEDGED');
    return {
      generatedAt: new Date().toISOString(),
      sources: sources.items,
      runOutcomes,
      runStates,
      incidents: { active: open + acknowledged, open, acknowledged, bySeverity },
      recentRuns,
      freshness,
      latestByBatch,
      worker: { status: !worker?.seen ? 'NOT_SEEN' : worker.active ? 'ACTIVE' : 'STALE', lastSeenAt: worker?.seen ?? null },
      ai: aiStatus(this.config),
    };
  }
}
