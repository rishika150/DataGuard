import { CANONICAL_FIELDS, type HealthResult, type SchemaSnapshot } from '@dataguard/contracts';
import { MAPPINGS } from '../../apps/api/src/sources/catalog';
import { BatchBuilder, fingerprint, type Observed } from '../../apps/api/src/sources/normalize';
import type { RuleContext, SideScope, SideState } from '../../apps/api/src/checks/rules';

export const AS_OF_MS = Date.parse('2026-12-24T00:00:00Z');
export const ok: HealthResult = { ok: true, latencyMs: 1, checkedAt: '2026-12-24T00:00:00Z', errorCode: null };
export const down: HealthResult = { ...ok, ok: false, errorCode: 'UNREACHABLE' };

type Raw = Record<(typeof CANONICAL_FIELDS)[number], Observed>;
export type RowSpec = { id?: string | null; amount?: number; at?: number; override?: Partial<Raw> };
export const MISSING: Observed = { type: 'missing', value: null };
export const NULL: Observed = { type: 'null', value: null };

let serial = 0;
export function side(scope: SideScope, specs: RowSpec[], extra: Partial<SideState> = {}, overflow = false): SideState {
  const mapping = scope === 'REFERENCE' ? MAPPINGS.reference : MAPPINGS.downstream;
  const builder = new BatchBuilder(mapping);
  for (const s of specs) {
    builder.add({
      row_id: { type: 'string', value: `r${++serial}` },
      order_id: s.id === null ? NULL : { type: 'string', value: s.id ?? `A${serial}` },
      batch_id: { type: 'string', value: 'b' },
      business_date: { type: mapping.fields.business_date.type, value: '2026-12-23' },
      updated_at: { type: 'timestamp', value: s.at ?? AS_OF_MS - 3_600_000 },
      amount_minor: { type: 'integer', value: BigInt(s.amount ?? 100) },
      status: { type: 'string', value: 'PLACED' },
      ...s.override,
    });
  }
  return {
    scope,
    mapping,
    health: ok,
    schema: snapshot(scope),
    schemaError: null,
    priorSchema: null,
    // Mongo-like: the collection sample cannot speak for the batch, so the batch has its own.
    batchSchema: scope === 'DOWNSTREAM' ? snapshot(scope) : null,
    batchSchemaError: null,
    priorBatchSchema: null,
    batch: builder.finish(overflow, 1),
    batchError: null,
    maxRows: 100_000,
    ...extra,
  };
}

export function snapshot(scope: SideScope, change: (types: Record<string, string>) => void = () => undefined): SchemaSnapshot {
  const mapping = scope === 'REFERENCE' ? MAPPINGS.reference : MAPPINGS.downstream;
  const types: Record<string, string> = Object.fromEntries(CANONICAL_FIELDS.map((f) => [mapping.fields[f].field, mapping.fields[f].type]));
  change(types);
  const fields = Object.entries(types).map(([name, type]) => ({ name, types: [type as never], nullable: true }));
  return {
    fields,
    fingerprint: fingerprint(fields),
    sampling:
      scope === 'REFERENCE'
        ? { method: 'INFORMATION_SCHEMA', inferred: false, sampleSize: null, sampleLimit: null, note: '' }
        : { method: 'BOUNDED_SAMPLE', inferred: true, sampleSize: 200, sampleLimit: 200, note: '' },
  };
}

export const context = (reference: SideState, downstream: SideState, extra: Partial<RuleContext> = {}): RuleContext => ({
  reference,
  downstream,
  asOf: AS_OF_MS,
  freshnessHours: 24,
  expectedCount: null,
  ...extra,
});
