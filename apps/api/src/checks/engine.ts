import { Injectable } from '@nestjs/common';
import type { CheckCode, DatasetMappings, HealthResult, SchemaSnapshot, SourceKind } from '@dataguard/contracts';
import { AdapterRegistry } from '../sources/registry';
import { type SourceAdapter, SourceError, type SourceErrorCode } from '../sources/types';
import { type CheckOutput, evaluate, type SideScope, type SideState } from './rules';

export interface RunConfig {
  datasetId: string;
  batchCode: string;
  expectedCount: number | null;
  maxRows: number;
  freshnessHours: number;
  mappings: DatasetMappings;
  reference: { sourceId: string; kind: SourceKind; configRef: string };
  downstream: { sourceId: string; kind: SourceKind; configRef: string };
  checks: { code: CheckCode; version: number }[];
}
export interface EngineResult {
  results: CheckOutput[];
  sides: { sourceId: string; health: HealthResult; schema: SchemaSnapshot | null; batchSchema: SchemaSnapshot | null }[];
  metrics: { referenceRowsRead: number; downstreamRowsRead: number; referenceReadMs: number | null; downstreamReadMs: number | null };
  /** Statements the sources actually answered, with placeholders in place of bound values. */
  executedReads: { source: string; text: string }[];
}
/** The latest stored snapshots: `source` covers the whole relation, `batch` only the batch being checked. */
export interface PriorSchema {
  source: SchemaSnapshot | null;
  batch: SchemaSnapshot | null;
}
export type PriorSchemas = Partial<Record<SideScope, PriorSchema>>;

const published = ({ health, schema, batchSchema }: SideState) => ({ health, schema, batchSchema });
const codeOf = (e: unknown): SourceErrorCode => (e instanceof SourceError ? e.code : 'QUERY_FAILED');

/** Contacts each source once per run, then hands the canonical batches to the pure rules. */
@Injectable()
export class CheckEngine {
  constructor(private readonly registry: AdapterRegistry) {}

  async run(
    config: RunConfig,
    asOf: Date,
    prior: PriorSchemas,
    { only, signal }: { only?: readonly CheckCode[]; signal?: AbortSignal } = {},
  ): Promise<EngineResult> {
    // Both sides settle before an abort is reported, so no read is still being cleaned up when this rejects.
    const [ref, down] = await Promise.allSettled([
      this.inspect('REFERENCE', config, prior.REFERENCE, signal),
      this.inspect('DOWNSTREAM', config, prior.DOWNSTREAM, signal),
    ]);
    signal?.throwIfAborted();
    if (ref.status === 'rejected') throw ref.reason;
    if (down.status === 'rejected') throw down.reason;
    const [reference, downstream] = [ref.value, down.value];
    const checks = only ? config.checks.filter((c) => only.includes(c.code)) : config.checks;
    const results = evaluate(
      {
        reference: reference.state,
        downstream: downstream.state,
        asOf: asOf.getTime(),
        freshnessHours: config.freshnessHours,
        expectedCount: config.expectedCount,
      },
      checks,
    );
    const ms = (s: SideState) => (s.batch ? Math.round(s.batch.readMs) : null);
    return {
      results,
      sides: [
        { sourceId: config.reference.sourceId, ...published(reference.state) },
        { sourceId: config.downstream.sourceId, ...published(downstream.state) },
      ],
      metrics: {
        referenceRowsRead: reference.state.batch?.rows.length ?? 0,
        downstreamRowsRead: downstream.state.batch?.rows.length ?? 0,
        referenceReadMs: ms(reference.state),
        downstreamReadMs: ms(downstream.state),
      },
      executedReads: [...reference.reads, ...downstream.reads],
    };
  }

  private async inspect(scope: SideScope, config: RunConfig, prior: PriorSchema | undefined, signal?: AbortSignal) {
    const side = scope === 'REFERENCE' ? config.reference : config.downstream;
    const mapping = scope === 'REFERENCE' ? config.mappings.reference : config.mappings.downstream;
    const adapter: SourceAdapter | null = this.registry.get(side.kind, side.configRef);
    const health: HealthResult = adapter
      ? await adapter.health({ signal })
      : { ok: false, latencyMs: 0, checkedAt: new Date().toISOString(), errorCode: 'NOT_CONFIGURED' };
    const state: SideState = {
      scope,
      mapping,
      health,
      schema: null,
      schemaError: null,
      priorSchema: prior?.source ?? null,
      batchSchema: null,
      batchSchemaError: null,
      priorBatchSchema: prior?.batch ?? null,
      batch: null,
      batchError: null,
      maxRows: config.maxRows,
    };
    if (!adapter || !health.ok) return { state, reads: [] };
    const statements = new Set<string>();
    const ctx = { signal, onRead: (text: string) => void statements.add(text) };
    const [schema, sample, batch] = await Promise.allSettled([
      adapter.discoverSchema({ mapping }, ctx),
      adapter.sampleBatchSchema({ mapping }, config.batchCode, ctx),
      adapter.readBatch({ mapping }, config.batchCode, config.maxRows, ctx),
    ]);
    if (schema.status === 'fulfilled') state.schema = schema.value;
    else state.schemaError = codeOf(schema.reason);
    if (sample.status === 'fulfilled') state.batchSchema = sample.value;
    else state.batchSchemaError = codeOf(sample.reason);
    if (batch.status === 'fulfilled') state.batch = batch.value;
    else state.batchError = codeOf(batch.reason);
    return { state, reads: [...statements].map((text) => ({ source: side.kind, text })) };
  }
}
