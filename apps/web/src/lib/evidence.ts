import type { CheckResultDto } from '@dataguard/contracts';

type Result = Pick<CheckResultDto, 'code' | 'metrics' | 'evidence'>;

/** One list of affected records behind a check result. */
export interface EvidenceGroup {
  key: 'missing' | 'unexpected' | 'duplicates' | 'mismatches' | 'invalid' | 'issues' | 'schema';
  title: string;
  /** Plural noun used in sentences. */
  noun: string;
  columns: string[];
  /** The first cell identifies the record. Rows with one cell are plain ids. */
  rows: string[][];
  /** Total found by the check, which can exceed the rows kept as evidence. Null when the check did not record it. */
  total: number | null;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? v.toLocaleString('en-US') : 'n/a');
const record = (v: unknown) => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const sentence = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replaceAll('_', ' ');
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toLocaleString('en-US')}`;

export function evidenceGroups(r: Result, names = { reference: 'Reference', downstream: 'Downstream' }): EvidenceGroup[] {
  const { sampleIds, details } = r.evidence;
  const total = (key: string) => {
    const v = r.metrics[key];
    return typeof v === 'number' ? v : null;
  };
  const ids = (values: unknown[]) => values.map((v) => [text(v)]);
  const groups: EvidenceGroup[] = [];
  switch (r.code) {
    case 'KEY_COVERAGE':
      groups.push(
        { key: 'missing', title: 'Missing orders', noun: 'missing IDs', columns: ['Order ID'], rows: ids(list(details.missingIds)), total: total('missing') },
        { key: 'unexpected', title: 'Unexpected orders', noun: 'unexpected IDs', columns: ['Order ID'], rows: ids(list(details.extraIds)), total: total('extra') },
      );
      break;
    case 'DUPLICATE_KEYS': {
      const occurrences = record(details.occurrences);
      const rows = sampleIds.map((id) => {
        const c = occurrences[id];
        return [id, text(c), typeof c === 'number' ? signed(c - 1) : 'n/a'];
      });
      groups.push({ key: 'duplicates', title: 'Duplicate groups', noun: 'duplicate groups', columns: ['Order ID', 'Rows', 'Excess rows'], rows, total: total('duplicateGroups') });
      break;
    }
    case 'AMOUNT_MATCH': {
      const rows = list(details.mismatches).map((m) => {
        const { orderId, reference, downstream } = record(m);
        const difference = typeof reference === 'number' && typeof downstream === 'number' ? signed(downstream - reference) : 'n/a';
        return [text(orderId), text(reference), text(downstream), difference];
      });
      groups.push({
        key: 'mismatches', title: 'Amount mismatches', noun: 'mismatches', rows, total: total('mismatches'),
        columns: ['Order ID', `${names.reference} (minor units)`, `${names.downstream} (minor units)`, 'Difference'],
      });
      break;
    }
    case 'FIELD_VALIDITY': {
      groups.push({ key: 'invalid', title: 'Invalid records', noun: 'invalid rows', columns: ['Order ID or row'], rows: ids(sampleIds), total: total('invalidRows') });
      const issues = Object.entries(record(details.issues)).map(([key, c]) => [key.split(':')[0] ?? key, sentence(key.split(':')[1] ?? ''), text(c)]);
      groups.push({ key: 'issues', title: 'Problems by field', noun: 'kinds of problem', columns: ['Field', 'Problem', 'Rows'], rows: issues, total: issues.length });
      break;
    }
    case 'SCHEMA_CONTRACT': {
      const rows = [
        ...list(details.missing).map((f) => [text(f), 'Missing', 'Required by the contract']),
        ...Object.entries(record(details.typeChanged)).map(([f, c]) => [f, 'Type differs', `Expected ${text(record(c).expected)}, observed ${list(record(c).observed).map(text).join(', ')}`]),
        ...list(details.additional).map((f) => [text(f), 'Additional', 'Not part of the contract']),
      ];
      const parts = [total('missingFields'), total('typeMismatches'), total('additionalFields')];
      const sum = parts.reduce<number | null>((a, b) => (a === null || b === null ? null : a + b), 0);
      groups.push({ key: 'schema', title: 'Schema differences', noun: 'schema differences', columns: ['Field', 'Finding', 'Detail'], rows, total: sum });
      break;
    }
  }
  return groups.filter((g) => g.rows.length > 0 || (g.total ?? 0) > 0);
}

const n = (v: number) => v.toLocaleString('en-US');

/** States how many records exist, how many were kept, and how many are on screen. */
export function evidenceStatement(g: Pick<EvidenceGroup, 'noun' | 'rows' | 'total'>, view: { shown: number; matching: number; filtered: boolean }): string {
  const kept = g.rows.length;
  const total = g.total;
  if (kept === 0) return `${total === null ? 'Some' : n(total)} ${g.noun} were counted, but no individual records are available here.`;
  const limited = total === null || total > kept;
  const limit = limited ? ` Evidence is limited to the first ${n(kept)} records.` : '';
  if (view.filtered) {
    const scope = limited ? ` The ${total === null ? 'remaining' : n(total - kept)} other ${g.noun} cannot be searched here.` : '';
    return `${n(view.matching)} of ${n(kept)} listed records match.${scope}`;
  }
  const shown = `Showing ${n(view.shown)} of ${total === null ? `at least ${n(kept)}` : n(total)} ${g.noun}.`;
  return shown + limit;
}
