import {
  CANONICAL_FIELDS,
  type CheckCode,
  type CheckResultDto,
  type CheckScope,
  type CheckStatus,
  EVIDENCE_CAP,
  type Evidence,
  type HealthResult,
  type MetricValue,
  type SchemaSnapshot,
  severityFor,
  type SideMapping,
} from '@dataguard/contracts';
import type { CanonicalBatch, SourceErrorCode } from '../sources/types';

export type CheckOutput = Omit<CheckResultDto, 'id' | 'runId' | 'createdAt'>;
export type SideScope = Exclude<CheckScope, 'CROSS_SOURCE'>;
type Finding = Pick<CheckOutput, 'status' | 'summary'> & {
  metrics?: Record<string, MetricValue>;
  ids?: Iterable<string>;
  details?: Record<string, unknown>;
};

/** Everything learned about one source. A null value always comes with an error or a failed health. */
export interface SideState {
  scope: SideScope;
  mapping: SideMapping;
  health: HealthResult;
  /** Whole relation or collection. Speaks for a given batch only when the source declares its schema. */
  schema: SchemaSnapshot | null;
  schemaError: SourceErrorCode | null;
  priorSchema: SchemaSnapshot | null;
  /** Bounded sample of the scoped batch; null when the source declares its schema. */
  batchSchema: SchemaSnapshot | null;
  batchSchemaError: SourceErrorCode | null;
  priorBatchSchema: SchemaSnapshot | null;
  batch: CanonicalBatch | null;
  batchError: SourceErrorCode | null;
  maxRows: number;
}
export interface RuleContext {
  reference: SideState;
  downstream: SideState;
  /** Epoch milliseconds recorded for the run. */
  asOf: number;
  freshnessHours: number;
  expectedCount: number | null;
}

const LABEL: Record<SideScope, string> = { REFERENCE: 'Reference', DOWNSTREAM: 'Downstream' };
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const inconclusive = (summary: string, metrics?: Record<string, MetricValue>): Finding => ({ status: 'INCONCLUSIVE', summary, metrics });

function evidence(ids: Iterable<string> = [], details: Record<string, unknown> = {}): Evidence {
  const sampleIds: string[] = [];
  let truncated = false;
  for (const id of ids) {
    if (sampleIds.length === EVIDENCE_CAP) {
      truncated = true;
      break;
    }
    sampleIds.push(id);
  }
  return { sampleIds, sampleTruncated: truncated, details };
}

/** Why a side's rows cannot support an exact statement, or null when they can. */
function rowsUnavailable(s: SideState): string | null {
  const label = LABEL[s.scope];
  if (!s.health.ok) return `${label} source is unavailable (${s.health.errorCode ?? 'UNKNOWN'})`;
  if (!s.batch) return `${label} batch could not be read (${s.batchError ?? 'UNKNOWN'})`;
  if (s.batch.overflow) {
    return `${label} batch exceeds the ${n(s.maxRows)}-row safety cap, so an exact result cannot be established`;
  }
  return null;
}
const rowsOf = (s: SideState) => s.batch?.rows ?? [];

function connectivity(s: SideState): Finding {
  const metrics = { latencyMs: Math.round(s.health.latencyMs * 10) / 10, errorCode: s.health.errorCode };
  return s.health.ok
    ? { status: 'PASS', summary: `${LABEL[s.scope]} source responded`, metrics }
    : { status: 'ERROR', summary: `${LABEL[s.scope]} source is unavailable (${s.health.errorCode ?? 'UNKNOWN'})`, metrics };
}

type Coverage = 'FULL' | 'PARTIAL' | 'EMPTY' | 'NONE';

/** How much of the scoped batch was inspected row by row. */
function coverageOf(s: SideState): Coverage {
  if (!s.batch) return 'NONE';
  if (s.batch.overflow) return 'PARTIAL';
  return s.batch.rows.length === 0 ? 'EMPTY' : 'FULL';
}

/**
 * Two levels of evidence: metadata that governs the batch (a declared catalog, or a sample of this batch), and the
 * batch's own rows. A violation seen at either level is a FAIL. Anything better than INCONCLUSIVE needs every row.
 */
