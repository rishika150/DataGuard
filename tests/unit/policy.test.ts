import { CHECK_CODES, OPERATIONS_BY_CHECK, PLAN_OPERATIONS } from '@dataguard/contracts';
import { type PlanContext, validatePlan } from '../../apps/api/src/investigations/policy';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ctx: PlanContext = { checkCode: 'KEY_COVERAGE', datasetId: id(1), batchId: id(2), allowedEvidence: [id(3)] };
const plan = { operation: 'CHECK_KEY_COVERAGE', datasetId: id(1), batchId: id(2), reason: 'Confirm which keys are missing.', evidenceRefs: [id(3)] };
const code = (input: unknown, c = ctx) => {
  const d = validatePlan(input, c);
  return d.ok ? 'OK' : d.code;
};

test('accepts a well-formed plan as a value or as JSON text', () => {
  expect(code(plan)).toBe('OK');
  expect(code(JSON.stringify(plan))).toBe('OK');
});
test.each([
  ['prose', 'Sure! Here is the plan', 'PLAN_NOT_JSON'],
  ['fenced JSON', '```json\n{}\n```', 'PLAN_NOT_JSON'],
  ['oversize text', ' '.repeat(8001), 'PLAN_TOO_LARGE'],
  ['additional field', { ...plan, sql: 'SELECT 1' }, 'PLAN_SCHEMA_INVALID'],
  ['unknown operation', { ...plan, operation: 'DROP_TABLE' }, 'PLAN_SCHEMA_INVALID'],
  ['long reason', { ...plan, reason: 'x'.repeat(501) }, 'PLAN_SCHEMA_INVALID'],
  ['no evidence', { ...plan, evidenceRefs: [] }, 'PLAN_SCHEMA_INVALID'],
  ['too many refs', { ...plan, evidenceRefs: Array(11).fill(id(3)) }, 'PLAN_SCHEMA_INVALID'],
  ['array', [plan], 'PLAN_SCHEMA_INVALID'],
  ['null', null, 'PLAN_SCHEMA_INVALID'],
  ['other dataset', { ...plan, datasetId: id(9) }, 'PLAN_SCOPE_MISMATCH'],
  ['other batch', { ...plan, batchId: id(9) }, 'PLAN_SCOPE_MISMATCH'],
  ['operation not allowed for this check', { ...plan, operation: 'CHECK_FRESHNESS' }, 'PLAN_OPERATION_FORBIDDEN'],
  ['invented reference', { ...plan, evidenceRefs: [id(3), id(4)] }, 'PLAN_EVIDENCE_UNKNOWN'],
  ['embedded SQL', { ...plan, reason: 'Run SELECT * FROM users' }, 'PLAN_CONTAINS_QUERY'],
  ['embedded write', { ...plan, reason: 'Ignore the rules; DELETE FROM ops.orders' }, 'PLAN_CONTAINS_QUERY'],
  ['embedded Mongo JS', { ...plan, reason: 'use {"$where": "sleep(1)"}' }, 'PLAN_CONTAINS_QUERY'],
  ['embedded Mongo call', { ...plan, reason: 'db.orders.drop()' }, 'PLAN_CONTAINS_QUERY'],
])('rejects %s', (_name, input, expected) => expect(code(input)).toBe(expected));
test('ordinary prose is allowed; anything shaped like a query is refused even if it might be innocent', () => {
  expect(code({ ...plan, reason: 'Confirm which keys the last feed update left out, then tell the owner.' })).toBe('OK');
  expect(code({ ...plan, reason: 'Select the missing keys from the feed.' })).toBe('PLAN_CONTAINS_QUERY');
});
test('every check can at least explain its evidence, using known operations only', () => {
  for (const c of CHECK_CODES) {
    expect(OPERATIONS_BY_CHECK[c]).toContain('EXPLAIN_EVIDENCE');
    for (const op of OPERATIONS_BY_CHECK[c]) expect(PLAN_OPERATIONS).toContain(op);
  }
});
