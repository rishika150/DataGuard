import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type AiOutcome,
  CHECK_BY_OPERATION,
  type CheckCode,
  type CheckResultDto,
  type CreateInvestigationResponse,
  type IncidentDetailDto,
  type InvestigationDto,
  type InvestigationPlan,
  type InvestigationResult,
  OPERATIONS_BY_CHECK,
  type Page,
  type PageQuery,
  type PlanOperation,
} from '@dataguard/contracts';
import { writeAudit } from '../audit/audit';
import { CheckEngine, type RunConfig } from '../checks/engine';
import { BudgetExceededError, withBudget } from '../common/budget';
import { CONFIG, type Config } from '../common/config';
import { Db, paginate, type Queryable } from '../common/db';
import { AppError, conflict, notFound, tooMany } from '../common/errors';
import type { Actor } from '../common/http';
import { RateLimiter } from '../common/limiter';
import { log } from '../common/logger';
import { IncidentsService } from '../incidents/incidents.service';
import { latestSchemas } from '../runs/run-config';
import { RESULT_SELECT } from '../runs/runs.service';
import { buildRequest } from './ai/context';
import { AiProvider, aiStatus } from './ai/provider';
import { type PlanContext, validateModelPlan, validatePlan } from './policy';

const SELECT = `v.id, v.incident_id AS "incidentId", v.origin, v.state, v.validated_plan_json AS plan, v.rationale,
  v.evidence_refs AS "evidenceRefs", v.provider, v.model,
  v.ai_outcome AS "aiOutcome", v.ai_code AS "aiCode", v.created_at AS "createdAt", v.approved_at AS "approvedAt",
  v.executed_at AS "executedAt", (v.state = 'APPROVED' AND coalesce(v.execution_lease_until > now(), false)) AS "inProgress",
  v.result_summary AS result`;
/** Longer than the largest permitted run budget plus cleanup, so a live execution cannot be overtaken. */
const EXECUTION_LEASE_SECONDS = 120;

const RATIONALE: Record<PlanOperation, string> = {
  EXPLAIN_EVIDENCE: 'Summarize the evidence already recorded for this incident without contacting a source.',
  CHECK_KEY_COVERAGE: 'Re-read both sources to confirm which business keys are missing or unexpected.',
  CHECK_DUPLICATES: 'Re-read both sources to confirm which business keys are duplicated.',
  CHECK_AMOUNT_MISMATCH: 'Re-read both sources to confirm which comparable amounts differ.',
  CHECK_SCHEMA: 'Re-inspect both sources against the configured field contract.',
  CHECK_FRESHNESS: 'Re-read both sources to confirm the newest update relative to the reference time.',
};

interface Proposal {
  plan: InvestigationPlan;
  provider: string | null;
  model: string | null;
  outcome: AiOutcome;
  code: string | null;
}
interface ExecutionScope {
  plan: InvestigationDto['plan'];
  state: InvestigationDto['state'];
  busy: boolean;
  batch_id: string;
  as_of: string;
  config: RunConfig;
  summary: string;
}

