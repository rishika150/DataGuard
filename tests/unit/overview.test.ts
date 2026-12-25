import type { RunDetailDto, RunDto } from '@dataguard/contracts';
import { evaluate } from '../../apps/api/src/checks/rules';
import { downstreamRows, type OrderRow, referenceRows } from '../../apps/api/src/setup/fixtures';
import { AFFECTED_BATCH, HEALTHY_BATCH } from '../../apps/api/src/sources/catalog';
import { bannerFor, bySeriousness, findingLine, findingText, findingTitle, incidentFinding, originText, otherBatch, summaryText } from '../../apps/web/src/lib/findings';
import { find, type Result, rowBalance } from '../../apps/web/src/lib/reconciliation';
import { waterfall, wrapLabel } from '../../apps/web/src/lib/waterfall';
import { context, down, type RowSpec, side } from '../support/rows';

const CHECKS = (['CONNECTIVITY', 'FIELD_VALIDITY', 'DUPLICATE_KEYS', 'ROW_COUNT', 'KEY_COVERAGE', 'AMOUNT_MATCH'] as const).map((code) => ({ code, version: 1 }));
const evaluated = (r: RowSpec[], d: RowSpec[], overflow = false): Result[] =>
  evaluate(context(side('REFERENCE', r), side('DOWNSTREAM', d, {}, overflow)), CHECKS);
const spec = (rows: OrderRow[]): RowSpec[] => rows.map((r) => ({ id: r.order_id, amount: r.amount_minor }));
const ids = (...list: (string | null)[]): RowSpec[] => list.map((id) => ({ id }));
const affected = evaluated(spec(referenceRows(AFFECTED_BATCH)), spec(downstreamRows(AFFECTED_BATCH)));
const healthy = evaluated(spec(referenceRows(HEALTHY_BATCH)), spec(downstreamRows(HEALTHY_BATCH)));

const names = { reference: 'PostgreSQL', downstream: 'MongoDB' };
const run = (over: Partial<RunDto> = {}) => ({ batchCode: 'batch-1', state: 'COMPLETED', attemptCount: 1, maxAttempts: 3, ...over }) as RunDto;
const banner = (latest: RunDto | null, results: Result[] = [], canStart = true) => bannerFor(latest, results as RunDetailDto['results'], names, canStart);
const headline = (b: { strong: string; rest: string }) => `${b.strong} ${b.rest}`.trim();

describe('overview banner', () => {
  test('affected and healthy batches', () => {
    const bad = banner(run(), affected);
    expect([headline(bad), bad.text, bad.tone]).toEqual(['47 orders need review', '30 missing orders, 12 amount mismatches and 5 duplicate IDs.', 'bad']);
    const good = banner(run(), healthy);
    expect([headline(good), good.text, good.tone]).toEqual([`All ${healthy.length} checks passed`, 'All 10,000 orders have one match with the same amount.', 'good']);
  });
  test('without runs, only people who can start one are told to', () => {
    expect(banner(null).action).toBe('Start the first run');
    expect(banner(null, [], false)).toMatchObject({ action: 'Open runs', text: expect.stringContaining('An operator can start') as string });
  });
  test.each(['QUEUED', 'RUNNING', 'FAILED'] as const)('a %s run never borrows an earlier success', (state) => {
    const b = banner(run({ state }), healthy);
    expect(b.tone).not.toBe('good');
    expect(`${headline(b)} ${b.text}`).not.toMatch(/passed|10,000/);
  });
  test('an execution failure is not described as a data failure', () => {
    expect(banner(run({ state: 'FAILED', attemptCount: 3 }))).toMatchObject({ strong: 'The run', rest: 'did not finish', text: expect.stringContaining('3 of 3 attempts') as string });
  });
  test('an unavailable source is named and nothing is counted', () => {
    const outage = evaluate(context(side('REFERENCE', ids('A')), side('DOWNSTREAM', [], { health: down, batch: null })), CHECKS);
    const b = banner(run(), outage);
    expect(headline(b)).toBe('MongoDB was unavailable');
    expect(b.text).not.toMatch(/orders/);
  });
  test('a partial read is inconclusive', () => {
    const b = banner(run(), evaluated(ids('A'), ids('A'), true));
    expect([b.tone, headline(b)]).toEqual(['warn', expect.stringMatching(/^\d+ checks were inconclusive$/)]);
  });
  test('warnings alone are neither a pass nor a failure', () => {
    const results = healthy.map((r, i) => (i === 0 ? { ...r, status: 'WARN' as const, summary: 'An additional field was found' } : r));
    expect(banner(run(), results)).toMatchObject({ tone: 'warn', strong: '1 warning', text: 'An additional field was found.' });
  });
  test('a completed run without results is not a success', () => {
    expect(banner(run(), []).tone).toBe('warn');
  });
});