function schemaContract(s: SideState): Finding {
  const label = LABEL[s.scope];
  if (!s.health.ok) return inconclusive(`${label} source is unavailable, so its schema was not inspected`);
  const declared = s.schema && !s.schema.sampling.inferred ? s.schema : null;
  // A collection-wide sample mixes batches, so it is reported but never judged against this batch.
  const governing = declared ?? s.batchSchema;
  const byName = new Map((governing?.fields ?? []).map((f) => [f.name, f]));
  const hasMetadata = byName.size > 0;
  const coverage = coverageOf(s);
  const missing = new Set<string>();
  const typeChanged: Record<string, { expected: string; observed: string[] }> = {};
  for (const canonical of CANONICAL_FIELDS) {
    const { field, type } = s.mapping.fields[canonical];
    const census = s.batch?.observedTypes[canonical] ?? {};
    const found = byName.get(field);
    if ((hasMetadata && !found) || (census.missing ?? 0) > 0) missing.add(field);
    const observed = new Set<string>([...(found?.types ?? []), ...Object.keys(census)]);
    observed.delete('missing');
    observed.delete('null');
    if ([...observed].some((t) => t !== type)) typeChanged[field] = { expected: type, observed: [...observed].sort() };
  }
  const known = new Set(CANONICAL_FIELDS.map((c) => s.mapping.fields[c].field));
  const additional = [...byName.keys()].filter((name) => !known.has(name));
  const drift = governing && hasMetadata ? driftBetween(declared ? s.priorSchema : s.priorBatchSchema, governing) : null;
  const collectionDrift = !declared && s.schema ? driftBetween(s.priorSchema, s.schema) : null;
  const changed = Object.keys(typeChanged).length;
  const rowsChecked = rowsOf(s).length;
  const metrics = {
    requiredFields: CANONICAL_FIELDS.length,
    missingFields: missing.size,
    typeMismatches: changed,
    additionalFields: additional.length,
    driftDetected: drift !== null,
    collectionDriftDetected: collectionDrift !== null,
    metadataLevel: declared ? 'DECLARED_CATALOG' : governing ? 'BATCH_SAMPLE' : 'NONE',
    sampleSize: governing?.sampling.sampleSize ?? null,
    batchCoverage: coverage,
    batchRowsChecked: rowsChecked,
  };
  const details = {
    missing: [...missing],
    typeChanged,
    additional: additional.slice(0, EVIDENCE_CAP),
    drift,
    collectionDrift,
    sampling: governing?.sampling ?? null,
    fingerprint: governing?.fingerprint ?? null,
  };
  const forbidden = s.mapping.allowAdditionalFields ? 0 : additional.length;
  if (missing.size || changed || forbidden) {
    const parts = [
      missing.size && `${plural(missing.size, 'required field')} missing`,
      changed && `${plural(changed, 'field type differs', 'field types differ')} from the contract`,
      forbidden && `${plural(forbidden, 'field')} not permitted by the contract`,
    ].filter(Boolean);
    const partial = coverage === 'FULL' ? '' : '. The batch was not fully checked, so there may be more';
    return { status: 'FAIL', summary: `${label} schema: ${parts.join('; ')}${partial}`, metrics, details };
  }
  if (!governing) {
    const code = (s.schema ? s.batchSchemaError : s.schemaError) ?? 'UNKNOWN';
    return { status: 'ERROR', summary: `${label} schema could not be read (${code})`, metrics, details };
  }
  if (coverage !== 'FULL') {
    const metadata = !hasMetadata
      ? ''
      : declared
        ? `${label} catalog metadata matches the contract, but the batch was not verified: `
        : `${n(governing.sampling.sampleSize ?? 0)} sampled ${label.toLowerCase()} documents match the contract, but the batch was not verified: `;
    const reason = rowsUnavailable(s) ?? `${label} batch has no rows to check`;
    return { status: 'INCONCLUSIVE', summary: metadata + reason, metrics, details };
  }
  const verified = declared
    ? `${label} schema matches the contract in the catalog and in all ${n(rowsChecked)} batch rows`
    : `${label} required fields match the contract in all ${n(rowsChecked)} batch rows`;
  if (additional.length || drift) {
    const what = additional.length ? `${plural(additional.length, 'additional field is', 'additional fields are')} present` : 'the schema changed since the previous snapshot';
    return { status: 'WARN', summary: `${verified}, but ${what}`, metrics, details };
  }
  const basis = declared ? '' : `; other fields were sampled from ${n(governing.sampling.sampleSize ?? 0)} of them`;
  return { status: 'PASS', summary: verified + basis, metrics, details };
}

