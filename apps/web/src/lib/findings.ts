import type { CheckCode, CheckStatus, DashboardDto, IncidentDto, InvestigationDto, RunDetailDto, RunDto, Severity } from '@dataguard/contracts';
import { affectedOrders, count, type Counted, find, type Result, reviewStatement, signed } from './reconciliation';

/** Engine names used in sentences and column headings. */
export interface SideNames {
  reference: string;
  downstream: string;
}
const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const sideOf = (r: Pick<Result, 'scope'>, names: SideNames) => (r.scope === 'REFERENCE' ? names.reference : r.scope === 'DOWNSTREAM' ? names.downstream : null);

const CHECK_TITLES: Record<CheckCode, string> = {
  CONNECTIVITY: 'Connectivity', SCHEMA_CONTRACT: 'Schema contract', FRESHNESS: 'Freshness', FIELD_VALIDITY: 'Field validity',
  DUPLICATE_KEYS: 'Duplicate keys', ROW_COUNT: 'Row count', KEY_COVERAGE: 'Key coverage', AMOUNT_MATCH: 'Amount match',
};
export function checkName(r: Pick<Result, 'code' | 'scope'>, names: SideNames): string {
  const side = sideOf(r, names);
  return CHECK_TITLES[r.code] + (side ? ` · ${side}` : '');
}

/** The parts of a result that words are built from. Incident lists carry these without the evidence. */
export type Finding = Counted & Pick<Result, 'scope' | 'summary'>;
export const incidentFinding = (i: Pick<IncidentDto, 'checkCode' | 'scope' | 'checkStatus' | 'title' | 'metrics'>): Finding => ({
  code: i.checkCode, scope: i.scope, status: i.checkStatus, summary: i.title, metrics: i.metrics,
});

/** The recorded sentence. Older records wrote "3 row(s)"; only the wording changes, never a figure. */
export function summaryText(r: Finding, names: SideNames): string {
  const hours = r.metrics.maxAgeHours;
  if (r.code === 'FRESHNESS' && r.status === 'PASS' && typeof hours === 'number') {
    return `${sideOf(r, names)} was updated within ${plural(hours, 'hour')} of the reference time`;
  }
  return r.summary.replace(/([\d,]+)((?: [a-z]+)+)\(s\)/g, (_, figure: string, words: string) => figure + words + (figure === '1' ? '' : 's'));
}

/** The latest completed run of another batch in the same dataset. */
export const otherBatch = (latest: DashboardDto['latestByBatch'], run: Pick<RunDto, 'datasetId' | 'batchId'>) =>
  latest.find((b) => b.datasetId === run.datasetId && b.batchId !== run.batchId);

/** Where a proposal came from, including why a configured model was not used. */
export function originText(v: Pick<InvestigationDto, 'origin' | 'model' | 'aiOutcome'>): string {
  if (v.origin === 'AI') return `AI proposal, ${v.model}`;
  switch (v.aiOutcome) {
    case 'UNAVAILABLE':
      return 'Deterministic, AI unavailable';
    case 'REJECTED':
      return 'Deterministic, AI answer rejected';
    case 'LIMITED':
      return 'Deterministic, AI limit reached';
    default:
      return 'Deterministic, no AI';
  }
}

/** A failed check named by what it found. Any other status keeps the check's own name. */
export function findingTitle(r: Finding, names: SideNames): string {
  if (r.status !== 'FAIL') return checkName(r, names);
  switch (r.code) {
    case 'KEY_COVERAGE': {
      const [missing, extra] = [count(r, 'missing'), count(r, 'extra')];
      if (missing && extra) return 'Missing and unexpected orders';
      return extra ? 'Unexpected orders' : 'Missing orders';
    }
    case 'AMOUNT_MATCH':
      return 'Amount mismatches';
    case 'DUPLICATE_KEYS':
      return r.scope === 'REFERENCE' ? `Duplicate orders · ${names.reference}` : 'Duplicate orders';
    default:
      return checkName(r, names);
  }
}