describe('findings', () => {
  const only = (r: Result[], d: RowSpec[] | null, code: Result['code']) => find(d ? evaluated([], d) : r, code)!;
  test('titles and lines come from the recorded figures', () => {
    const failed = bySeriousness(affected.filter((r) => r.status !== 'PASS'));
    expect(failed.map((r) => [findingTitle(r, names), findingLine(r, names)])).toEqual([
      ['Missing orders', '30 IDs absent from MongoDB'],
      ['Amount mismatches', '12 of 9,965 comparable orders'],
      ['Duplicate orders', '5 IDs with 5 excess rows'],
      ['Row count', '9,975 rows received, 10,000 in the reference'],
    ]);
    expect(findingText(failed[0]!, names)).toBe('30 order IDs appear in PostgreSQL only. No order IDs appear in MongoDB only.');
    expect(findingText(failed[1]!, names)).toBe('All 12 differences are +101 minor units. 5 IDs were excluded as duplicated or invalid.');
  });
  test('a shared difference is claimed only when every mismatch is listed and equal', () => {
    const uneven = evaluated([{ id: 'A', amount: 5 }, { id: 'B', amount: 5 }], [{ id: 'A', amount: 6 }, { id: 'B', amount: 9 }]);
    expect(findingText(only(uneven, null, 'AMOUNT_MATCH'), names)).toBe('2 of 2 comparable orders have different amounts.');
    const cut = structuredClone(find(affected, 'AMOUNT_MATCH')!);
    cut.metrics.mismatches = 1000;
    expect(findingText(cut, names)).not.toContain('All');
  });
  test('missing and unexpected orders are both named', () => {
    const r = only(evaluated(ids('A', 'B'), ids('B', 'C')), null, 'KEY_COVERAGE');
    expect([findingTitle(r, names), findingLine(r, names)]).toEqual(['Missing and unexpected orders', '1 ID absent from MongoDB, 1 ID absent from PostgreSQL']);
  });
});