export function driftBetween(prior: SchemaSnapshot | null, current: SchemaSnapshot) {
  if (!prior || prior.fingerprint === current.fingerprint) return null;
  const shape = (s: SchemaSnapshot) => new Map(s.fields.map((f) => [f.name, [...f.types].sort().join('|')]));
  const [before, after] = [shape(prior), shape(current)];
  return {
    added: [...after.keys()].filter((k) => !before.has(k)).slice(0, EVIDENCE_CAP),
    removed: [...before.keys()].filter((k) => !after.has(k)).slice(0, EVIDENCE_CAP),
    retyped: [...after.keys()].filter((k) => before.has(k) && before.get(k) !== after.get(k)).slice(0, EVIDENCE_CAP),
  };
}

function freshness(s: SideState, ctx: RuleContext): Finding {
  const blocked = rowsUnavailable(s);
  if (blocked) return inconclusive(blocked);
  const label = LABEL[s.scope];
  const rows = rowsOf(s);
  let latest = -Infinity;
  let invalid = 0;
  for (const r of rows) {
    if (r.updatedAt === null) invalid += 1;
    else if (r.updatedAt > latest) latest = r.updatedAt;
  }
  const base = { asOf: new Date(ctx.asOf).toISOString(), maxAgeHours: ctx.freshnessHours, invalidTimestamps: invalid };
  if (latest === -Infinity) return inconclusive(`${label} batch has no valid updated_at to measure`, base);
  const ageHours = (ctx.asOf - latest) / 3_600_000;
  const metrics = { ...base, latestUpdatedAt: new Date(latest).toISOString(), ageHours: Math.round(ageHours * 100) / 100 };
  if (latest > ctx.asOf + FUTURE_TOLERANCE_MS) {
    return { status: 'FAIL', summary: `${label} batch contains updates later than the reference time`, metrics };
  }
  if (ageHours > ctx.freshnessHours) {
    return { status: 'FAIL', summary: `${label} data was ${plural(metrics.ageHours, 'hour')} old at the reference time; the limit is ${plural(ctx.freshnessHours, 'hour')}`, metrics };
  }
  if (invalid > 0) return inconclusive(`${label} batch has ${plural(invalid, 'row')} without a valid updated_at`, metrics);
  return { status: 'PASS', summary: `${label} data was updated within ${plural(ctx.freshnessHours, 'hour')} of the reference time`, metrics };
}

function fieldValidity(s: SideState): Finding {
  // This check owns the batch read, so a failed read on a reachable source is its ERROR, reported once.
  if (s.health.ok && !s.batch) {
    return { status: 'ERROR', summary: `${LABEL[s.scope]} batch could not be read (${s.batchError ?? 'UNKNOWN'})` };
  }
  const blocked = rowsUnavailable(s);
  if (blocked) return inconclusive(blocked);
  const rows = rowsOf(s);
  if (rows.length === 0) return inconclusive(`${LABEL[s.scope]} batch has no rows to validate`, { rows: 0, invalidRows: 0 });
  const issues: Record<string, number> = {};
  const ids: string[] = [];
  let invalidRows = 0;
  for (const r of rows) {
    const found = Object.entries(r.issues);
    if (found.length === 0) continue;
    invalidRows += 1;
    for (const [field, issue] of found) issues[`${field}:${issue}`] = (issues[`${field}:${issue}`] ?? 0) + 1;
    if (ids.length <= EVIDENCE_CAP) ids.push(r.orderId ?? `row:${r.rowId ?? 'unknown'}`);
  }
  const metrics = { rows: rows.length, invalidRows };
  return invalidRows > 0
    ? { status: 'FAIL', summary: `${LABEL[s.scope]} batch has ${plural(invalidRows, 'invalid row')}`, metrics, ids, details: { issues } }
    : { status: 'PASS', summary: `All ${n(rows.length)} ${LABEL[s.scope].toLowerCase()} rows are valid`, metrics };
}

