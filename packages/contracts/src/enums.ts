export const ROLES = ['VIEWER', 'OPERATOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const SOURCE_KINDS = ['POSTGRES', 'MONGODB', 'ORACLE'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const CHECK_CODES = [
  'CONNECTIVITY',
  'SCHEMA_CONTRACT',
  'FRESHNESS',
  'FIELD_VALIDITY',
  'DUPLICATE_KEYS',
  'ROW_COUNT',
  'KEY_COVERAGE',
  'AMOUNT_MATCH',
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

export const CHECK_STATUSES = ['PASS', 'WARN', 'FAIL', 'ERROR', 'INCONCLUSIVE'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const SCOPES = ['REFERENCE', 'DOWNSTREAM', 'CROSS_SOURCE'] as const;
export type CheckScope = (typeof SCOPES)[number];

export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const RUN_STATES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
export type RunState = (typeof RUN_STATES)[number];

export const RUN_TRIGGERS = ['MANUAL', 'SCHEDULED'] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const INCIDENT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const ORDER_STATUSES = ['PLACED', 'CONFIRMED', 'SHIPPED', 'RETURNED', 'CANCELLED'] as const;

export const INVESTIGATION_STATES = ['PROPOSED', 'REJECTED', 'APPROVED', 'EXECUTED', 'FAILED'] as const;
export type InvestigationState = (typeof INVESTIGATION_STATES)[number];

export const PLAN_OPERATIONS = [
  'EXPLAIN_EVIDENCE',
  'CHECK_KEY_COVERAGE',
  'CHECK_DUPLICATES',
  'CHECK_AMOUNT_MISMATCH',
  'CHECK_SCHEMA',
  'CHECK_FRESHNESS',
] as const;
export type PlanOperation = (typeof PLAN_OPERATIONS)[number];

/** Providers with an implemented adapter, plus `off`. */
export const AI_MODES = ['off', 'openai'] as const;
export type AiMode = (typeof AI_MODES)[number];
/**
 * What happened to the model's part in a proposal. OFF: no model configured. UNAVAILABLE: no usable answer arrived.
 * REJECTED: an answer arrived and failed the policy. LIMITED: the usage limit prevented the call.
 */
export const AI_OUTCOMES = ['OFF', 'PROPOSED', 'UNAVAILABLE', 'REJECTED', 'LIMITED'] as const;
export type AiOutcome = (typeof AI_OUTCOMES)[number];

export const AUDIT_ENTITY_TYPES = ['RUN', 'INCIDENT', 'INVESTIGATION', 'SCHEDULE', 'SESSION'] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export const EVIDENCE_CAP = 50;
export const MIN_SCHEDULE_INTERVAL_SECONDS = 60;
export const MAX_SCHEDULE_INTERVAL_SECONDS = 86_400;
