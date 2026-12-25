import {
  CHECK_CODES,
  type CheckCode,
  type CheckScope,
  createsIncident,
  outcomeOf,
  severityFor,
} from '@dataguard/contracts';
import { evaluate, type RuleContext } from '../../apps/api/src/checks/rules';
import { AS_OF_MS, context, down, MISSING, NULL, type RowSpec, side, snapshot } from '../support/rows';

const HOUR = 3_600_000;
const ids = (...list: string[]): RowSpec[] => list.map((id) => ({ id }));
const pair = (r: RowSpec[], d: RowSpec[], extra: Partial<RuleContext> = {}) => context(side('REFERENCE', r), side('DOWNSTREAM', d), extra);
function check(ctx: RuleContext, code: CheckCode, scope: CheckScope = 'CROSS_SOURCE') {
  const found = evaluate(ctx, [{ code, version: 1 }]).find((r) => r.scope === scope);
  if (!found) throw new Error(`no ${code} result for ${scope}`);
  return found;
}

describe('severity, outcome and incident policy', () => {
  test('severity is fixed per rule', () => {
    expect(Object.fromEntries(CHECK_CODES.map((c) => [c, severityFor(c, 'FAIL')]))).toEqual({
      CONNECTIVITY: 'CRITICAL',
      SCHEMA_CONTRACT: 'HIGH',
      FRESHNESS: 'MEDIUM',
      FIELD_VALIDITY: 'MEDIUM',
      DUPLICATE_KEYS: 'MEDIUM',
      ROW_COUNT: 'MEDIUM',
      KEY_COVERAGE: 'HIGH',
      AMOUNT_MATCH: 'HIGH',
    });
    expect(severityFor('SCHEMA_CONTRACT', 'WARN')).toBe('LOW');
    expect(severityFor('KEY_COVERAGE', 'PASS')).toBe('INFO');
  });
  test('outcome precedence is ERROR > FAIL > INCONCLUSIVE > WARN > PASS', () => {
    expect(outcomeOf(['PASS', 'WARN', 'INCONCLUSIVE', 'FAIL', 'ERROR'])).toBe('ERROR');
    expect(outcomeOf(['PASS', 'WARN', 'INCONCLUSIVE', 'FAIL'])).toBe('FAIL');
    expect(outcomeOf(['PASS', 'WARN', 'INCONCLUSIVE'])).toBe('INCONCLUSIVE');
    expect(outcomeOf(['PASS', 'WARN'])).toBe('WARN');
    expect(outcomeOf(['PASS'])).toBe('PASS');
    expect(outcomeOf([])).toBe('INCONCLUSIVE');
  });
  test('only FAIL and ERROR open incidents', () => {
    expect((['PASS', 'WARN', 'INCONCLUSIVE', 'FAIL', 'ERROR'] as const).filter(createsIncident)).toEqual(['FAIL', 'ERROR']);
  });
});

describe('key coverage and duplicates', () => {
  test('missing and extra keys are found independently of equal totals', () => {
    const ctx = pair(ids('A', 'B', 'C'), ids('B', 'C', 'X'));
    expect(check(ctx, 'ROW_COUNT').status).toBe('PASS');
    const r = check(ctx, 'KEY_COVERAGE');
    expect(r).toMatchObject({ status: 'FAIL', severity: 'HIGH', metrics: { missing: 1, extra: 1 } });
    expect(r.evidence.details).toMatchObject({ missingIds: ['A'], extraIds: ['X'] });
  });
  test('evidence is capped at 50 ids and still shows both directions', () => {
    const many = Array.from({ length: 80 }, (_, i) => `M${String(i).padStart(3, '0')}`);
    const r = check(pair(ids(...many, 'Z'), ids('Z', 'X1', 'X2')), 'KEY_COVERAGE');
    expect(r.metrics).toMatchObject({ missing: 80, extra: 2 });
    expect(r.evidence.sampleIds).toHaveLength(50);
    expect(r.evidence.sampleIds).toEqual(expect.arrayContaining(['X1', 'X2']));
    expect(r.evidence.sampleTruncated).toBe(true);
  });
  test('duplicate groups and excess rows are distinct numbers', () => {
    const r = check(pair(ids('A', 'B'), ids('A', 'A', 'A', 'B', 'B')), 'DUPLICATE_KEYS', 'DOWNSTREAM');
    expect(r).toMatchObject({ status: 'FAIL', metrics: { duplicateGroups: 2, excessRows: 3, distinctKeys: 2 } });
  });
  test('one empty side fails; two empty sides are inconclusive', () => {
    expect(check(pair(ids('A'), []), 'KEY_COVERAGE')).toMatchObject({ status: 'FAIL', metrics: { missing: 1 } });
    expect(check(pair([], []), 'KEY_COVERAGE').status).toBe('INCONCLUSIVE');
  });
});