/** Occurrences per valid key, plus the number of rows that have no usable key. */
function keyIndex(s: SideState) {
  const counts = new Map<string, number>();
  let unusable = 0;
  for (const r of rowsOf(s)) {
    if (r.orderId === null) unusable += 1;
    else counts.set(r.orderId, (counts.get(r.orderId) ?? 0) + 1);
  }
  const duplicates = [...counts].filter(([, c]) => c > 1);
  return { counts, unusable, duplicates };
}

function duplicateKeys(s: SideState): Finding {
  const blocked = rowsUnavailable(s);
  if (blocked) return inconclusive(blocked);
  const { counts, unusable, duplicates } = keyIndex(s);
  const excessRows = duplicates.reduce((sum, [, c]) => sum + c - 1, 0);
  const metrics = { distinctKeys: counts.size, duplicateGroups: duplicates.length, excessRows, rowsWithoutKey: unusable };
  if (counts.size === 0) return inconclusive(`${LABEL[s.scope]} batch has no valid keys to inspect`, metrics);
  if (duplicates.length === 0) return { status: 'PASS', summary: `${LABEL[s.scope]} keys are unique`, metrics };
  return {
    status: 'FAIL',
    summary: `${LABEL[s.scope]} batch has ${plural(duplicates.length, 'duplicated key')} and ${plural(excessRows, 'excess row')}`,
    metrics,
    ids: duplicates.map(([id]) => id),
    details: { occurrences: Object.fromEntries(duplicates.slice(0, EVIDENCE_CAP)) },
  };
}

function crossBlocked(ctx: RuleContext): string | null {
  const reasons = [rowsUnavailable(ctx.reference), rowsUnavailable(ctx.downstream)].filter((r) => r !== null);
  return reasons.length ? reasons.join('; ') : null;
}

function rowCount(ctx: RuleContext): Finding {
  const blocked = crossBlocked(ctx);
  if (blocked) return inconclusive(blocked);
  const reference = rowsOf(ctx.reference).length;
  const downstream = rowsOf(ctx.downstream).length;
  const delta = downstream - reference;
  const metrics = { referenceRows: reference, downstreamRows: downstream, delta, expectedRows: ctx.expectedCount };
  const matchesExpected = ctx.expectedCount === null || (reference === ctx.expectedCount && downstream === ctx.expectedCount);
  if (delta !== 0 || !matchesExpected) {
    const expected = ctx.expectedCount === null ? '' : ` (expected ${n(ctx.expectedCount)})`;
    return {
      status: 'FAIL',
      summary: `Reference has ${n(reference)} rows and downstream has ${n(downstream)}${expected}; delta ${delta}`,
      metrics,
    };
  }
  if (reference === 0) return inconclusive('Both batches are empty; that is not evidence of health', metrics);
  return { status: 'PASS', summary: `Both sources hold ${n(reference)} rows`, metrics };
}

function keyCoverage(ctx: RuleContext): Finding {
  const blocked = crossBlocked(ctx);
  if (blocked) return inconclusive(blocked);
  const ref = keyIndex(ctx.reference);
  const down = keyIndex(ctx.downstream);
  const missing = [...ref.counts.keys()].filter((k) => !down.counts.has(k)).sort();
  const extra = [...down.counts.keys()].filter((k) => !ref.counts.has(k)).sort();
  const ambiguous = new Set([...ref.duplicates, ...down.duplicates].map(([k]) => k));
  const metrics = {
    referenceKeys: ref.counts.size,
    downstreamKeys: down.counts.size,
    missing: missing.length,
    extra: extra.length,
    ambiguousKeys: ambiguous.size,
    rowsWithoutKey: ref.unusable + down.unusable,
  };
  if (ref.counts.size === 0 && down.counts.size === 0) return inconclusive('Neither batch has valid keys to compare', metrics);
  if (missing.length === 0 && extra.length === 0) {
    return { status: 'PASS', summary: `Both sources hold the same ${n(ref.counts.size)} keys`, metrics };
  }
  // Reserve room for each side so that many missing keys cannot hide the extra ones.
  const missingRoom = Math.max(EVIDENCE_CAP - extra.length, EVIDENCE_CAP / 2);
  const missingIds = missing.slice(0, missingRoom);
  const extraIds = extra.slice(0, EVIDENCE_CAP - missingIds.length);
  return {
    status: 'FAIL',
    summary: `${plural(missing.length, 'key')} missing downstream and ${n(extra.length)} unexpected`,
    metrics,
    ids: [...missingIds, ...extraIds],
    details: {
      missingIds,
      extraIds,
      truncated: missingIds.length < missing.length || extraIds.length < extra.length,
    },
  };
}

