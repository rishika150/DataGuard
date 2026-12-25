import type { CheckCode, CheckResultDto, CheckScope } from '@dataguard/contracts';

/** Pure calculations over stored check results. Every function returns null rather than a figure it cannot support. */
export type Result = Omit<CheckResultDto, 'id' | 'runId' | 'createdAt'>;

export interface Ratio {
  part: number;
  whole: number;
  value: number;
}
export interface BalanceStep {
  key: 'missing' | 'unexpected' | 'referenceExcess' | 'downstreamExcess' | 'referenceUnusable' | 'downstreamUnusable';
  label: string;
  delta: number;
  /** Running total before and after this step. */
  from: number;
  to: number;
}
export type RowBalance =
  | { kind: 'exact'; referenceRows: number; downstreamRows: number; net: number; steps: BalanceStep[] }
  | { kind: 'comparison'; referenceRows: number; downstreamRows: number; net: number; reason: string }
  | { kind: 'unavailable'; reason: string };

/** Enough of a result to read a count from. */
export type Counted = Pick<Result, 'code' | 'status' | 'metrics'>;

export const find = (results: readonly Result[], code: CheckCode, scope: CheckScope = 'CROSS_SOURCE') =>
  results.find((r) => r.code === code && r.scope === scope);

/** Only PASS and FAIL state exact figures; WARN is never raised by the counting checks. */
const conclusive = <T extends Counted>(r: T | undefined): r is T => r?.status === 'PASS' || r?.status === 'FAIL';