describe('wording from recorded fields', () => {
  test('incidents are described without their evidence', () => {
    const r = find(affected, 'KEY_COVERAGE')!;
    const f = incidentFinding({ checkCode: r.code, scope: r.scope, checkStatus: r.status, title: r.summary, metrics: r.metrics });
    expect([findingTitle(f, names), findingLine(f, names)]).toEqual(['Missing orders', '30 IDs absent from MongoDB']);
  });
  test('summaries written by older versions read naturally and keep their figures', () => {
    const old = (summary: string) => summaryText({ code: 'DUPLICATE_KEYS', scope: 'DOWNSTREAM', status: 'FAIL', metrics: {}, summary }, names);
    expect(old('Downstream batch has 5 duplicated key(s) and 1 excess row(s)')).toBe('Downstream batch has 5 duplicated keys and 1 excess row');
    expect(old('1,001 comparable amounts are equal; 1 key(s) excluded')).toBe('1,001 comparable amounts are equal; 1 key excluded');
  });
  test('no rule writes "(s)"', () => {
    for (const r of [...affected, ...healthy]) expect(r.summary).not.toContain('(s)');
  });
  test('the freshness limit is the recorded one', () => {
    const at = (hours: number) => {
      const checks = [{ code: 'FRESHNESS' as const, version: 1 }];
      const [r] = evaluate(context(side('REFERENCE', ids('A')), side('DOWNSTREAM', ids('A')), { freshnessHours: hours }), checks);
      return summaryText({ ...r!, summary: 'older wording' }, names);
    };
    expect(at(24)).toBe('PostgreSQL was updated within 24 hours of the reference time');
    expect(at(6)).toContain('within 6 hours');
  });
  test('another batch is offered only from the same dataset', () => {
    const latest = [['d2', 'b9'], ['d1', 'b1'], ['d1', 'b2']].map(([datasetId, batchId]) => ({ datasetId, batchId })) as Parameters<typeof otherBatch>[0];
    expect(otherBatch(latest, { datasetId: 'd1', batchId: 'b1' })).toMatchObject({ datasetId: 'd1', batchId: 'b2' });
    expect(otherBatch(latest, { datasetId: 'd2', batchId: 'b9' })).toBeUndefined();
  });
  test('every way a proposal can come about has its own label', () => {
    const labels = (['OFF', 'UNAVAILABLE', 'REJECTED', 'LIMITED'] as const).map((aiOutcome) => originText({ origin: 'DETERMINISTIC', model: null, aiOutcome }));
    labels.push(originText({ origin: 'AI', model: 'test-model', aiOutcome: 'PROPOSED' }));
    expect(new Set(labels).size).toBe(5);
    expect(labels.slice(0, 4).every((l) => l.startsWith('Deterministic'))).toBe(true);
    expect(originText({ origin: 'DETERMINISTIC', model: null, aiOutcome: null })).toBe('Deterministic, no AI');
  });
});

describe('waterfall', () => {
  const chart = (r: RowSpec[], d: RowSpec[]) => waterfall(rowBalance(evaluated(r, d)));
  test('golden batch', () => {
    const w = waterfall(rowBalance(affected))!;
    expect(w.bars.map((b) => [b.key, b.from, b.to])).toEqual([['missing', 0, -30], ['downstreamExcess', -30, -25], ['net', 0, -25]]);
    expect(w.ticks).toEqual([0, -10, -20, -30]);
  });
  test('nothing to draw without a difference or an exact breakdown', () => {
    expect(waterfall(rowBalance(healthy))).toBeNull();
    expect(waterfall(rowBalance([]))).toBeNull();
    const odd = structuredClone(affected);
    find(odd, 'KEY_COVERAGE')!.metrics.missing = 29;
    expect(waterfall(rowBalance(odd))).toBeNull();
  });
  test.each<[string, RowSpec[], RowSpec[]]>([
    ['only additions', ids('A'), ids('A', 'B', 'C')],
    ['offsetting findings', ids('A', 'B'), ids('B', 'C')],
    ['every kind of step', ids('A', 'A', 'B', null, 'M'), ids('A', 'B', 'B', 'B', 'X', null, null)],
    ['large totals', ids('Z'), ids('Z', ...Array.from({ length: 3217 }, (_, i) => `N${i}`))],
  ])('%s: bars join up and the axis covers them', (_name, r, d) => {
    const { bars, ticks } = chart(r, d)!;
    bars.slice(1, -1).forEach((b, i) => expect(b.from).toBe(bars[i]!.to));
    expect(bars.at(-1)).toMatchObject({ key: 'net', from: 0, to: d.length - r.length });
    expect(bars.at(-2)!.to).toBe(d.length - r.length);
    const ends = bars.flatMap((b) => [b.from, b.to]);
    expect(ticks).toContain(0);
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(ticks[0]).toBeGreaterThanOrEqual(Math.max(...ends));
    expect(ticks.at(-1)).toBeLessThanOrEqual(Math.min(...ends));
  });
  test('labels wrap between words', () => {
    expect(wrapLabel('Reference rows, no key', 12)).toEqual(['Reference', 'rows, no key']);
  });
});