describe('row count', () => {
  test('both sides empty is never healthy', () => {
    expect(check(pair([], []), 'ROW_COUNT').status).toBe('INCONCLUSIVE');
    expect(check(pair([], [], { expectedCount: 10 }), 'ROW_COUNT').status).toBe('FAIL');
  });
  test('equal totals that differ from the expected count fail', () => {
    const r = check(pair(ids('A'), ids('A'), { expectedCount: 2 }), 'ROW_COUNT');
    expect(r).toMatchObject({ status: 'FAIL', metrics: { delta: 0, expectedRows: 2 } });
  });
});

describe('amount match', () => {
  test('excludes duplicated and invalid keys and reports them', () => {
    const ctx = pair(
      [{ id: 'A', amount: 1 }, { id: 'B', amount: 2 }, { id: 'C', amount: 3 }, { id: 'D', amount: 4 }],
      [
        { id: 'A', amount: 1 },
        { id: 'B', amount: 99 },
        { id: 'B', amount: 98 },
        { id: 'C', override: { amount_minor: { type: 'float', value: 3 } } },
        { id: 'D', amount: 5 },
      ],
    );
    const r = check(ctx, 'AMOUNT_MATCH');
    expect(r.metrics).toEqual({ comparable: 2, matching: 1, mismatches: 1, excludedDuplicateKeys: 1, excludedInvalidAmounts: 1 });
    expect(r.evidence.details.mismatches).toEqual([{ orderId: 'D', reference: 4, downstream: 5 }]);
  });
  test('no comparable key is inconclusive, not a pass', () => {
    expect(check(pair(ids('A'), ids('B')), 'AMOUNT_MATCH').status).toBe('INCONCLUSIVE');
    expect(check(pair(ids('A', 'A'), ids('A')), 'AMOUNT_MATCH').status).toBe('INCONCLUSIVE');
  });
});

describe('freshness uses the recorded as_of', () => {
  const at = (ms: number) => check(pair([{ at: AS_OF_MS + ms }], ids('A')), 'FRESHNESS', 'REFERENCE').status;
  test('boundaries', () => {
    expect(at(-24 * HOUR)).toBe('PASS');
    expect(at(-24 * HOUR - 1000)).toBe('FAIL');
    expect(at(HOUR)).toBe('FAIL');
  });
  test('invalid timestamps never pass', () => {
    const bad = { override: { updated_at: NULL } };
    expect(check(pair([bad], ids('A')), 'FRESHNESS', 'REFERENCE').status).toBe('INCONCLUSIVE');
    const some = check(pair([bad, { id: 'B' }], ids('A')), 'FRESHNESS', 'REFERENCE');
    expect(some).toMatchObject({ status: 'INCONCLUSIVE', metrics: { invalidTimestamps: 1 } });
  });
});

describe('field validity', () => {
  test.each([
    ['null key', { order_id: NULL }, 'order_id:NULL_FIELD'],
    ['missing field', { status: MISSING }, 'status:MISSING_FIELD'],
    ['blank key', { order_id: { type: 'string' as const, value: ' ' } }, 'order_id:INVALID_KEY'],
    ['unknown status', { status: { type: 'string' as const, value: 'LOST' } }, 'status:INVALID_STATUS'],
    ['negative amount', { amount_minor: { type: 'integer' as const, value: -1n } }, 'amount_minor:INVALID_AMOUNT'],
    ['unsafe amount', { amount_minor: { type: 'integer' as const, value: 2n ** 53n } }, 'amount_minor:UNSAFE_AMOUNT'],
    ['numeric text amount', { amount_minor: { type: 'string' as const, value: '12' } }, 'amount_minor:INVALID_TYPE'],
    ['impossible date', { business_date: { type: 'date' as const, value: '2026-02-30' } }, 'business_date:INVALID_DATE'],
    ['infinite timestamp', { updated_at: { type: 'timestamp' as const, value: NaN } }, 'updated_at:INVALID_TIMESTAMP'],
  ])('%s fails', (_name, override, issue) => {
    const r = check(pair([{ override }, { id: 'B' }], ids('B')), 'FIELD_VALIDITY', 'REFERENCE');
    expect(r).toMatchObject({ status: 'FAIL', metrics: { rows: 2, invalidRows: 1 } });
    expect(r.evidence.details.issues).toEqual({ [issue]: 1 });
  });
});