/** A whole-number metric of a conclusive check, otherwise null. */
export function count(r: Counted | undefined, metric: string): number | null {
  const v = conclusive(r) ? r.metrics[metric] : null;
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

export function ratio(part: number | null, whole: number | null): Ratio | null {
  if (part === null || whole === null || whole <= 0 || part < 0 || part > whole) return null;
  return { part, whole, value: part / whole };
}

export function keyCoverage(results: readonly Result[]): Ratio | null {
  const r = find(results, 'KEY_COVERAGE');
  const [keys, missing] = [count(r, 'referenceKeys'), count(r, 'missing')];
  return keys === null || missing === null ? null : ratio(keys - missing, keys);
}

export function amountAgreement(results: readonly Result[]): Ratio | null {
  const r = find(results, 'AMOUNT_MATCH');
  return ratio(count(r, 'matching'), count(r, 'comparable'));
}

/** Signed: negative when downstream holds fewer rows. */
export function rowDeviation(results: readonly Result[]): { delta: number; value: number } | null {
  const r = find(results, 'ROW_COUNT');
  const [reference, downstream] = [count(r, 'referenceRows'), count(r, 'downstreamRows')];
  if (reference === null || downstream === null || reference === 0) return null;
  return { delta: downstream - reference, value: (downstream - reference) / reference };
}

/** Rounded to two decimals, except that a partial figure is never shown as 0% or 100%. */
export function percent(r: Pick<Ratio, 'value'>): string {
  if (r.value > 0 && r.value < 0.0001) return '<0.01%';
  if (r.value < 1 && r.value > 0.9999) return '>99.99%';
  return `${(r.value * 100).toFixed(2)}%`;
}

/**
 * Explains the row difference. Each side's rows are its distinct keys, plus excess rows of duplicated keys, plus rows
 * without a usable key; the distinct keys differ by the missing and unexpected ones. Steps are returned only when all
 * of these are known and add up to the observed downstream total.
 */
export function rowBalance(results: readonly Result[]): RowBalance {
  const rows = find(results, 'ROW_COUNT');
  const [referenceRows, downstreamRows] = [count(rows, 'referenceRows'), count(rows, 'downstreamRows')];
  if (referenceRows === null || downstreamRows === null) {
    return { kind: 'unavailable', reason: rows ? rows.summary : 'Row counts were not established in this run' };
  }
  const net = downstreamRows - referenceRows;
  const comparison = (reason: string): RowBalance => ({ kind: 'comparison', referenceRows, downstreamRows, net, reason });
  const keys = find(results, 'KEY_COVERAGE');
  const [reference, downstream] = [find(results, 'DUPLICATE_KEYS', 'REFERENCE'), find(results, 'DUPLICATE_KEYS', 'DOWNSTREAM')];
  const parts: [BalanceStep['key'], string, 1 | -1, number | null][] = [
    ['missing', 'Missing orders', -1, count(keys, 'missing')],
    ['unexpected', 'Unexpected orders', 1, count(keys, 'extra')],
    ['referenceExcess', 'Excess reference rows', -1, count(reference, 'excessRows')],
    ['downstreamExcess', 'Excess duplicate rows', 1, count(downstream, 'excessRows')],
    ['referenceUnusable', 'Reference rows without a key', -1, count(reference, 'rowsWithoutKey')],
    ['downstreamUnusable', 'Downstream rows without a key', 1, count(downstream, 'rowsWithoutKey')],
  ];
  const steps: BalanceStep[] = [];
  let total = referenceRows;
  for (const [key, label, sign, size] of parts) {
    if (size === null) return comparison('Key and duplicate checks were not conclusive, so the difference cannot be broken down');
    if (size === 0) continue;
    steps.push({ key, label, delta: sign * size, from: total, to: total + sign * size });
    total += sign * size;
  }
  if (total !== downstreamRows) return comparison('The recorded findings do not add up to the difference, so no breakdown is shown');
  return { kind: 'exact', referenceRows, downstreamRows, net, steps };
}

const n = (v: number) => v.toLocaleString('en-US');
export const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${n(Math.abs(v))}`;

/** The chart's text equivalent. */
export function describeBalance(b: RowBalance): string {
  if (b.kind === 'unavailable') return b.reason;
  const totals = `${n(b.referenceRows)} reference rows, ${n(b.downstreamRows)} downstream rows, net difference ${signed(b.net)}`;
  if (b.kind === 'comparison') return `${totals}. ${b.reason}.`;
  if (b.steps.length === 0) return `${totals}. No missing, unexpected or duplicate rows were found.`;
  return `${totals}: ${b.steps.map((s) => `${signed(s.delta)} ${s.label.toLowerCase()}`).join(', ')}.`;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Ids behind a counting check, or null when the retained evidence does not list every one of them. */
function completeIds(r: Result | undefined): string[] | null {
  if (!conclusive(r)) return null;
  const { sampleIds, sampleTruncated, details } = r.evidence;
  const [ids, total] =
    r.code === 'KEY_COVERAGE'
      ? [[...strings(details.missingIds), ...strings(details.extraIds)], (count(r, 'missing') ?? NaN) + (count(r, 'extra') ?? NaN)]
      : [sampleIds, count(r, r.code === 'AMOUNT_MATCH' ? 'mismatches' : 'duplicateGroups')];
  return !sampleTruncated && new Set(ids).size === total ? ids : null;
}

/**
 * Distinct orders with a missing, unexpected, duplicated or mismatching record. One order can appear in several
 * findings, so the counts are never added: this is null unless every id is present in the evidence.
 */
export function affectedOrders(results: readonly Result[]): number | null {
  const lists = [
    completeIds(find(results, 'KEY_COVERAGE')),
    completeIds(find(results, 'DUPLICATE_KEYS', 'REFERENCE')),
    completeIds(find(results, 'DUPLICATE_KEYS', 'DOWNSTREAM')),
    completeIds(find(results, 'AMOUNT_MATCH')),
  ];
  return lists.some((l) => l === null) ? null : new Set(lists.flatMap((l) => l ?? [])).size;
}

const ORDER_LEVEL: readonly CheckCode[] = ['KEY_COVERAGE', 'DUPLICATE_KEYS', 'AMOUNT_MATCH'];

/** What needs attention, as an order count only when that count covers every finding that did not pass. */
export function reviewStatement(results: readonly Result[]): string {
  if (results.length === 0) return 'No check results are available';
  const open = results.filter((r) => r.status !== 'PASS');
  if (open.length === 0) return 'All checks passed';
  const balance = rowBalance(results);
  const explained = (r: Result) => {
    if (ORDER_LEVEL.includes(r.code)) return true;
    // A row count can also fail against an expected total, which no list of orders explains.
    const expected = r.metrics.expectedRows;
    return r.code === 'ROW_COUNT' && balance.kind === 'exact' && (expected === null || expected === balance.referenceRows);
  };
  const orders = open.every((r) => r.status === 'FAIL' && explained(r)) ? affectedOrders(results) : null;
  if (orders) return orders === 1 ? '1 order needs review' : `${n(orders)} orders need review`;
  return open.length === 1 ? '1 check requires review' : `${n(open.length)} checks require review`;
}
