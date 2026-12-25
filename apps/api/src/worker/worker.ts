import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Inject, Injectable } from '@nestjs/common';
import { CheckEngine } from '../checks/engine';
import { withBudget } from '../common/budget';
import { CONFIG, type Config } from '../common/config';
import { Db } from '../common/db';
import { errorTag, log } from '../common/logger';
import { latestSchemas, runConfigSchema } from '../runs/run-config';
import { type ClaimedRun, RunQueue, StaleLeaseError } from './queue';

class ShutdownError extends Error {
  override name = 'ShutdownError';
}
const REASONS: Record<string, string> = {
  BudgetExceededError: 'The run exceeded its time budget',
  ShutdownError: 'The worker shut down before the run finished',
};
/** After a maintenance stage fails, it is left alone for this long while claiming continues. */
const STAGE_COOLDOWN_MS = 5000;

@Injectable()
export class Worker {
  /** The hostname prefix lets a container health check find its own heartbeat. */
  readonly id = `${hostname()}:${randomUUID().slice(0, 8)}`;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private lastBeat = 0;
  private active: AbortController | null = null;
  private readonly pausedStages = new Map<string, number>();

  constructor(
    private readonly queue: RunQueue,
    private readonly engine: CheckEngine,
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  start() {
    this.loop ??= this.run();
  }

  /** Stops claiming and gives active work a grace period, then cancels its reads and requeues the run. */
  async stop(graceMs = 20_000) {
    this.stopping = true;
    this.wake?.();
    const timer = setTimeout(() => this.active?.abort(new ShutdownError()), graceMs);
    await this.loop;
    clearTimeout(timer);
  }

  private async run() {
    log.info('worker started', { workerId: this.id });
    while (!this.stopping) {
      let worked = false;
      try {
        worked = await this.tick();
      } catch (e) {
        log.error('worker tick failed', { workerId: this.id, error: errorTag(e) });
      }
      if (!worked && !this.stopping) await this.sleep(this.config.WORKER_POLL_MS);
    }
    log.info('worker stopped', { workerId: this.id });
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /**
   * One maintenance pass plus at most one run. Returns whether a run was processed. A failing maintenance stage is
   * logged and skipped, because it must never stop queued runs from being claimed.
   */
  async tick(): Promise<boolean> {
    if (Date.now() - this.lastBeat > 5000) {
      await this.stage('heartbeat', async () => {
        await this.queue.heartbeat(this.id);
        this.lastBeat = Date.now();
      });
    }
    await this.stage('schedules', () => this.queue.enqueueDue());
    await this.stage('exhausted runs', () => this.queue.failExhausted());
    const run = await this.queue.claim();
    if (!run) return false;
    await this.process(run);
    return true;
  }

  private async stage(name: string, work: () => Promise<unknown>) {
    if ((this.pausedStages.get(name) ?? 0) > Date.now()) return;
    try {
      await work();
    } catch (e) {
      this.pausedStages.set(name, Date.now() + STAGE_COOLDOWN_MS);
      log.error('worker stage failed', { workerId: this.id, stage: name, error: errorTag(e) });
    }
  }

  private async process(run: ClaimedRun) {
    const fields = { workerId: this.id, runId: run.id, attempt: run.attempt_count };
    log.info('run claimed', fields);
    const controller = new AbortController();
    this.active = controller;
    const lease = setInterval(
      () => {
        const extend = this.queue.extendLease(run).then((held) => {
          // Another worker owns the run now; the fence would refuse this result anyway.
          if (!held) controller.abort(new StaleLeaseError());
        });
        Promise.all([extend, this.queue.heartbeat(this.id)]).catch((e: unknown) =>
          log.warn('lease heartbeat failed', { ...fields, error: errorTag(e) }),
        );
      },
      Math.min(30_000, (this.config.LEASE_SECONDS * 1000) / 3),
    );
    try {
      const config = run.config_snapshot;
      if (!runConfigSchema.safeParse(config).success) {
        await this.queue.release(run, 'The frozen run configuration is invalid', true);
        log.error('run failed permanently', fields);
        return;
      }
      const prior = await latestSchemas(this.db, config, run.batch_id);
      const result = await withBudget(
        this.config.RUN_BUDGET_MS,
        (signal) => this.engine.run(config, new Date(run.as_of), prior, { signal }),
        controller,
      );
      const outcome = await this.queue.finalize(run, result);
      log.info('run completed', { ...fields, outcome });
    } catch (e) {
      if (e instanceof StaleLeaseError) {
        log.warn('stale lease; results discarded', fields);
        return;
      }
      const reason = (e instanceof Error && REASONS[e.name]) || 'An internal worker error occurred';
      log.error('run attempt failed', { ...fields, error: errorTag(e) });
      // If this also fails (control database down), the lease expires and the run is reclaimed.
      const state = await this.queue.release(run, reason).catch((err: unknown) => errorTag(err));
      log.info('run released', { ...fields, state });
    } finally {
      clearInterval(lease);
      this.active = null;
    }
  }
}
