import { Inject, Injectable } from '@nestjs/common';
import { type CheckStatus, createsIncident, outcomeOf, type RunState } from '@dataguard/contracts';
import { writeAudit } from '../audit/audit';
import type { EngineResult, RunConfig } from '../checks/engine';
import { CONFIG, type Config } from '../common/config';
import { Db, type Queryable } from '../common/db';
import { errorTag, log } from '../common/logger';
import { freezeConfig, InvalidConfigurationError } from '../runs/run-config';

export interface ClaimedRun {
  id: string;
  batch_id: string;
  lease_token: string;
  attempt_count: number;
  max_attempts: number;
  as_of: string;
  config_snapshot: RunConfig;
}

/** The lease was lost to another worker; nothing this worker holds may be published. */
export class StaleLeaseError extends Error {
  constructor() {
    super('Run lease is no longer held');
    this.name = 'StaleLeaseError';
  }
}

const SCHEDULE_COOLDOWN_MS = 60_000;
const SCOPE_TEXT = { REFERENCE: 'reference source', DOWNSTREAM: 'downstream source', CROSS_SOURCE: 'cross-source' } as const;

/** Durable queue on the control database: SKIP LOCKED claims, leases, and fencing by lease_token. */
@Injectable()
export class RunQueue {
  /** Schedules whose processing failed outright, until when. */
  private readonly cooling = new Map<string, number>();

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * Turns due schedules into queued runs, each in its own transaction so that one failure cannot affect another.
   * Missed slots are skipped, not replayed: one run is created for the due slot and next_due_at moves to the first
   * slot on the same grid that lies in the future. A schedule that cannot produce a run is audited and moved on too,
   * so it fails at most once per interval.
   */
  async enqueueDue(): Promise<number> {
    const now = Date.now();
    for (const [id, until] of this.cooling) if (until <= now) this.cooling.delete(id);
    const due = await this.db.query<{ id: string }>(
      `SELECT id FROM schedules WHERE enabled AND next_due_at <= now() AND NOT (id = ANY($1::uuid[]))
       ORDER BY next_due_at, id LIMIT 20`,
      [[...this.cooling.keys()]],
    );
    let created = 0;
    for (const { id } of due) {
      try {
        if (await this.enqueueOne(id)) created += 1;
      } catch (e) {
        // Not even the failure could be recorded. Leave the slot due, but do not retry it on every tick.
        this.cooling.set(id, Date.now() + SCHEDULE_COOLDOWN_MS);
        log.error('schedule could not be processed', { scheduleId: id, error: errorTag(e) });
      }
    }
    return created;
  }

  private enqueueOne(id: string): Promise<boolean> {
    return this.db.tx(async (q) => {
      const [s] = await q.query<{ dataset_id: string; batch_id: string; next_due_at: string }>(
        `SELECT dataset_id, batch_id, next_due_at FROM schedules
         WHERE id = $1 AND enabled AND next_due_at <= now() FOR UPDATE SKIP LOCKED`,
        [id],
      );
      if (!s) return false;
      const [advance] = await q.query<{ skipped: number }>(
        `UPDATE schedules s SET next_due_at = o.due + make_interval(secs => o.step * (o.missed + 1))
         FROM (SELECT id, next_due_at AS due, interval_seconds AS step,
                 floor(extract(epoch FROM now() - next_due_at) / interval_seconds)::int AS missed
               FROM schedules WHERE id = $1) o
         WHERE s.id = o.id RETURNING o.missed AS skipped`,
        [id],
      );
      await q.query('SAVEPOINT create_run');
      try {
        const frozen = await freezeConfig(q, s.dataset_id, s.batch_id);
        if (!frozen) throw new InvalidConfigurationError();
        const [run] = await q.query<{ id: string }>(
          `INSERT INTO runs (dataset_id, batch_id, trigger, schedule_id, scheduled_for, as_of, config_snapshot)
           VALUES ($1, $2, 'SCHEDULED', $3, $4, $5, $6)
           ON CONFLICT (schedule_id, scheduled_for) DO NOTHING RETURNING id`,
          [s.dataset_id, s.batch_id, id, s.next_due_at, frozen.asOf, frozen.config],
        );
        if (!run) return false;
        const skipped = advance?.skipped ?? 0;
        await writeAudit(q, {
          actorId: null,
          action: 'RUN_SCHEDULED',
          entityType: 'RUN',
          entityId: run.id,
          summary: `Scheduled run queued for ${frozen.config.batchCode}${skipped ? `; ${skipped} missed ${skipped === 1 ? 'slot' : 'slots'} skipped` : ''}`,
        });
        return true;
      } catch (e) {
        await q.query('ROLLBACK TO SAVEPOINT create_run');
        const reason = e instanceof InvalidConfigurationError ? 'its stored configuration is invalid' : 'an internal error occurred';
        await writeAudit(q, {
          actorId: null,
          action: 'SCHEDULE_FAILED',
          entityType: 'SCHEDULE',
          entityId: id,
          summary: `No run was created for the due slot because ${reason}; the next slot will be tried`,
        });
        log.error('schedule slot failed', { scheduleId: id, error: errorTag(e) });
        return false;
      }
    });
  }

  /** Expired leases with no attempts left can never be claimed again, so they are closed here. */
  failExhausted(): Promise<number> {
    return this.db.tx(async (q) => {
      const rows = await q.query<{ id: string }>(
        `UPDATE runs SET state = 'FAILED', completed_at = now(), lease_token = NULL, lease_until = NULL,
           error_summary = 'Worker stopped responding and all attempts were used'
         WHERE id IN (SELECT id FROM runs WHERE state = 'RUNNING' AND lease_until < now() AND attempt_count >= max_attempts
           FOR UPDATE SKIP LOCKED) RETURNING id`,
      );
      for (const r of rows) await this.auditFailure(q, r.id);
      return rows.length;
    });
  }

