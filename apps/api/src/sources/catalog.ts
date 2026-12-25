import type { CheckCode, DatasetMappings, SourceKind } from '@dataguard/contracts';

/** Fixed clock for the synthetic fixtures, so freshness results are reproducible. */
export const DEMO_AS_OF = '2026-12-24T00:00:00.000Z';
export const DATASET_CODE = 'retail-orders';
export const HEALTHY_BATCH = 'demo-healthy';
export const AFFECTED_BATCH = 'demo-affected';
export const DEMO_ROWS = 10_000;
export const MAX_ROWS = 100_000;

export const SOURCES: { code: string; kind: SourceKind; displayName: string; configRef: string; enabled: boolean }[] = [
  { code: 'orders-postgres', kind: 'POSTGRES', displayName: 'Order system (PostgreSQL)', configRef: 'SOURCE_POSTGRES_URL', enabled: true },
  { code: 'warehouse-mongodb', kind: 'MONGODB', displayName: 'Warehouse feed (MongoDB)', configRef: 'SOURCE_MONGODB_URL', enabled: true },
  { code: 'erp-oracle', kind: 'ORACLE', displayName: 'ERP (Oracle, optional)', configRef: 'SOURCE_ORACLE_URL', enabled: false },
];

export const MAPPINGS: DatasetMappings = {
  reference: {
    namespace: 'ops',
    relation: 'orders',
    allowAdditionalFields: true,
    fields: {
      row_id: { field: 'row_id', type: 'string' },
      order_id: { field: 'order_id', type: 'string' },
      batch_id: { field: 'batch_id', type: 'string' },
      business_date: { field: 'business_date', type: 'date' },
      updated_at: { field: 'updated_at', type: 'timestamp' },
      amount_minor: { field: 'amount_minor', type: 'integer' },
      status: { field: 'status', type: 'string' },
    },
  },
  downstream: {
    namespace: 'ops',
    relation: 'orders',
    allowAdditionalFields: true,
    fields: {
      row_id: { field: '_id', type: 'string' },
      order_id: { field: 'order_id', type: 'string' },
      batch_id: { field: 'batch_id', type: 'string' },
      business_date: { field: 'business_date', type: 'string' },
      updated_at: { field: 'updated_at', type: 'timestamp' },
      amount_minor: { field: 'amount_minor', type: 'integer' },
      status: { field: 'status', type: 'string' },
    },
  },
};

export const CHECK_DEFINITIONS: { code: CheckCode; version: number; description: string }[] = [
  { code: 'CONNECTIVITY', version: 1, description: 'Each source answers a ping within the connection time limit' },
  { code: 'SCHEMA_CONTRACT', version: 1, description: 'Required fields exist with the contracted types; drift from the previous snapshot is reported' },
  { code: 'FRESHNESS', version: 1, description: 'The newest valid updated_at is within the freshness limit of the recorded as_of' },
  { code: 'FIELD_VALIDITY', version: 1, description: 'Every row has valid required fields, status, integer amount and timestamps' },
  { code: 'DUPLICATE_KEYS', version: 1, description: 'No business key appears more than once in a batch' },
  { code: 'ROW_COUNT', version: 1, description: 'Physical row totals match each other and the expected count' },
  { code: 'KEY_COVERAGE', version: 1, description: 'Both sources hold the same set of valid business keys' },
  { code: 'AMOUNT_MATCH', version: 1, description: 'Uniquely matched keys carry equal integer amounts' },
];