/** One short line for lists. Falls back to the recorded summary whenever a figure is missing. */
export function findingLine(r: Finding, names: SideNames): string {
  const m = (key: string) => count(r, key);
  if (r.status === 'FAIL') {
    if (r.code === 'KEY_COVERAGE') {
      const [missing, extra] = [m('missing'), m('extra')];
      const parts = [
        missing ? `${plural(missing, 'ID')} absent from ${names.downstream}` : '',
        extra ? `${plural(extra, 'ID')} absent from ${names.reference}` : '',
      ].filter(Boolean);
      if (parts.length) return parts.join(', ');
    }
    const [mismatches, comparable] = [m('mismatches'), m('comparable')];
    if (r.code === 'AMOUNT_MATCH' && mismatches !== null && comparable !== null) return `${n(mismatches)} of ${n(comparable)} comparable orders`;
    const [groups, excess] = [m('duplicateGroups'), m('excessRows')];
    if (r.code === 'DUPLICATE_KEYS' && groups !== null && excess !== null) return `${plural(groups, 'ID')} with ${plural(excess, 'excess row')}`;
    const [reference, downstream] = [m('referenceRows'), m('downstreamRows')];
    if (r.code === 'ROW_COUNT' && reference !== null && downstream !== null) return `${n(downstream)} rows received, ${n(reference)} in the reference`;
    const invalid = r.metrics.invalidRows;
    if (r.code === 'FIELD_VALIDITY' && typeof invalid === 'number') return `${plural(invalid, 'invalid row')} in ${sideOf(r, names)}`;
  }
  return summaryText(r, names);
}

/** The explanation above the evidence, built only from this result. */
export function findingText(r: Result, names: SideNames): string {
  if (r.status !== 'FAIL') return `${summaryText(r, names)}.`;
  const m = (key: string) => count(r, key);
  if (r.code === 'KEY_COVERAGE') {
    const [missing, extra] = [m('missing'), m('extra')];
    if (missing === null || extra === null) return `${summaryText(r, names)}.`;
    const part = (v: number, where: string) => `${v === 0 ? 'No' : n(v)} order ${v === 1 ? 'ID appears' : 'IDs appear'} in ${where} only.`;
    return `${part(missing, names.reference)} ${part(extra, names.downstream)}`;
  }
  if (r.code === 'AMOUNT_MATCH') {
    const list = Array.isArray(r.evidence.details.mismatches) ? (r.evidence.details.mismatches as { reference: unknown; downstream: unknown }[]) : [];
    const differences = list.map((x) => (typeof x.reference === 'number' && typeof x.downstream === 'number' ? x.downstream - x.reference : null));
    const [first] = differences;
    const same = differences.length > 1 && differences.length === m('mismatches') && typeof first === 'number' && differences.every((d) => d === first);
    const excluded = (m('excludedDuplicateKeys') ?? 0) + (m('excludedInvalidAmounts') ?? 0);
    return [
      same ? `All ${n(differences.length)} differences are ${signed(first)} minor units.` : `${findingLine(r, names)} have different amounts.`,
      excluded ? `${plural(excluded, 'ID')} ${excluded === 1 ? 'was' : 'were'} excluded as duplicated or invalid.` : '',
    ].filter(Boolean).join(' ');
  }
  if (r.code === 'DUPLICATE_KEYS') return `${findingLine(r, names)} in ${sideOf(r, names)}. Their amounts are not compared, because it is unclear which row is right.`;
  return `${summaryText(r, names)}.`;
}

const STATUS_ORDER: CheckStatus[] = ['ERROR', 'FAIL', 'WARN', 'INCONCLUSIVE', 'PASS'];
const SEVERITY_ORDER: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const CODE_ORDER: CheckCode[] = ['CONNECTIVITY', 'SCHEMA_CONTRACT', 'KEY_COVERAGE', 'AMOUNT_MATCH', 'DUPLICATE_KEYS', 'ROW_COUNT', 'FIELD_VALIDITY', 'FRESHNESS'];

/** Most serious first, in a fixed order. */
export function bySeriousness<T extends Pick<Result, 'status' | 'severity' | 'code'>>(results: readonly T[]): T[] {
  const rank = (r: T) => STATUS_ORDER.indexOf(r.status) * 1000 + SEVERITY_ORDER.indexOf(r.severity) * 100 + CODE_ORDER.indexOf(r.code);
  return [...results].sort((a, b) => rank(a) - rank(b));
}

/** "30 missing orders, 12 amount mismatches and 5 duplicate IDs", from conclusive failures only. */
function breakdown(results: readonly Result[]): string {
  const parts: string[] = [];
  const add = (r: Result | undefined, key: string, one: string, many?: string) => {
    const v = r?.status === 'FAIL' ? count(r, key) : null;
    if (v) parts.push(plural(v, one, many));
  };
  add(find(results, 'KEY_COVERAGE'), 'missing', 'missing order');
  add(find(results, 'KEY_COVERAGE'), 'extra', 'unexpected order');
  add(find(results, 'AMOUNT_MATCH'), 'mismatches', 'amount mismatch', 'amount mismatches');
  add(find(results, 'DUPLICATE_KEYS', 'DOWNSTREAM'), 'duplicateGroups', 'duplicate ID');
  add(find(results, 'DUPLICATE_KEYS', 'REFERENCE'), 'duplicateGroups', 'duplicate reference ID');
  const last = parts.pop();
  if (!last) return '';
  return `${parts.length ? `${parts.join(', ')} and ` : ''}${last}.`;
}

