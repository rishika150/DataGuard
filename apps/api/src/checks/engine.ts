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
  sides: { sourceId: string; health: HealthResult; schema: SchemaSnapshot | null }[];
  metrics: { referenceRowsRead: number; downstreamRowsRead: number; referenceReadMs: number | null; downstreamReadMs: number | null };
  executedReads: { source: string; text: string }[];
}
export type PriorSchemas = Partial<Record<SideScope, SchemaSnapshot | null>>;

const codeOf = (e: unknown): SourceErrorCode => (e instanceof SourceError ? e.code : 'QUERY_FAILED');

/** Contacts each source once per run, then hands the canonical batches to the pure rules. */
@Injectable()
export class CheckEngine {
  constructor(private readonly registry: AdapterRegistry) {}

  async run(config: RunConfig, asOf: Date, prior: PriorSchemas, only?: readonly CheckCode[]): Promise<EngineResult> {
    const [reference, downstream] = await Promise.all([
      this.inspect('REFERENCE', config, prior.REFERENCE ?? null),
      this.inspect('DOWNSTREAM', config, prior.DOWNSTREAM ?? null),
    ]);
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
        { sourceId: config.reference.sourceId, health: reference.state.health, schema: reference.state.schema },
        { sourceId: config.downstream.sourceId, health: downstream.state.health, schema: downstream.state.schema },
      ],
      metrics: {
        referenceRowsRead: reference.state.batch?.rows.length ?? 0,
        downstreamRowsRead: downstream.state.batch?.rows.length ?? 0,
        referenceReadMs: ms(reference.state),
        downstreamReadMs: ms(downstream.state),
      },
      executedReads: [reference.read, downstream.read].filter((r) => r !== null),
    };
  }

  private async inspect(scope: SideScope, config: RunConfig, priorSchema: SchemaSnapshot | null) {
    const side = scope === 'REFERENCE' ? config.reference : config.downstream;
    const mapping = scope === 'REFERENCE' ? config.mappings.reference : config.mappings.downstream;
    const adapter: SourceAdapter | null = this.registry.get(side.kind, side.configRef);
    const health: HealthResult = adapter
      ? await adapter.health()
      : { ok: false, latencyMs: 0, checkedAt: new Date().toISOString(), errorCode: 'NOT_CONFIGURED' };
    const state: SideState = {
      scope,
      mapping,
      health,
      schema: null,
      schemaError: null,
      priorSchema,
      batch: null,
      batchError: null,
      maxRows: config.maxRows,
    };
    if (!adapter || !health.ok) return { state, read: null };
    const [schema, batch] = await Promise.allSettled([
      adapter.discoverSchema({ mapping }),
      adapter.readBatch({ mapping }, config.batchCode, config.maxRows),
    ]);
    if (schema.status === 'fulfilled') state.schema = schema.value;
    else state.schemaError = codeOf(schema.reason);
    if (batch.status === 'fulfilled') state.batch = batch.value;
    else state.batchError = codeOf(batch.reason);
    return { state, read: state.batch ? { source: side.kind, text: adapter.describeRead({ mapping }) } : null };
  }
}
