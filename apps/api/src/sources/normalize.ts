import { createHash } from 'node:crypto';
import {
  CANONICAL_FIELDS,
  type CanonicalField,
  type ObservedType,
  ORDER_STATUSES,
  type SchemaField,
  type SideMapping,
} from '@dataguard/contracts';
import type { CanonicalBatch, CanonicalRow, FieldIssue } from './types';

/** A driver value reduced to the shared vocabulary: integers as bigint, instants as epoch ms. */
export interface Observed {
  type: ObservedType;
  value: unknown;
}

const KEY = /^\S(?:.{0,126}\S)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_INSTANT = Date.UTC(2000, 0, 1);
const MAX_INSTANT = Date.UTC(2100, 0, 1);
const STATUSES = new Set<string>(ORDER_STATUSES);

export const isCalendarDate = (s: string): boolean => {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

function check(field: CanonicalField, value: unknown): FieldIssue | null {
  switch (field) {
    case 'row_id':
    case 'order_id':
    case 'batch_id':
      return KEY.test(String(value)) ? null : 'INVALID_KEY';
    case 'business_date':
      return isCalendarDate(String(value)) ? null : 'INVALID_DATE';
    case 'updated_at':
      return typeof value === 'number' && value >= MIN_INSTANT && value < MAX_INSTANT ? null : 'INVALID_TIMESTAMP';
    case 'amount_minor':
      if (typeof value !== 'bigint') return 'INVALID_TYPE';
      if (value < 0n) return 'INVALID_AMOUNT';
      return value <= BigInt(Number.MAX_SAFE_INTEGER) ? null : 'UNSAFE_AMOUNT';
    case 'status':
      return STATUSES.has(String(value)) ? null : 'INVALID_STATUS';
  }
}

/** Builds canonical rows and the batch-wide type census from adapter observations. */
export class BatchBuilder {
  private readonly rows: CanonicalRow[] = [];
  private readonly observedTypes = Object.fromEntries(
    CANONICAL_FIELDS.map((f) => [f, {}]),
  ) as CanonicalBatch['observedTypes'];

  constructor(private readonly mapping: SideMapping) {}

  add(raw: Record<CanonicalField, Observed>): void {
    const issues: CanonicalRow['issues'] = {};
    const valid: Partial<Record<CanonicalField, unknown>> = {};
    for (const field of CANONICAL_FIELDS) {
      const { type, value } = raw[field];
      const census = this.observedTypes[field];
      census[type] = (census[type] ?? 0) + 1;
      let issue: FieldIssue | null;
      if (type === 'missing') issue = 'MISSING_FIELD';
      else if (type === 'null') issue = 'NULL_FIELD';
      else if (type !== this.mapping.fields[field].type) issue = 'INVALID_TYPE';
      else issue = check(field, value);
      if (issue) issues[field] = issue;
      else valid[field] = value;
    }
    const text = (f: CanonicalField) => (typeof valid[f] === 'string' ? valid[f] : null);
    this.rows.push({
      rowId: text('row_id'),
      orderId: text('order_id'),
      businessDate: text('business_date'),
      updatedAt: (valid.updated_at as number | undefined) ?? null,
      amountMinor: valid.amount_minor === undefined ? null : Number(valid.amount_minor),
      status: text('status'),
      issues,
    });
  }

  finish(overflow: boolean, readMs: number): CanonicalBatch {
    return { rows: this.rows, overflow, observedTypes: this.observedTypes, readMs };
  }
}

/** Names and non-null types only, so nullability seen in a sample cannot masquerade as drift. */
export function fingerprint(fields: SchemaField[]): string {
  const shape = fields.map((f) => `${f.name}:${[...f.types].sort().join('|')}`).sort();
  return createHash('sha256').update(shape.join('\n')).digest('hex');
}
