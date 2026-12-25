import type { CheckCode, CheckStatus, Severity } from './enums';

/** Severity of a FAIL/ERROR per check. Deterministic by rule; never model-selected. */
export const BASE_SEVERITY: Readonly<Record<CheckCode, Severity>> = {
  CONNECTIVITY: 'CRITICAL',
  SCHEMA_CONTRACT: 'HIGH',
  KEY_COVERAGE: 'HIGH',
  AMOUNT_MATCH: 'HIGH',
  FRESHNESS: 'MEDIUM',
  FIELD_VALIDITY: 'MEDIUM',
  DUPLICATE_KEYS: 'MEDIUM',
  ROW_COUNT: 'MEDIUM',
};

export function severityFor(code: CheckCode, status: CheckStatus): Severity {
  if (status === 'PASS') return 'INFO';
  if (status === 'WARN') return 'LOW';
  return BASE_SEVERITY[code];
}

const PRECEDENCE: readonly CheckStatus[] = ['ERROR', 'FAIL', 'INCONCLUSIVE', 'WARN', 'PASS'];

/** ERROR > FAIL > INCONCLUSIVE > WARN > PASS. No results is never a PASS. */
export function outcomeOf(statuses: readonly CheckStatus[]): CheckStatus {
  return PRECEDENCE.find((s) => statuses.includes(s)) ?? 'INCONCLUSIVE';
}

/** Default incident policy: one incident per FAIL/ERROR check result per run. */
export function createsIncident(status: CheckStatus): boolean {
  return status === 'FAIL' || status === 'ERROR';
}