function amountMatch(ctx: RuleContext): Finding {
  const blocked = crossBlocked(ctx);
  if (blocked) return inconclusive(blocked);
  const ref = keyIndex(ctx.reference);
  const down = keyIndex(ctx.downstream);
  const downstreamAmount = new Map<string, number | null>();
  for (const r of rowsOf(ctx.downstream)) if (r.orderId !== null) downstreamAmount.set(r.orderId, r.amountMinor);
  let comparable = 0;
  let excludedDuplicateKeys = 0;
  let excludedInvalidAmounts = 0;
  const mismatches: { orderId: string; reference: number; downstream: number }[] = [];
  const seen = new Set<string>();
  for (const r of rowsOf(ctx.reference)) {
    const id = r.orderId;
    if (id === null || seen.has(id) || !down.counts.has(id)) continue;
    seen.add(id);
    if (ref.counts.get(id) !== 1 || down.counts.get(id) !== 1) {
      excludedDuplicateKeys += 1;
      continue;
    }
    const other = downstreamAmount.get(id) ?? null;
    if (r.amountMinor === null || other === null) {
      excludedInvalidAmounts += 1;
      continue;
    }
    comparable += 1;
    if (r.amountMinor !== other) mismatches.push({ orderId: id, reference: r.amountMinor, downstream: other });
  }
  const metrics = {
    comparable,
    matching: comparable - mismatches.length,
    mismatches: mismatches.length,
    excludedDuplicateKeys,
    excludedInvalidAmounts,
  };
  const excluded = excludedDuplicateKeys + excludedInvalidAmounts;
  const note = excluded ? `; ${plural(excluded, 'key')} excluded as duplicated or invalid` : '';
  if (comparable === 0) return inconclusive(`No uniquely matched keys with valid amounts to compare${note}`, metrics);
  if (mismatches.length === 0) return { status: 'PASS', summary: `${n(comparable)} comparable amounts are equal${note}`, metrics };
  return {
    status: 'FAIL',
    summary: `${n(mismatches.length)} of ${n(comparable)} comparable amounts differ${note}`,
    metrics,
    ids: mismatches.map((m) => m.orderId),
    details: { mismatches: mismatches.slice(0, EVIDENCE_CAP) },
  };
}

const PER_SIDE: Partial<Record<CheckCode, (s: SideState, ctx: RuleContext) => Finding>> = {
  CONNECTIVITY: connectivity,
  SCHEMA_CONTRACT: schemaContract,
  FRESHNESS: freshness,
  FIELD_VALIDITY: fieldValidity,
  DUPLICATE_KEYS: duplicateKeys,
};
const CROSS: Partial<Record<CheckCode, (ctx: RuleContext) => Finding>> = {
  ROW_COUNT: rowCount,
  KEY_COVERAGE: keyCoverage,
  AMOUNT_MATCH: amountMatch,
};

/**
 * Pure evaluation: same context, same findings. Only durations vary. They cover rule evaluation alone, on the monotonic
 * clock; the time a source took to answer is the latencyMs metric of CONNECTIVITY.
 */
export function evaluate(ctx: RuleContext, checks: readonly { code: CheckCode; version: number }[]): CheckOutput[] {
  const out: CheckOutput[] = [];
  const emit = (code: CheckCode, version: number, scope: CheckScope, rule: () => Finding) => {
    const started = performance.now();
    const f = rule();
    const status: CheckStatus = f.status;
    const ev = evidence(f.ids, f.details);
    if (f.details?.truncated === true) ev.sampleTruncated = true;
    out.push({
      code,
      scope,
      status,
      severity: severityFor(code, status),
      summary: f.summary,
      metrics: f.metrics ?? {},
      evidence: ev,
      durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      ruleVersion: version,
    });
  };
  for (const { code, version } of checks) {
    const side = PER_SIDE[code];
    const cross = CROSS[code];
    if (side) {
      for (const s of [ctx.reference, ctx.downstream]) {
        emit(code, version, s.scope, () => side(s, ctx));
      }
    }
    if (cross) emit(code, version, 'CROSS_SOURCE', () => cross(ctx));
  }
  return out;
}