@Injectable()
export class InvestigationsService {
  private readonly limiter = new RateLimiter(20, 60_000);
  /** Users waiting for a model, so a repeated click cannot pay for a second call. */
  private readonly asking = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly engine: CheckEngine,
    private readonly incidents: IncidentsService,
    private readonly ai: AiProvider,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async propose(incidentId: string, actor: Actor): Promise<CreateInvestigationResponse> {
    if (!this.limiter.hit(actor.user.id)) throw tooMany('Too many investigation requests; try again in a minute');
    const incident = await this.incidents.detail(incidentId, actor);
    const p = await this.prepare(incident, actor);
    const byModel = p.outcome === 'PROPOSED';
    const id = await this.db.tx(async (q) => {
      const [row] = await q.query<{ id: string }>(
        `INSERT INTO investigations (incident_id, requested_by, origin, validated_plan_json, rationale, evidence_refs, provider, model, ai_outcome, ai_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [incidentId, actor.user.id, byModel ? 'AI' : 'DETERMINISTIC', p.plan, p.plan.reason, p.plan.evidenceRefs, p.provider, p.model, p.outcome, p.code],
      );
      if (!row) throw new Error('Investigation insert returned no row');
      const because = p.code ? ` (AI ${p.outcome.toLowerCase()}: ${p.code})` : '';
      await this.audit(q, actor, row.id, 'INVESTIGATION_PROPOSED', `${byModel ? 'AI' : 'Deterministic'} proposal: ${p.plan.operation}${because}`);
      return row.id;
    });
    return { investigation: await this.get(id), report: incident.report, ai: aiStatus(this.config, p.outcome, p.code) };
  }

  /** The model's plan when one is configured and passes the policy; otherwise the rule-based plan, with the reason. */
  private async prepare(incident: IncidentDetailDto, actor: Actor): Promise<Proposal> {
    const { datasetId, batchId } = incident.run;
    const scope = { checkCode: incident.checkCode, datasetId, batchId };
    if (this.config.AI_MODE === 'off') return ruleBased(incident, scope, 'OFF', null);
    if (this.asking.has(actor.user.id)) throw conflict('PROPOSAL_IN_PROGRESS', 'Your previous AI request has not finished yet');
    this.asking.add(actor.user.id);
    try {
      if (!(await this.reserveCall(incident.id, actor))) return ruleBased(incident, scope, 'LIMITED', 'AI_DAILY_LIMIT');
      const results = await this.db.query<CheckResultDto>(`SELECT ${RESULT_SELECT} FROM check_results c WHERE c.run_id = $1 ORDER BY c.code, c.scope`, [incident.runId]);
      const ctx: PlanContext = { ...scope, allowedEvidence: results.map((r) => r.id) };
      const { request, figures } = buildRequest(ctx, incident.checkResultId, results);
      const answer = await this.ai.ask(request);
      if (!answer.ok) return ruleBased(incident, scope, answer.outcome, answer.code);
      const decision = validateModelPlan(answer.text, ctx, incident.checkResultId, figures);
      if (!decision.ok) {
        log.warn('model proposal rejected', { code: decision.code });
        return ruleBased(incident, scope, 'REJECTED', decision.code);
      }
      return { plan: decision.plan, provider: this.config.AI_MODE, model: answer.model, outcome: 'PROPOSED', code: null };
    } finally {
      this.asking.delete(actor.user.id);
    }
  }

  /**
   * Counts and records a call in one step, before it is made. The audit log is the counter, so the limits survive a
   * restart and hold across API processes. Failed calls count too, because they may have been billed.
   */
  private reserveCall(incidentId: string, actor: Actor): Promise<boolean> {
    return this.db.tx(async (q) => {
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('dataguard.ai_requests'))`);
      const [used] = await q.query<{ mine: number; total: number }>(
        `SELECT count(*) FILTER (WHERE actor_id = $1)::int AS mine, count(*)::int AS total
         FROM audit_events WHERE action = 'AI_REQUESTED' AND created_at > now() - interval '24 hours'`,
        [actor.user.id],
      );
      if (!used || used.mine >= this.config.AI_USER_DAILY_LIMIT || used.total >= this.config.AI_DAILY_LIMIT) return false;
      await writeAudit(q, {
        actorId: actor.user.id, action: 'AI_REQUESTED', entityType: 'INCIDENT', entityId: incidentId, summary: 'AI proposal requested', requestId: actor.requestId,
      });
      return true;
    });
  }

  async list(incidentId: string, q: PageQuery): Promise<Page<InvestigationDto>> {
    const [incident] = await this.db.query('SELECT id FROM incidents WHERE id = $1', [incidentId]);
    if (!incident) throw notFound('Incident');
    return paginate<InvestigationDto>(this.db, {
      select: SELECT,
      from: 'investigations v',
      where: [['v.incident_id', incidentId]],
      orderBy: 'v.created_at DESC, v.id',
      page: q.page,
      pageSize: q.pageSize,
    });
  }

  private async get(id: string): Promise<InvestigationDto> {
    const [row] = await this.db.query<InvestigationDto>(`SELECT ${SELECT} FROM investigations v WHERE v.id = $1`, [id]);
    if (!row) throw notFound('Investigation');
    return row;
  }

