import {
  type CheckCode,
  type InvestigationPlan,
  OPERATIONS_BY_CHECK,
  planSchema,
} from '@dataguard/contracts';

export interface PlanContext {
  checkCode: CheckCode;
  datasetId: string;
  batchId: string;
  /** Check results of the incident's own run; nothing else may be cited. */
  allowedEvidence: readonly string[];
}
export type PolicyDecision = { ok: true; plan: InvestigationPlan } | { ok: false; code: string };

/** Query-like text has no place in a reason, so it is refused rather than displayed. */
const QUERY_TEXT =
  /\b(select\s+.+\s+from|insert\s+into|update\s+\S+\s+set|delete\s+from|drop\s+(table|database|schema|role)|alter\s+(table|role)|truncate\s+|create\s+(table|role)|grant\s+|union\s+(all\s+)?select)\b|\$(where|function|accumulator|out|merge)\b|\bdb\.\w+\.\w+\s*\(|;\s*--/is;

/**
 * Decides whether an untrusted proposal may become a plan. Accepts raw text or a value; every identifier must equal
 * server context, and the operation must be allowed for the check that raised the incident.
 */
export function validatePlan(input: unknown, ctx: PlanContext): PolicyDecision {
  let value = input;
  if (typeof input === 'string') {
    if (input.length > 8000) return { ok: false, code: 'PLAN_TOO_LARGE' };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, code: 'PLAN_NOT_JSON' };
    }
  }
  const parsed = planSchema.safeParse(value);
  if (!parsed.success) return { ok: false, code: 'PLAN_SCHEMA_INVALID' };
  const plan = parsed.data;
  if (plan.datasetId !== ctx.datasetId || plan.batchId !== ctx.batchId) return { ok: false, code: 'PLAN_SCOPE_MISMATCH' };
  if (!OPERATIONS_BY_CHECK[ctx.checkCode].includes(plan.operation)) return { ok: false, code: 'PLAN_OPERATION_FORBIDDEN' };
  if (plan.evidenceRefs.some((ref) => !ctx.allowedEvidence.includes(ref))) return { ok: false, code: 'PLAN_EVIDENCE_UNKNOWN' };
  if (QUERY_TEXT.test(plan.reason)) return { ok: false, code: 'PLAN_CONTAINS_QUERY' };
  return { ok: true, plan };
}

/** Letters attached to digits, as in ORD-000036. */
const RECORD_ID = /\p{L}[-_#]?\d/u;
const MARKUP_OR_LINK = /https?:|www\.|[<>`{}]|\p{Cc}|\p{Cf}/iu;
const CERTAINTY = /%|\bpercent|\bconfiden(t|ce)\b/i;

/**
 * Extra rules for model output. They confirm that the answer cites the incident and uses only figures it was given;
 * they cannot confirm that a sentence is true, which is why the interface labels it as an AI proposal.
 */
export function validateModelPlan(text: string, ctx: PlanContext, incidentResultId: string, figures: ReadonlySet<number>): PolicyDecision {
  const decision = validatePlan(text, ctx);
  if (!decision.ok) return decision;
  const { reason, evidenceRefs } = decision.plan;
  if (!evidenceRefs.includes(incidentResultId)) return { ok: false, code: 'PLAN_EVIDENCE_UNRELATED' };
  if (new Set(evidenceRefs).size !== evidenceRefs.length) return { ok: false, code: 'PLAN_EVIDENCE_REPEATED' };
  if (MARKUP_OR_LINK.test(reason)) return { ok: false, code: 'PLAN_CONTAINS_MARKUP' };
  if (CERTAINTY.test(reason)) return { ok: false, code: 'PLAN_CLAIMS_CERTAINTY' };
  const numbers = (reason.match(/\p{Nd}[\p{Nd},]*(?:\.\p{Nd}+)?/gu) ?? []).map((t) => Number(t.replaceAll(',', '')));
  if (RECORD_ID.test(reason) || numbers.some((v) => !figures.has(v))) return { ok: false, code: 'PLAN_FIGURE_UNKNOWN' };
  return decision;
}
