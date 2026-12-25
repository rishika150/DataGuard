import type { CheckCode, CheckResultDto, DeterministicReport } from '@dataguard/contracts';
import type { RunConfig } from '../checks/engine';

const EXPLANATIONS: Record<CheckCode, string> = {
  CONNECTIVITY: 'The source did not answer within the time limit, so nothing about its data was established in this run.',
  SCHEMA_CONTRACT: 'The fields observed in the source do not satisfy the configured contract. Consumers that rely on those fields may fail or misread data.',
  FRESHNESS: 'The newest valid update in the batch falls outside the configured window measured from the recorded as_of time.',
  FIELD_VALIDITY: 'Some rows have a missing, null, wrongly typed or out-of-range required field. They are excluded from comparisons that need that field.',
  DUPLICATE_KEYS: 'The same business key occurs on more than one physical row. Those keys are ambiguous, so their amounts are not compared.',
  ROW_COUNT: 'Physical row totals differ. A total can hide offsetting problems: missing rows lower it and duplicate rows raise it, so use key coverage to see which records are affected.',
  KEY_COVERAGE: 'The sets of business keys differ between the sources. Missing keys exist only in the reference; extra keys exist only downstream.',
  AMOUNT_MATCH: 'Keys found exactly once in both sources carry different integer amounts. Duplicated or invalid keys are excluded and counted separately.',
};
const NEXT_STEPS: Record<CheckCode, string[]> = {
  CONNECTIVITY: ['Confirm the source service is running and reachable from the worker.', 'Confirm the read-only account is still valid.', 'Start a new run once the source is available.'],
  SCHEMA_CONTRACT: ['Compare the listed fields with the most recent source or feed deployment.', 'Agree with the owning team whether the contract or the source should change.', 'Start a new run after the correction.'],
  FRESHNESS: ['Check when the feed or load job last completed.', 'Confirm the batch was expected to receive updates in this window.'],
  FIELD_VALIDITY: ['Review the sampled rows in the source system.', 'Trace the invalid values to the producing job.', 'Correct them at the source; DataGuard never writes to it.'],
  DUPLICATE_KEYS: ['Check whether the load job was retried without an idempotent write.', 'Decide which physical row is authoritative with the data owner.', 'Remove the excess rows through the owning system.'],
  ROW_COUNT: ['Open the key coverage and duplicate key results from the same run.', 'Reconcile missing keys and excess rows with the size of the delta.'],
  KEY_COVERAGE: ['Look for a contiguous range in the affected keys, which suggests a dropped load segment.', 'Check the feed logs for the batch.', 'Replay the missing records through the owning system.'],
  AMOUNT_MATCH: ['Compare the sampled amounts in both sources.', 'Check for late price adjustments, or for unit and rounding changes in the feed.', 'Correct the wrong side through its owning system.'],
};

/** Parameterized statements an engineer can run by hand. They are templates: showing one executes nothing. */
function templates(code: CheckCode, config: RunConfig): DeterministicReport['queryTemplates'] {
  const r = config.mappings.reference;
  const d = config.mappings.downstream;
  const table = `"${r.namespace}"."${r.relation}"`;
  const col = (f: keyof typeof r.fields) => `"${r.fields[f].field}"`;
  const mongo = (f: keyof typeof d.fields) => d.fields[f].field;
  const match = `{ $match: { ${mongo('batch_id')}: <batch> } }`;
  const pg = (text: string) => ({ source: 'POSTGRES', label: 'Read-only SQL template (not executed)', text });
  const mg = (text: string) => ({ source: 'MONGODB', label: 'Read-only aggregation template (not executed)', text });
  const rowsById = [
    pg(`SELECT ${col('order_id')}, ${col('amount_minor')}, ${col('status')}, ${col('updated_at')} FROM ${table} WHERE ${col('batch_id')} = $1 AND ${col('order_id')} = ANY($2) LIMIT 50`),
    mg(`db.${d.relation}.aggregate([{ $match: { ${mongo('batch_id')}: <batch>, ${mongo('order_id')}: { $in: <ids> } } }, { $limit: 50 }])`),
  ];
  switch (code) {
    case 'CONNECTIVITY':
      return [];
    case 'SCHEMA_CONTRACT':
      return [pg('SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2')];
    case 'FRESHNESS':
      return [
        pg(`SELECT max(${col('updated_at')}) FROM ${table} WHERE ${col('batch_id')} = $1`),
        mg(`db.${d.relation}.aggregate([${match}, { $group: { _id: null, latest: { $max: "$${mongo('updated_at')}" } } }])`),
      ];
    case 'DUPLICATE_KEYS':
      return [
        pg(`SELECT ${col('order_id')}, count(*) FROM ${table} WHERE ${col('batch_id')} = $1 GROUP BY 1 HAVING count(*) > 1 LIMIT 50`),
        mg(`db.${d.relation}.aggregate([${match}, { $group: { _id: "$${mongo('order_id')}", rows: { $sum: 1 } } }, { $match: { rows: { $gt: 1 } } }, { $limit: 50 }])`),
      ];
    case 'ROW_COUNT':
      return [
        pg(`SELECT count(*) FROM ${table} WHERE ${col('batch_id')} = $1`),
        mg(`db.${d.relation}.aggregate([${match}, { $count: "rows" }])`),
      ];
    case 'FIELD_VALIDITY':
    case 'KEY_COVERAGE':
    case 'AMOUNT_MATCH':
      return rowsById;
  }
}

export function deterministicReport(result: CheckResultDto, config: RunConfig): DeterministicReport {
  return {
    explanation: `${result.summary}. ${EXPLANATIONS[result.code]}`,
    nextSteps: NEXT_STEPS[result.code],
    queryTemplates: templates(result.code, config),
  };
}