  async claim(): Promise<ClaimedRun | null> {
    const [run] = await this.db.query<ClaimedRun>(
      `UPDATE runs SET state = 'RUNNING', attempt_count = attempt_count + 1, lease_token = gen_random_uuid(),
         lease_until = now() + make_interval(secs => $1), started_at = coalesce(started_at, now()), as_of = coalesce(as_of, now())
       WHERE id = (
         SELECT id FROM runs
         WHERE attempt_count < max_attempts
           AND ((state = 'QUEUED' AND available_at <= now()) OR (state = 'RUNNING' AND lease_until < now()))
         ORDER BY available_at, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id, batch_id, lease_token, attempt_count, max_attempts, as_of, config_snapshot`,
      [this.config.LEASE_SECONDS],
    );
    return run ?? null;
  }

  async extendLease(run: ClaimedRun): Promise<boolean> {
    const rows = await this.db.query(
      `UPDATE runs SET lease_until = now() + make_interval(secs => $3)
       WHERE id = $1 AND state = 'RUNNING' AND lease_token = $2 RETURNING id`,
      [run.id, run.lease_token, this.config.LEASE_SECONDS],
    );
    return rows.length === 1;
  }

  /** Publishes everything about a run in one transaction, or nothing if the fence no longer matches. */
  finalize(run: ClaimedRun, result: EngineResult): Promise<CheckStatus> {
    const outcome = outcomeOf(result.results.map((r) => r.status));
    return this.db.tx(async (q) => {
      await this.fence(q, run);
      let incidents = 0;
      for (const r of result.results) {
        const [row] = await q.query<{ id: string }>(
          `INSERT INTO check_results (run_id, code, scope, status, severity, summary, metrics, evidence, duration_ms, rule_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [run.id, r.code, r.scope, r.status, r.severity, r.summary, r.metrics, r.evidence, r.durationMs, r.ruleVersion],
        );
        if (!row || !createsIncident(r.status)) continue;
        const [incident] = await q.query<{ id: string }>(
          'INSERT INTO incidents (run_id, check_result_id, title, severity) VALUES ($1, $2, $3, $4) RETURNING id',
          [run.id, row.id, r.summary, r.severity],
        );
        if (!incident) continue;
        incidents += 1;
        await writeAudit(q, {
          actorId: null,
          action: 'INCIDENT_OPENED',
          entityType: 'INCIDENT',
          entityId: incident.id,
          summary: `${r.severity} incident opened by ${r.code} (${SCOPE_TEXT[r.scope]})`,
        });
      }
      for (const side of result.sides) {
        await q.query('UPDATE sources SET last_health = $2 WHERE id = $1', [side.sourceId, side.health]);
        for (const [schema, batchId] of [
          [side.schema, null],
          [side.batchSchema, run.batch_id],
        ] as const) {
          if (!schema || schema.fields.length === 0) continue;
          await q.query(
            `INSERT INTO schema_snapshots (source_id, dataset_id, batch_id, fingerprint, schema_json, sampling_info)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [side.sourceId, run.config_snapshot.datasetId, batchId, schema.fingerprint, JSON.stringify(schema.fields), schema.sampling],
          );
        }
      }
      await q.query(
        `UPDATE runs SET state = 'COMPLETED', outcome = $2, metrics = $3, completed_at = now(),
           lease_token = NULL, lease_until = NULL, error_summary = NULL WHERE id = $1`,
        [run.id, outcome, result.metrics],
      );
      await writeAudit(q, {
        actorId: null,
        action: 'RUN_COMPLETED',
        entityType: 'RUN',
        entityId: run.id,
        summary: `Run completed with outcome ${outcome}; ${incidents} ${incidents === 1 ? 'incident' : 'incidents'} opened`,
      });
      return outcome;
    });
  }

  /** Reschedules with backoff, or closes the run when attempts are exhausted or retrying cannot help. */
  release(run: ClaimedRun, reason: string, permanent = false): Promise<RunState> {
    return this.db.tx(async (q) => {
      await this.fence(q, run);
      if (permanent || run.attempt_count >= run.max_attempts) {
        await q.query(
          `UPDATE runs SET state = 'FAILED', completed_at = now(), lease_token = NULL, lease_until = NULL, error_summary = $2
           WHERE id = $1`,
          [run.id, reason],
        );
        await this.auditFailure(q, run.id);
        return 'FAILED';
      }
      const delays = this.config.RETRY_DELAYS_SECONDS;
      const delay = delays[Math.min(run.attempt_count, delays.length) - 1] ?? 15;
      await q.query(
        `UPDATE runs SET state = 'QUEUED', available_at = now() + make_interval(secs => $2), lease_token = NULL,
           lease_until = NULL, error_summary = $3 WHERE id = $1`,
        [run.id, delay, reason],
      );
      return 'QUEUED';
    });
  }

  heartbeat(workerId: string): Promise<unknown> {
    return this.db.query(
      `INSERT INTO worker_heartbeats (worker_id) VALUES ($1)
       ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now()`,
      [workerId],
    );
  }

  private async fence(q: Queryable, run: ClaimedRun) {
    const rows = await q.query(
      `SELECT id FROM runs WHERE id = $1 AND state = 'RUNNING' AND lease_token = $2 FOR UPDATE`,
      [run.id, run.lease_token],
    );
    if (rows.length !== 1) throw new StaleLeaseError();
  }

  private auditFailure(q: Queryable, runId: string) {
    return writeAudit(q, {
      actorId: null,
      action: 'RUN_FAILED',
      entityType: 'RUN',
      entityId: runId,
      summary: 'Run failed in the worker; no check results were published',
    });
  }
}
