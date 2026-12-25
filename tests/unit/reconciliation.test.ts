import type { CheckScope } from '@dataguard/contracts';
import { evaluate } from '../../apps/api/src/checks/rules';
import { downstreamRows, type OrderRow, referenceRows } from '../../apps/api/src/setup/fixtures';
import { AFFECTED_BATCH, HEALTHY_BATCH } from '../../apps/api/src/sources/catalog';
import { evidenceGroups, evidenceStatement } from '../../apps/web/src/lib/evidence';
import {
  affectedOrders, amountAgreement, describeBalance, find, keyCoverage, percent, ratio, type Result, reviewStatement, rowBalance, rowDeviation,
} from '../../apps/web/src/lib/reconciliation';
import { context, down, type RowSpec, side } from '../support/rows';

const CHECKS = (['CONNECTIVITY', 'FIELD_VALIDITY', 'DUPLICATE_KEYS', 'ROW_COUNT', 'KEY_COVERAGE', 'AMOUNT_MATCH'] as const).map((code) => ({ code, version: 1 }));
const evaluated = (r: RowSpec[], d: RowSpec[], overflow = false): Result[] =>
  evaluate(context(side('REFERENCE', r), side('DOWNSTREAM', d, {}, overflow)), CHECKS);
const spec = (rows: OrderRow[]): RowSpec[] => rows.map((r) => ({ id: r.order_id, amount: r.amount_minor }));
const ids = (...list: (string | null)[]): RowSpec[] => list.map((id) => ({ id }));
const range = (count: number, prefix = 'K') => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);
const affected = evaluated(spec(referenceRows(AFFECTED_BATCH)), spec(downstreamRows(AFFECTED_BATCH)));
const healthy = evaluated(spec(referenceRows(HEALTHY_BATCH)), spec(downstreamRows(HEALTHY_BATCH)));

/** The rules define the inputs, so these tests also break if a metric is renamed or changes meaning. */
describe('golden fixtures', () => {
  test('affected batch', () => {
    expect(keyCoverage(affected)).toEqual({ part: 9970, whole: 10_000, value: 0.997 });
    expect(amountAgreement(affected)).toMatchObject({ part: 9953, whole: 9965 });
    expect([percent(keyCoverage(affected)!), percent(amountAgreement(affected)!)]).toEqual(['99.70%', '99.88%']);
    expect(rowDeviation(affected)).toEqual({ delta: -25, value: -0.0025 });
    expect(rowBalance(affected)).toEqual({
      kind: 'exact', referenceRows: 10_000, downstreamRows: 9975, net: -25,
      steps: [
        { key: 'missing', label: 'Missing orders', delta: -30, from: 10_000, to: 9970 },
        { key: 'downstreamExcess', label: 'Excess duplicate rows', delta: 5, from: 9970, to: 9975 },
      ],
    });
    expect(affectedOrders(affected)).toBe(47);
    expect(reviewStatement(affected)).toBe('47 orders need review');
  });
  test('healthy batch', () => {
    expect([percent(keyCoverage(healthy)!), percent(amountAgreement(healthy)!)]).toEqual(['100.00%', '100.00%']);
    expect(rowBalance(healthy)).toMatchObject({ kind: 'exact', net: 0, steps: [] });
    expect([affectedOrders(healthy), reviewStatement(healthy)]).toEqual([0, 'All checks passed']);
  });
});

describe('ratios', () => {
  test.each([[1, 0], [null, 5], [5, null], [-1, 5], [6, 5]])('%p of %p has no ratio', (a, b) => expect(ratio(a, b)).toBeNull());
  test('partial figures are never rounded to 0% or 100%', () => {
    expect([0, 0.00001, 0.5, 0.99999, 1].map((value) => percent({ value }))).toEqual(['0.00%', '<0.01%', '50.00%', '>99.99%', '100.00%']);
  });
  test('missing results, empty batches, unavailable sources and partial reads give no figures', () => {
    const outage = evaluate(context(side('REFERENCE', ids('A')), side('DOWNSTREAM', [], { health: down, batch: null })), CHECKS);
    for (const results of [[], evaluated([], []), outage, evaluated(ids('A'), ids('A'), true)]) {
      expect([keyCoverage(results), amountAgreement(results), rowDeviation(results), affectedOrders(results)]).toEqual([null, null, null, null]);
      expect(rowBalance(results).kind).toBe('unavailable');
      expect(reviewStatement(results)).not.toMatch(/orders?/);
    }
  });
  test('non-numeric and fractional metrics are refused', () => {
    const broken = structuredClone(affected);
    find(broken, 'KEY_COVERAGE')!.metrics.missing = '30';
    find(broken, 'AMOUNT_MATCH')!.metrics.matching = 1.5;
    expect([keyCoverage(broken), amountAgreement(broken), rowBalance(broken).kind]).toEqual([null, null, 'comparison']);
  });
});