describe('schema contract', () => {
  const schema = (change?: (t: Record<string, string>) => void, prior?: (t: Record<string, string>) => void) =>
    check(
      context(
        side('REFERENCE', ids('A'), { schema: snapshot('REFERENCE', change), priorSchema: prior ? snapshot('REFERENCE', prior) : null }),
        side('DOWNSTREAM', ids('A')),
      ),
      'SCHEMA_CONTRACT',
      'REFERENCE',
    );
  test('match passes; additional field warns; missing and retyped fields fail', () => {
    expect(schema().status).toBe('PASS');
    expect(schema((t) => (t.note = 'string'))).toMatchObject({ status: 'WARN', severity: 'LOW', metrics: { additionalFields: 1 } });
    expect(schema((t) => delete t.status)).toMatchObject({ status: 'FAIL', metrics: { missingFields: 1 } });
    expect(schema((t) => (t.amount_minor = 'decimal'))).toMatchObject({ status: 'FAIL', metrics: { typeMismatches: 1 } });
  });
  test('drift from the previous snapshot is reported even when the contract still holds', () => {
    const r = schema(undefined, (t) => (t.legacy = 'string'));
    expect(r).toMatchObject({ status: 'WARN', metrics: { driftDetected: true } });
    expect(r.evidence.details.drift).toEqual({ added: [], removed: ['legacy'], retyped: [] });
  });
  test('one bad document in the batch fails even when the sample looks right', () => {
    const ctx = pair(ids('A'), [{ id: 'A' }, { id: 'B', override: { status: MISSING } }]);
    expect(check(ctx, 'SCHEMA_CONTRACT', 'DOWNSTREAM')).toMatchObject({ status: 'FAIL', metrics: { missingFields: 1 } });
  });
});

describe('unavailable, unreadable and oversize sources', () => {
  const all = CHECK_CODES.map((code) => ({ code, version: 1 }));
  const statuses = (ctx: RuleContext) => Object.fromEntries(evaluate(ctx, all).map((r) => [`${r.code}:${r.scope}`, r.status]));
  test('a down source yields one ERROR; its dependants are inconclusive and the other source is still checked', () => {
    const s = statuses(context(side('REFERENCE', ids('A')), side('DOWNSTREAM', [], { health: down, schema: null, batch: null })));
    expect(Object.entries(s).filter(([, v]) => v === 'ERROR').map(([k]) => k)).toEqual(['CONNECTIVITY:DOWNSTREAM']);
    expect(s).toMatchObject({
      'FIELD_VALIDITY:REFERENCE': 'PASS',
      'DUPLICATE_KEYS:REFERENCE': 'PASS',
      'FIELD_VALIDITY:DOWNSTREAM': 'INCONCLUSIVE',
      'KEY_COVERAGE:CROSS_SOURCE': 'INCONCLUSIVE',
      'ROW_COUNT:CROSS_SOURCE': 'INCONCLUSIVE',
      'AMOUNT_MATCH:CROSS_SOURCE': 'INCONCLUSIVE',
    });
  });
  test('a failed batch read on a reachable source is one ERROR', () => {
    const s = statuses(context(side('REFERENCE', ids('A')), side('DOWNSTREAM', [], { batch: null, batchError: 'PERMISSION_DENIED' })));
    expect(Object.entries(s).filter(([, v]) => v === 'ERROR').map(([k]) => k)).toEqual(['FIELD_VALIDITY:DOWNSTREAM']);
  });
  test('overflow makes every row-based check inconclusive', () => {
    const s = statuses(context(side('REFERENCE', ids('A'), {}, true), side('DOWNSTREAM', ids('A'))));
    for (const k of ['FRESHNESS:REFERENCE', 'FIELD_VALIDITY:REFERENCE', 'DUPLICATE_KEYS:REFERENCE', 'ROW_COUNT:CROSS_SOURCE', 'KEY_COVERAGE:CROSS_SOURCE', 'AMOUNT_MATCH:CROSS_SOURCE']) {
      expect([k, s[k]]).toEqual([k, 'INCONCLUSIVE']);
    }
  });
});
