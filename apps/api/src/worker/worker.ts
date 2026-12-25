import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Inject, Injectable } from '@nestjs/common';
import { datasetMappingsSchema } from '@dataguard/contracts';
import { CheckEngine } from '../checks/engine';
import { CONFIG, type Config } from '../common/config';
import { Db } from '../common/db';
import { errorTag, log } from '../common/logger';
import { latestSchemas } from '../runs/run-config';
import { type ClaimedRun, RunQueue, StaleLeaseError } from './queue';

class BudgetExceededError extends Error {
  override name = 'BudgetExceededError';
}

@Injectable()
export class Worker {
  /** The hostname prefix lets a container health check find its own heartbeat. */
  readonly id = `${hostname()}:${randomUUID().slice(0, 8)}`;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private lastBeat = 0;

  constructor(
    private readonly queue: RunQueue,
    private readonly engine: CheckEngine,
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  start() {
    this.loop ??= this.run();
  }

  /** Stops claiming and gives active work a bounded grace period; past that, lease expiry recovers the run. */
  async stop(graceMs = 25_000) {
    this.stopping = true;
    this.wake?.();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.loop, new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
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

  /** One scheduling pass plus at most one run. Returns whether a run was processed. */
  async tick(): Promise<boolean> {
    if (Date.now() - this.lastBeat > 5000) {
      await this.queue.heartbeat(this.id);
      this.lastBeat = Date.now();
    }
    await this.queue.enqueueDue();
    await this.queue.failExhausted();
    const run = await this.queue.claim();
    if (!run) return false;
    await this.process(run);
    return true;
  }

  private async process(run: ClaimedRun) {
    const fields = { workerId: this.id, runId: run.id, attempt: run.attempt_count };
    log.info('run claimed', fields);
    const lease = setInterval(
      () => {
        Promise.all([this.queue.extendLease(run), this.queue.heartbeat(this.id)]).catch((e: unknown) =>
          log.warn('lease heartbeat failed', { ...fields, error: errorTag(e) }),
        );
      },
      Math.min(30_000, (this.config.LEASE_SECONDS * 1000) / 3),
    );
    try {
      const config = run.config_snapshot;
      if (!datasetMappingsSchema.safeParse(config.mappings).success) {
        await this.queue.release(run, 'The frozen run configuration is invalid', true);
        log.error('run failed permanently', fields);
        return;
      }
      const prior = await latestSchemas(this.db, config);
      const result = await this.withinBudget(this.engine.run(config, new Date(run.as_of), prior));
      const outcome = await this.queue.finalize(run, result);
      log.info('run completed', { ...fields, outcome });
    } catch (e) {
      if (e instanceof StaleLeaseError) {
        log.warn('stale lease; results discarded', fields);
        return;
      }
      const reason = e instanceof BudgetExceededError ? 'The run exceeded its time budget' : 'An internal worker error occurred';
      log.error('run attempt failed', { ...fields, error: errorTag(e) });
      // If this also fails (control database down), the lease expires and the run is reclaimed.
      const state = await this.queue.release(run, reason).catch((err: unknown) => errorTag(err));
      log.info('run released', { ...fields, state });
    } finally {
      clearInterval(lease);
    }
  }

  private async withinBudget<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BudgetExceededError()), this.config.RUN_BUDGET_MS);
    });
    try {
      return await Promise.race([work, budget]);
    } finally {
      clearTimeout(timer);
    }
  }
}
