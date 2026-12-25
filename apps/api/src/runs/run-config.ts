import { datasetMappingsSchema, type SchemaSnapshot, type SourceKind } from '@dataguard/contracts';
import type { PriorSchemas, RunConfig } from '../checks/engine';
import type { Queryable } from '../common/db';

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
  return {
    asOf: row.as_of,
    config: {
      datasetId: row.dataset_id,
      batchCode: row.batch_code,
      expectedCount: row.expected_count,
      maxRows: row.max_rows,
      freshnessHours: row.freshness_hours,
      mappings: datasetMappingsSchema.parse(row.mappings),
      reference: { sourceId: row.ref_id, kind: row.ref_kind, configRef: row.ref_config },
      downstream: { sourceId: row.down_id, kind: row.down_kind, configRef: row.down_config },
      checks,
    },
  };
}

export async function latestSchemas(q: Queryable, config: RunConfig): Promise<PriorSchemas> {
  const load = async (sourceId: string): Promise<SchemaSnapshot | null> => {
    const [row] = await q.query<SchemaSnapshot>(
      `SELECT schema_json AS fields, fingerprint, sampling_info AS sampling FROM schema_snapshots
       WHERE source_id = $1 AND dataset_id = $2 ORDER BY observed_at DESC, id LIMIT 1`,
      [sourceId, config.datasetId],
    );
    return row ?? null;
  };
  const [REFERENCE, DOWNSTREAM] = await Promise.all([load(config.reference.sourceId), load(config.downstream.sourceId)]);
  return { REFERENCE, DOWNSTREAM };
}