export interface Banner {
  tone: 'good' | 'warn' | 'bad' | 'info';
  /** Emphasised start of the headline, then the remainder. */
  strong: string;
  rest: string;
  text: string;
  action: string;
}

/**
 * The headline for the newest run. It depends on that run alone: an earlier success is never used to describe a run
 * that is queued, running or has failed.
 */
export function bannerFor(latest: RunDto | null, results: RunDetailDto['results'], names: SideNames, canStart: boolean): Banner {
  if (!latest) {
    return {
      tone: 'info', strong: 'No runs', rest: 'yet',
      text: canStart ? 'Start a run to compare a batch between the two sources.' : 'An operator can start a run to compare a batch between the two sources.',
      action: canStart ? 'Start the first run' : 'Open runs',
    };
  }
  const batch = latest.batchCode;
  if (latest.state === 'QUEUED') {
    return { tone: 'info', strong: 'Run queued', rest: '', text: `${batch} is waiting for a worker. No results exist for it yet.`, action: 'View run' };
  }
  if (latest.state === 'RUNNING') {
    return { tone: 'info', strong: 'Run in progress', rest: '', text: `Checks on ${batch} are running. Results appear when all of them have finished.`, action: 'View run' };
  }
  if (latest.state === 'FAILED') {
    const attempts = `${latest.attemptCount} of ${latest.maxAttempts} attempts were used`;
    return { tone: 'bad', strong: 'The run', rest: 'did not finish', text: `${batch} has no check results; ${attempts}. This says nothing about the data itself.`, action: 'Review the run' };
  }
  const total = results.length;
  const having = (s: CheckStatus) => results.filter((r) => r.status === s);
  const firstSummary = (s: CheckStatus) => having(s).slice(0, 1).map((r) => summaryText(r, names)).join('');
  if (total === 0) return { tone: 'warn', strong: 'Run completed', rest: 'without results', text: `No check results are available for ${batch}.`, action: 'Review the run' };
  const down = having('ERROR').filter((r) => r.code === 'CONNECTIVITY');
  const inconclusive = having('INCONCLUSIVE').length;
  const undecided = inconclusive ? `${plural(inconclusive, 'check')} could not reach a conclusion.` : '';
  if (down.length) {
    const sources = down.map((r) => sideOf(r, names)).join(' and ');
    return { tone: 'bad', strong: sources, rest: `${down.length === 1 ? 'was' : 'were'} unavailable`, text: `The data could not be compared. ${undecided}`.trim(), action: 'Review latest run' };
  }
  if (having('ERROR').length) {
    return { tone: 'bad', strong: plural(having('ERROR').length, 'check'), rest: 'could not run', text: `${firstSummary('ERROR')}. ${undecided}`.trim(), action: 'Review latest run' };
  }
  if (having('FAIL').length) {
    const [, strong = '', rest = ''] = /^(\S+ \S+) (.*)$/.exec(reviewStatement(results)) ?? [];
    return { tone: 'bad', strong, rest, text: [breakdown(results) || `${firstSummary('FAIL')}.`, undecided].filter(Boolean).join(' '), action: 'Review latest run' };
  }
  if (inconclusive) {
    return { tone: 'warn', strong: plural(inconclusive, 'check'), rest: inconclusive === 1 ? 'was inconclusive' : 'were inconclusive', text: `${firstSummary('INCONCLUSIVE')}.`, action: 'Review latest run' };
  }
  if (having('WARN').length) {
    return { tone: 'warn', strong: plural(having('WARN').length, 'warning'), rest: 'to review', text: `${firstSummary('WARN')}.`, action: 'Review latest run' };
  }
  return { tone: 'good', strong: `All ${n(total)} checks`, rest: 'passed', text: healthyText(results, batch), action: 'View latest run' };
}

export function healthyText(results: readonly Result[], batch: string): string {
  const amounts = find(results, 'AMOUNT_MATCH');
  const keys = count(find(results, 'KEY_COVERAGE'), 'referenceKeys');
  const everyKey = keys !== null && count(amounts, 'matching') === keys && affectedOrders(results) === 0;
  return everyKey ? `All ${n(keys)} orders have one match with the same amount.` : `No discrepancy was found in ${batch}.`;
}
