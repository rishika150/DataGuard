import type {
  AiMode,
  AiOutcome,
  AuditEntityType,
  CheckCode,
  CheckScope,
  CheckStatus,
  IncidentStatus,
  InvestigationState,
  Role,
  RunState,
  RunTrigger,
  Severity,
  SourceKind,
} from './enums';
import type { ObservedType } from './mapping';
import type { InvestigationPlan } from './plan';

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
export interface ApiError {
  error: { code: string; message: string; requestId: string };
}
export interface UserDto {
  id: string;
  email: string;
  role: Role;
}

export interface HealthResult {
  ok: boolean;
  latencyMs: number;
  checkedAt: string;
  /** Sanitized category such as UNREACHABLE or AUTH_FAILED; never a driver message. */
  errorCode: string | null;
}
export interface SchemaField {
  name: string;
  types: ObservedType[];
  nullable: boolean;
}
export interface SamplingInfo {
  method: 'INFORMATION_SCHEMA' | 'BOUNDED_SAMPLE';
  inferred: boolean;
  sampleSize: number | null;
  sampleLimit: number | null;
  note: string;
}
export interface SchemaSnapshot {
  fields: SchemaField[];
  fingerprint: string;
  sampling: SamplingInfo;
}
export interface SchemaSnapshotDto extends SchemaSnapshot {
  id: string;
  datasetId: string;
  observedAt: string;
}
export type VerificationState = 'NOT_CONFIGURED' | 'UNVERIFIED' | 'HEALTHY' | 'UNHEALTHY';
export interface SourceDto {
  id: string;
  code: string;
  kind: SourceKind;
  displayName: string;
  enabled: boolean;
  verificationState: VerificationState;
  statusNote: string;
  lastHealth: HealthResult | null;
}
export interface SourceDetailDto extends SourceDto {
  snapshots: SchemaSnapshotDto[];
}

export interface DatasetDto {
  id: string;
  code: string;
  displayName: string;
  referenceSourceId: string;
  downstreamSourceId: string;
  maxRows: number;
  freshnessHours: number;
}
export interface BatchDto {
  id: string;
  datasetId: string;
  batchCode: string;
  demo: boolean;
  asOf: string | null;
  expectedCount: number | null;
}
export interface CheckDefinitionDto {
  id: string;
  code: CheckCode;
  version: number;
  enabled: boolean;
  description: string;
}

export type MetricValue = number | string | boolean | null;
export interface Evidence {
  /** Affected business keys, at most EVIDENCE_CAP. */
  sampleIds: string[];
  sampleTruncated: boolean;
  details: Record<string, unknown>;
}
export interface CheckResultDto {
  id: string;
  runId: string;
  code: CheckCode;
  scope: CheckScope;
  status: CheckStatus;
  severity: Severity;
  summary: string;
  metrics: Record<string, MetricValue>;
  evidence: Evidence;
  /** Rule evaluation only. Source latency and read times are metrics. */
  durationMs: number;
  ruleVersion: number;
  createdAt: string;
}

export interface RunDto {
  id: string;
  datasetId: string;
  datasetCode: string;
  batchId: string;
  batchCode: string;
  demo: boolean;
  trigger: RunTrigger;
  state: RunState;
  outcome: CheckStatus | null;
  /** True whenever a finished run contains anything other than PASS. */
  investigationRequired: boolean;
  attemptCount: number;
  maxAttempts: number;
  asOf: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  errorSummary: string | null;
  metrics: Record<string, MetricValue> | null;
  /** Both are 0 until results are published. */
  checksPassed: number;
  checksTotal: number;
}
export interface RunDetailDto extends RunDto {
  results: CheckResultDto[];
  incidents: { id: string; checkResultId: string; severity: Severity; status: IncidentStatus; title: string }[];
}
export interface CreateRunResponse {
  id: string;
  state: RunState;
}

export interface IncidentDto {
  id: string;
  runId: string;
  checkResultId: string;
  checkCode: CheckCode;
  scope: CheckScope;
  datasetId: string;
  batchId: string;
  batchCode: string;
  demo: boolean;
  /** The summary recorded when the incident was opened. */
  title: string;
  checkStatus: CheckStatus;
  /** Counts of the failed check, for wording the finding. */
  metrics: Record<string, MetricValue>;
  severity: Severity;
  status: IncidentStatus;
  createdAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}
export interface DeterministicReport {
  explanation: string;
  nextSteps: string[];
  queryTemplates: { source: string; label: string; text: string }[];
}
export interface IncidentDetailDto extends IncidentDto {
  result: CheckResultDto;
  run: RunDto;
  report: DeterministicReport;
}

export interface InvestigationResult {
  operation: string;
  /** False when only persisted evidence was used and no source was contacted. */
  sourceRead: boolean;
  summary: string;
  asOf: string | null;
  executedReads: { source: string; text: string }[];
  results: Omit<CheckResultDto, 'id' | 'runId' | 'createdAt'>[];
}
export interface InvestigationDto {
  id: string;
  incidentId: string;
  origin: 'AI' | 'DETERMINISTIC';
  state: InvestigationState;
  plan: InvestigationPlan;
  rationale: string;
  /** Null for proposals made before this was recorded. */
  aiOutcome: AiOutcome | null;
  /** Why no model proposal was used, as a fixed code. */
  aiCode: string | null;
  evidenceRefs: string[];
  provider: string | null;
  model: string | null;
  createdAt: string;
  approvedAt: string | null;
  executedAt: string | null;
  inProgress: boolean;
  result: InvestigationResult | null;
}
export interface AiStatus {
  mode: AiMode;
  /** True when a provider is configured. It does not mean that a call has succeeded. */
  available: boolean;
  message: string;
}
export interface CreateInvestigationResponse {
  investigation: InvestigationDto;
  report: DeterministicReport;
  ai: AiStatus;
}

export interface ScheduleDto {
  id: string;
  datasetId: string;
  datasetCode: string;
  batchId: string;
  batchCode: string;
  enabled: boolean;
  intervalSeconds: number;
  nextDueAt: string | null;
  lastRunId: string | null;
  lastRunAt: string | null;
}
export interface AuditDto {
  id: string;
  action: string;
  entityType: AuditEntityType;
  entityId: string;
  summary: string;
  createdAt: string;
  /** Null for system events, and always null for viewers. */
  actor: string | null;
  requestId: string | null;
}

export interface DashboardDto {
  generatedAt: string;
  sources: SourceDto[];
  runOutcomes: { outcome: CheckStatus; count: number }[];
  runStates: { state: RunState; count: number }[];
  incidents: { active: number; open: number; acknowledged: number; bySeverity: { severity: Severity; count: number }[] };
  recentRuns: RunDto[];
  freshness: {
    datasetId: string;
    batchId: string;
    batchCode: string;
    scope: CheckScope;
    status: CheckStatus;
    summary: string;
    metrics: Record<string, MetricValue>;
    runId: string;
    asOf: string | null;
  }[];
  /** Latest completed run per batch. */
  latestByBatch: {
    datasetId: string;
    batchId: string;
    batchCode: string;
    demo: boolean;
    runId: string;
    outcome: CheckStatus;
    completedAt: string;
    missing: number | null;
    extra: number | null;
    duplicateGroups: number | null;
    amountMismatches: number | null;
    countDelta: number | null;
  }[];
  worker: { status: 'ACTIVE' | 'STALE' | 'NOT_SEEN'; lastSeenAt: string | null };
  ai: AiStatus;
}