  async approve(id: string, actor: Actor): Promise<InvestigationDto> {
    await this.db.tx(async (q) => {
      const [row] = await q.query<{ state: string }>('SELECT state FROM investigations WHERE id = $1 FOR UPDATE', [id]);
      if (!row) throw notFound('Investigation');
      if (row.state !== 'PROPOSED') throw conflict('INVALID_TRANSITION', `A proposal that is ${row.state} cannot be approved`);
      await q.query(`UPDATE investigations SET state = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [
        id,
        actor.user.id,
      ]);
      await this.audit(q, actor, id, 'INVESTIGATION_APPROVED', 'Proposal approved for one execution');
    });
    return this.get(id);
  }

  /** Runs once per approval. Repeats return the stored result; a concurrent call gets 409 until the lease lapses. */
  async execute(id: string, actor: Actor): Promise<InvestigationDto> {
    const token = randomUUID();
    const scope = await this.db.tx(async (q) => {
      const [row] = await q.query<ExecutionScope>(
        `SELECT v.validated_plan_json AS plan, v.state, coalesce(v.execution_lease_until > now(), false) AS busy, r.batch_id,
           r.as_of, r.config_snapshot AS config, c.summary
         FROM investigations v JOIN incidents i ON i.id = v.incident_id JOIN runs r ON r.id = i.run_id
         JOIN check_results c ON c.id = i.check_result_id WHERE v.id = $1 FOR UPDATE OF v`,
        [id],
      );
      if (!row) throw notFound('Investigation');
      if (row.state === 'EXECUTED' || row.state === 'FAILED') return null;
      if (row.state !== 'APPROVED') throw conflict('APPROVAL_REQUIRED', 'The proposal must be approved before execution');
      if (row.busy) throw conflict('EXECUTION_IN_PROGRESS', 'This investigation is already executing');
      await q.query(
        `UPDATE investigations SET execution_token = $2, execution_lease_until = now() + make_interval(secs => $3) WHERE id = $1`,
        [id, token, EXECUTION_LEASE_SECONDS],
      );
      return row;
    });
    if (!scope) return this.get(id);

    let outcome: { state: 'EXECUTED' | 'FAILED'; result: InvestigationResult };
    try {
      outcome = await this.perform(scope);
    } catch (e) {
      // Nothing was published, so give the approval back instead of making the operator wait for the lease.
      await this.db.query(
        'UPDATE investigations SET execution_token = NULL, execution_lease_until = NULL WHERE id = $1 AND execution_token = $2',
        [id, token],
      );
      if (e instanceof BudgetExceededError) {
        throw new AppError(504, 'DIAGNOSTIC_TIMEOUT', 'The sources took too long to answer. The approval is still valid; try again later');
      }
      throw e;
    }
    await this.db.tx(async (q) => {
      const rows = await q.query(
        `UPDATE investigations SET state = $3, result_summary = $4, executed_at = now(), execution_token = NULL,
           execution_lease_until = NULL WHERE id = $1 AND state = 'APPROVED' AND execution_token = $2 RETURNING id`,
        [id, token, outcome.state, outcome.result],
      );
      if (rows.length !== 1) throw conflict('EXECUTION_SUPERSEDED', 'Another execution took over this investigation');
      await this.audit(
        q,
        actor,
        id,
        outcome.state === 'EXECUTED' ? 'INVESTIGATION_EXECUTED' : 'INVESTIGATION_FAILED',
        `${scope.plan.operation} ${outcome.state === 'EXECUTED' ? 'completed' : 'could not be completed'}`,
      );
    });
    return this.get(id);
  }

  private async perform(scope: ExecutionScope): Promise<{ state: 'EXECUTED' | 'FAILED'; result: InvestigationResult }> {
    const { operation } = scope.plan;
    const check: CheckCode | null = CHECK_BY_OPERATION[operation];
    if (check === null) {
      const summary = `Recorded evidence: ${scope.summary}. No source was contacted.`;
      return {
        state: 'EXECUTED',
        result: { operation, sourceRead: false, summary, asOf: scope.as_of, executedReads: [], results: [] },
      };
    }
    const prior = await latestSchemas(this.db, scope.config, scope.batch_id);
    const run = await withBudget(this.config.RUN_BUDGET_MS, (signal) =>
      this.engine.run(scope.config, new Date(scope.as_of), prior, { only: ['CONNECTIVITY', check], signal }),
    );
    const findings = run.results.filter((r) => r.code === check);
    const unavailable = run.results.some((r) => r.status === 'ERROR');
    return {
      state: unavailable ? 'FAILED' : 'EXECUTED',
      result: {
        operation,
        sourceRead: run.executedReads.length > 0,
        summary: findings.map((f) => f.summary).join('. '),
        asOf: scope.as_of,
        executedReads: run.executedReads,
        results: run.results,
      },
    };
  }

  private audit(q: Queryable, actor: Actor, id: string, action: string, summary: string) {
    return writeAudit(q, {
      actorId: actor.user.id,
      action,
      entityType: 'INVESTIGATION',
      entityId: id,
      summary,
      requestId: actor.requestId,
    });
  }
}

/** Server-built plans pass the same policy a model's plan has to. */
function ruleBased(incident: IncidentDetailDto, scope: Omit<PlanContext, 'allowedEvidence'>, outcome: AiOutcome, code: string | null): Proposal {
  const operation = OPERATIONS_BY_CHECK[scope.checkCode][0] ?? 'EXPLAIN_EVIDENCE';
  const evidenceRefs = [incident.checkResultId];
  const plan = { operation, datasetId: scope.datasetId, batchId: scope.batchId, reason: RATIONALE[operation], evidenceRefs };
  const decision = validatePlan(plan, { ...scope, allowedEvidence: evidenceRefs });
  if (!decision.ok) throw new AppError(500, decision.code, 'The proposal did not satisfy the investigation policy');
  return { plan: decision.plan, provider: null, model: null, outcome, code };
}
