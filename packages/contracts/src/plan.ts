import { z } from 'zod';
import type { CheckCode, PlanOperation } from './enums';
import { PLAN_OPERATIONS } from './enums';
import { uuid } from './requests';

/** The only shape a proposal may take, whether server- or model-generated. */
export const planSchema = z.strictObject({
  operation: z.enum(PLAN_OPERATIONS),
  datasetId: uuid,
  batchId: uuid,
  reason: z.string().trim().min(1).max(500),
  evidenceRefs: z.array(uuid).min(1).max(10),
});
export type InvestigationPlan = z.infer<typeof planSchema>;

/** Operations permitted for an incident, by the check that raised it. First entry is the default. */
export const OPERATIONS_BY_CHECK: Readonly<Record<CheckCode, readonly PlanOperation[]>> = {
  CONNECTIVITY: ['EXPLAIN_EVIDENCE'],
  SCHEMA_CONTRACT: ['CHECK_SCHEMA', 'EXPLAIN_EVIDENCE'],
  FRESHNESS: ['CHECK_FRESHNESS', 'EXPLAIN_EVIDENCE'],
  FIELD_VALIDITY: ['CHECK_SCHEMA', 'EXPLAIN_EVIDENCE'],
  DUPLICATE_KEYS: ['CHECK_DUPLICATES', 'EXPLAIN_EVIDENCE'],
  ROW_COUNT: ['CHECK_KEY_COVERAGE', 'CHECK_DUPLICATES', 'EXPLAIN_EVIDENCE'],
  KEY_COVERAGE: ['CHECK_KEY_COVERAGE', 'CHECK_DUPLICATES', 'EXPLAIN_EVIDENCE'],
  AMOUNT_MATCH: ['CHECK_AMOUNT_MISMATCH', 'EXPLAIN_EVIDENCE'],
};

/** Deterministic check each diagnostic operation re-runs; null means persisted evidence only. */
export const CHECK_BY_OPERATION: Readonly<Record<PlanOperation, CheckCode | null>> = {
  EXPLAIN_EVIDENCE: null,
  CHECK_KEY_COVERAGE: 'KEY_COVERAGE',
  CHECK_DUPLICATES: 'DUPLICATE_KEYS',
  CHECK_AMOUNT_MISMATCH: 'AMOUNT_MATCH',
  CHECK_SCHEMA: 'SCHEMA_CONTRACT',
  CHECK_FRESHNESS: 'FRESHNESS',
};