describe('row balance', () => {
  test.each<[string, RowSpec[], RowSpec[], [string, number][]]>([
    ['unexpected orders', ids('A'), ids('A', 'B', 'C'), [['unexpected', 2]]],
    ['reference duplicates', ids('A', 'A', 'B'), ids('A', 'B'), [['referenceExcess', -1]]],
    ['rows without a key', ids('A', null, null), ids('A', null), [['referenceUnusable', -2], ['downstreamUnusable', 1]]],
    ['offsetting findings with equal totals', ids('A', 'B'), ids('B', 'C'), [['missing', -1], ['unexpected', 1]]],
    ['everything at once', ids('A', 'A', 'B', null, 'M'), ids('A', 'B', 'B', 'B', 'X', null, null), [['missing', -1], ['unexpected', 1], ['referenceExcess', -1], ['downstreamExcess', 2], ['referenceUnusable', -1], ['downstreamUnusable', 2]]],
  ])('%s are explained exactly', (_name, r, d, steps) => {
    const b = rowBalance(evaluated(r, d));
    if (b.kind !== 'exact') throw new Error(b.kind);
    expect(b.steps.map((s) => [s.key, s.delta])).toEqual(steps);
    expect(r.length + b.steps.reduce((sum, s) => sum + s.delta, 0)).toBe(d.length);
    expect(b.steps.at(-1)!.to).toBe(d.length);
  });
  test('findings that do not add up are compared, not decomposed', () => {
    const odd = structuredClone(affected);
    find(odd, 'KEY_COVERAGE')!.metrics.missing = 29;
    expect(rowBalance(odd)).toMatchObject({ kind: 'comparison', net: -25 });
  });
  test('the text equivalent carries the whole chart', () => {
    expect(describeBalance(rowBalance(affected))).toBe(
      '10,000 reference rows, 9,975 downstream rows, net difference \u221225: \u221230 missing orders, +5 excess duplicate rows.',
    );
  });
});

describe('affected orders', () => {
  test('an order with several findings is counted once', () => {
    // A is duplicated in the reference and missing downstream.
    const results = evaluated(ids('A', 'A', 'B'), ids('B'));
    expect(find(results, 'KEY_COVERAGE')!.metrics.missing).toBe(1);
    expect(find(results, 'DUPLICATE_KEYS', 'REFERENCE')!.metrics.duplicateGroups).toBe(1);
    expect([affectedOrders(results), reviewStatement(results)]).toEqual([1, '1 order needs review']);
  });
  test('truncated evidence falls back to the number of checks', () => {
    const results = evaluated(ids('Z', ...range(60)), ids('Z'));
    expect([affectedOrders(results), reviewStatement(results)]).toEqual([null, '2 checks require review']);
  });
  test('withheld evidence falls back too', () => {
    const results = structuredClone(affected);
    find(results, 'AMOUNT_MATCH')!.evidence = { sampleIds: [], sampleTruncated: false, details: {} };
    expect([affectedOrders(results), reviewStatement(results)]).toEqual([null, '4 checks require review']);
  });
  test('a finding that is not about orders is never expressed in orders', () => {
    const results = structuredClone(affected);
    results.push({ ...results[0]!, code: 'FRESHNESS', status: 'INCONCLUSIVE' });
    expect(reviewStatement(results)).toBe('5 checks require review');
  });
});

describe('evidence presentation', () => {
  const group = (results: Result[], code: Result['code'], scope: CheckScope = 'CROSS_SOURCE') => evidenceGroups(find(results, code, scope)!);
  const all = (g: { rows: string[][] }) => ({ shown: g.rows.length, matching: g.rows.length, filtered: false });
  test('truncated mismatches state the total, the limit and the reach of the filter', () => {
    const keys = range(1000);
    const [g] = group(evaluated(keys.map((id) => ({ id, amount: 100 })), keys.map((id) => ({ id, amount: 99 }))), 'AMOUNT_MATCH');
    expect([g!.total, g!.rows.length, g!.rows[0]]).toEqual([1000, 50, ['K0000', '100', '99', '\u22121']]);
    expect(evidenceStatement(g!, all(g!))).toBe('Showing 50 of 1,000 mismatches. Evidence is limited to the first 50 records.');
    expect(evidenceStatement(g!, { shown: 0, matching: 0, filtered: true })).toBe('0 of 50 listed records match. The 950 other mismatches cannot be searched here.');
  });
  test('complete evidence claims no limit', () => {
    const [g] = group(affected, 'KEY_COVERAGE');
    expect(evidenceStatement(g!, all(g!))).toBe('Showing 30 of 30 missing IDs.');
    expect(group(affected, 'DUPLICATE_KEYS', 'DOWNSTREAM')[0]!.rows[0]).toEqual(['ORD-000031', '2', '+1']);
    expect(group(affected, 'DUPLICATE_KEYS', 'REFERENCE')).toEqual([]);
  });
  test('missing and unexpected ids keep separate totals when both are cut', () => {
    const groups = group(evaluated(ids(...range(80), 'Z'), ids('Z', ...range(70, 'X'))), 'KEY_COVERAGE');
    expect(groups.map((g) => [g.key, g.total, g.rows.length])).toEqual([['missing', 80, 25], ['unexpected', 70, 25]]);
  });
  test('counted but withheld records are not presented as none', () => {
    const r = structuredClone(find(affected, 'AMOUNT_MATCH')!);
    r.evidence = { sampleIds: [], sampleTruncated: false, details: {} };
    const [g] = evidenceGroups(r);
    expect(evidenceStatement(g!, all(g!))).toBe('12 mismatches were counted, but no individual records are available here.');
  });
});
