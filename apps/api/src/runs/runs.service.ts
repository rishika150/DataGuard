import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  CheckResultDto,
  CreateRunRequest,
  CreateRunResponse,
  Page,
  ResultsQuery,
  RunDetailDto,
  RunDto,
  RunsQuery,
} from '@dataguard/contracts';
import { writeAudit } from '../audit/audit';
import { Db, paginate } from '../common/db';
import { conflict, notFound } from '../common/errors';
import type { Actor } from '../common/http';
import { freezeConfig, InvalidConfigurationError } from './run-config';

export const RUN_FROM = 'runs r JOIN datasets d ON d.id = r.dataset_id JOIN batches b ON b.id = r.batch_id';
export const RUN_SELECT = `r.id, r.dataset_id AS "datasetId", d.code AS "datasetCode", r.batch_id AS "batchId",
  b.batch_code AS "batchCode", b.demo, r.trigger, r.state, r.outcome,
  (r.state = 'FAILED' OR (r.outcome IS NOT NULL AND r.outcome <> 'PASS')) AS "investigationRequired",
  r.attempt_count AS "attemptCount", r.max_attempts AS "maxAttempts", r.as_of AS "asOf", r.created_at AS "createdAt",
  r.started_at AS "startedAt", r.completed_at AS "completedAt",
  (extract(epoch FROM r.completed_at - r.started_at) * 1000)::float8 AS "durationMs",
  r.error_summary AS "errorSummary", r.metrics,
  (SELECT count(*)::int FROM check_results p WHERE p.run_id = r.id AND p.status = 'PASS') AS "checksPassed",
  (SELECT count(*)::int FROM check_results p WHERE p.run_id = r.id) AS "checksTotal"`;
export const RESULT_SELECT = `c.id, c.run_id AS "runId", c.code, c.scope, c.status, c.severity, c.summary, c.metrics, c.evidence,
  c.duration_ms AS "durationMs", c.rule_version AS "ruleVersion", c.created_at AS "createdAt"`;
const RESULT_ORDER = `array_position(ARRAY['CONNECTIVITY','SCHEMA_CONTRACT','FRESHNESS','FIELD_VALIDITY','DUPLICATE_KEYS',
  'ROW_COUNT','KEY_COVERAGE','AMOUNT_MATCH'], c.code), c.scope DESC, c.id`;

@Injectable()
export class RunsService {
  constructor(private readonly db: Db) {}

  async create(req: CreateRunRequest, key: string, actor: Actor): Promise<CreateRunResponse> {
    const fingerprint = createHash('sha256').update(`POST /runs|${req.datasetId}|${req.batchId}`.toLowerCase()).digest('hex');
    return this.db.tx(async (q) => {
      const frozen = await freezeConfig(q, req.datasetId, req.batchId).catch((e: unknown) => {
        if (e instanceof InvalidConfigurationError) throw conflict('CONFIGURATION_INVALID', e.message);
        throw e;
      });
      if (!frozen) throw notFound('Dataset and batch combination');
      const [created] = await q.query<CreateRunResponse>(
        `INSERT INTO runs (dataset_id, batch_id, trigger, requested_by, idempotency_key, request_fingerprint, as_of, config_snapshot)
         VALUES ($1, $2, 'MANUAL', $3, $4, $5, $6, $7)
         ON CONFLICT (requested_by, idempotency_key) DO NOTHING RETURNING id, state`,
        [req.datasetId, req.batchId, actor.user.id, key, fingerprint, frozen.asOf, frozen.config],
      );
      if (created) {
        await writeAudit(q, {
          actorId: actor.user.id,
          action: 'RUN_REQUESTED',
          entityType: 'RUN',
          entityId: created.id,
          summary: `Manual run queued for ${frozen.config.batchCode}`,
          requestId: actor.requestId,
        });
        return created;
      }
      const [existing] = await q.query<CreateRunResponse & { request_fingerprint: string }>(
        'SELECT id, state, request_fingerprint FROM runs WHERE requested_by = $1 AND idempotency_key = $2',
        [actor.user.id, key],
      );
      if (!existing || existing.request_fingerprint !== fingerprint) {
        throw conflict('IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for a different request');
      }
      return { id: existing.id, state: existing.state };
    });
  }

  list(q: RunsQuery): Promise<Page<RunDto>> {
    return paginate<RunDto>(this.db, {
      select: RUN_SELECT,
      from: RUN_FROM,
      where: [
        ['r.state', q.state],
        ['r.outcome', q.outcome],
        ['r.trigger', q.trigger],
        ['r.dataset_id', q.datasetId],
        ['r.batch_id', q.batchId],
      ],
      orderBy: 'r.created_at DESC, r.id',
      page: q.page,
      pageSize: q.pageSize,
    });
  }

  async get(id: string): Promise<RunDto> {
    const [run] = await this.db.query<RunDto>(`SELECT ${RUN_SELECT} FROM ${RUN_FROM} WHERE r.id = $1`, [id]);
    if (!run) throw notFound('Run');
    return run;
  }

  async detail(id: string): Promise<RunDetailDto> {
    const run = await this.get(id);
    const [results, incidents] = await Promise.all([
      this.db.query<CheckResultDto>(
        `SELECT ${RESULT_SELECT} FROM check_results c WHERE c.run_id = $1 ORDER BY ${RESULT_ORDER} LIMIT 100`,
        [id],
      ),
      this.db.query<RunDetailDto['incidents'][number]>(
        `SELECT id, check_result_id AS "checkResultId", severity, status, title FROM incidents
         WHERE run_id = $1 ORDER BY created_at, id LIMIT 100`,
        [id],
      ),
    ]);
    return { ...run, results, incidents };
  }

  async results(id: string, q: ResultsQuery): Promise<Page<CheckResultDto>> {
    await this.get(id);
    return paginate<CheckResultDto>(this.db, {
      select: RESULT_SELECT,
      from: 'check_results c',
      where: [
        ['c.run_id', id],
        ['c.code', q.code],
        ['c.scope', q.scope],
        ['c.status', q.status],
      ],
      orderBy: RESULT_ORDER,
      page: q.page,
      pageSize: q.pageSize,
    });
  }
}
