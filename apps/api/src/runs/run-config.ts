import { CHECK_CODES, datasetMappingsSchema, SOURCE_KINDS, type SchemaSnapshot, type SourceKind } from '@dataguard/contracts';
import { z } from 'zod';
import type { PriorSchema, PriorSchemas, RunConfig } from '../checks/engine';
import type { Queryable } from '../common/db';

/** Stored configuration that cannot be executed. Retrying does not help until someone corrects it. */
export class InvalidConfigurationError extends Error {
  constructor() {
    super('The stored dataset configuration is invalid');
    this.name = 'InvalidConfigurationError';
  }
}

const side = z.object({ sourceId: z.guid(), kind: z.enum(SOURCE_KINDS), configRef: z.string() });
export const runConfigSchema: z.ZodType<RunConfig> = z.object({
  datasetId: z.guid(),
  batchCode: z.string().min(1),
  expectedCount: z.int().positive().nullable(),
  maxRows: z.int().positive(),
  freshnessHours: z.int().positive(),
  mappings: datasetMappingsSchema,
  reference: side,
  downstream: side,
  checks: z.array(z.object({ code: z.enum(CHECK_CODES), version: z.int() })),
});

interface ConfigRow {
  dataset_id: string;
  mappings: unknown;
  max_rows: number;
  freshness_hours: number;
  batch_code: string;
  as_of: string | null;
  expected_count: number | null;
  ref_id: string;
  ref_kind: SourceKind;
  ref_config: string;
  down_id: string;
  down_kind: SourceKind;
  down_config: string;
}

/** Resolves ids to server-side configuration and freezes it, so later catalog edits cannot alter a queued run. */
export async function freezeConfig(
  q: Queryable,
  datasetId: string,
  batchId: string,
): Promise<{ config: RunConfig; asOf: string | null } | null> {
  const [row] = await q.query<ConfigRow>(
    `SELECT d.id AS dataset_id, d.mappings, d.max_rows, d.freshness_hours, b.batch_code, b.as_of, b.expected_count,
       r.id AS ref_id, r.kind AS ref_kind, r.config_ref AS ref_config,
       s.id AS down_id, s.kind AS down_kind, s.config_ref AS down_config
     FROM batches b
     JOIN datasets d ON d.id = b.dataset_id
     JOIN sources r ON r.id = d.reference_source_id
     JOIN sources s ON s.id = d.downstream_source_id
     WHERE d.id = $1 AND b.id = $2`,
    [datasetId, batchId],
  );
  if (!row) return null;
  const checks = await q.query<RunConfig['checks'][number]>(
    `SELECT code, version FROM check_definitions WHERE enabled
     ORDER BY array_position(ARRAY['CONNECTIVITY','SCHEMA_CONTRACT','FRESHNESS','FIELD_VALIDITY','DUPLICATE_KEYS',
       'ROW_COUNT','KEY_COVERAGE','AMOUNT_MATCH'], code)`,
  );
  const config = runConfigSchema.safeParse({
    datasetId: row.dataset_id,
    batchCode: row.batch_code,
    expectedCount: row.expected_count,
    maxRows: row.max_rows,
    freshnessHours: row.freshness_hours,
    mappings: row.mappings,
    reference: { sourceId: row.ref_id, kind: row.ref_kind, configRef: row.ref_config },
    downstream: { sourceId: row.down_id, kind: row.down_kind, configRef: row.down_config },
    checks,
  });
  if (!config.success) throw new InvalidConfigurationError();
  return { asOf: row.as_of, config: config.data };
}

export async function latestSchemas(q: Queryable, config: RunConfig, batchId: string): Promise<PriorSchemas> {
  const load = async (sourceId: string, batch: string | null): Promise<SchemaSnapshot | null> => {
    const [row] = await q.query<SchemaSnapshot>(
      `SELECT schema_json AS fields, fingerprint, sampling_info AS sampling FROM schema_snapshots
       WHERE source_id = $1 AND dataset_id = $2 AND batch_id IS NOT DISTINCT FROM $3 ORDER BY observed_at DESC, id LIMIT 1`,
      [sourceId, config.datasetId, batch],
    );
    return row ?? null;
  };
  const both = async (sourceId: string): Promise<PriorSchema> => {
    const [source, batch] = await Promise.all([load(sourceId, null), load(sourceId, batchId)]);
    return { source, batch };
  };
  const [REFERENCE, DOWNSTREAM] = await Promise.all([both(config.reference.sourceId), both(config.downstream.sourceId)]);
  return { REFERENCE, DOWNSTREAM };
}
