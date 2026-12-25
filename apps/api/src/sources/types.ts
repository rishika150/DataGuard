import type { CanonicalField, HealthResult, ObservedType, SchemaSnapshot, SideMapping, SourceKind } from '@dataguard/contracts';

export type FieldIssue =
  | 'MISSING_FIELD'
  | 'NULL_FIELD'
  | 'INVALID_TYPE'
  | 'INVALID_KEY'
  | 'INVALID_STATUS'
  | 'INVALID_AMOUNT'
  | 'UNSAFE_AMOUNT'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_DATE';

/** A field is null when it is absent or invalid; `issues` says why. Values are never coerced. */
export interface CanonicalRow {
  rowId: string | null;
  orderId: string | null;
  businessDate: string | null;
  updatedAt: number | null;
  amountMinor: number | null;
  status: string | null;
  issues: Partial<Record<CanonicalField, FieldIssue>>;
}

export interface CanonicalBatch {
  rows: CanonicalRow[];
  /** True when the source holds more than `limit` rows; `rows` is then incomplete. */
  overflow: boolean;
  /** Observed type counts per mapped field across every row that was read. */
  observedTypes: Record<CanonicalField, Partial<Record<ObservedType, number>>>;
  readMs: number;
}

export interface ConfiguredDataset {
  mapping: SideMapping;
}

export interface ReadContext {
  /** Aborting cancels the read and releases its connection; the call then rejects with the abort reason. */
  signal?: AbortSignal;
  /** Receives each statement after the source has answered it, with placeholders in place of bound values. */
  onRead?: (statement: string) => void;
}

export interface SourceAdapter {
  readonly kind: SourceKind;
  health(ctx?: ReadContext): Promise<HealthResult>;
  /** Metadata for the whole relation or collection, regardless of batch. */
  discoverSchema(dataset: ConfiguredDataset, ctx?: ReadContext): Promise<SchemaSnapshot>;
  /** Bounded sample of one batch, or null when the source declares a schema that already governs every row. */
  sampleBatchSchema(dataset: ConfiguredDataset, batchId: string, ctx?: ReadContext): Promise<SchemaSnapshot | null>;
  readBatch(dataset: ConfiguredDataset, batchId: string, limit: number, ctx?: ReadContext): Promise<CanonicalBatch>;
  close(): Promise<void>;
}

export type SourceErrorCode =
  | 'NOT_CONFIGURED'
  | 'UNREACHABLE'
  | 'AUTH_FAILED'
  | 'TIMEOUT'
  | 'PERMISSION_DENIED'
  | 'RELATION_MISSING'
  | 'QUERY_FAILED';

const MESSAGES: Record<SourceErrorCode, string> = {
  NOT_CONFIGURED: 'The source has no configured connection',
  UNREACHABLE: 'The source could not be reached',
  AUTH_FAILED: 'The source rejected the configured credentials',
  TIMEOUT: 'The source did not respond within the time limit',
  PERMISSION_DENIED: 'The configured account may not read this dataset',
  RELATION_MISSING: 'The configured relation does not exist',
  QUERY_FAILED: 'The source could not complete the read',
};

/** Carries a category only. The driver error is deliberately not attached. */
export class SourceError extends Error {
  constructor(readonly code: SourceErrorCode) {
    super(MESSAGES[code]);
    this.name = 'SourceError';
  }
}
