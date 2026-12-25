import { z } from 'zod';
import {
  AUDIT_ENTITY_TYPES,
  CHECK_CODES,
  CHECK_STATUSES,
  INCIDENT_STATUSES,
  MAX_SCHEDULE_INTERVAL_SECONDS,
  MIN_SCHEDULE_INTERVAL_SECONDS,
  RUN_STATES,
  RUN_TRIGGERS,
  SCOPES,
  SEVERITIES,
} from './enums';

export const uuid = z.guid();

export const loginRequest = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof loginRequest>;

export const createRunRequest = z.strictObject({ datasetId: uuid, batchId: uuid });
export type CreateRunRequest = z.infer<typeof createRunRequest>;

export const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);

/** Bodyless mutations accept nothing or an empty object. */
export const emptyRequest = z.strictObject({}).optional();

export const resolveIncidentRequest = z.strictObject({ note: z.string().trim().min(1).max(2000) });
export type ResolveIncidentRequest = z.infer<typeof resolveIncidentRequest>;

export const createInvestigationRequest = z
  .strictObject({ question: z.string().trim().min(1).max(500).optional() })
  .optional();
export type CreateInvestigationRequest = z.infer<typeof createInvestigationRequest>;

export const patchScheduleRequest = z
  .strictObject({
    enabled: z.boolean().optional(),
    intervalSeconds: z.int().min(MIN_SCHEDULE_INTERVAL_SECONDS).max(MAX_SCHEDULE_INTERVAL_SECONDS).optional(),
  })
  .refine((v) => v.enabled !== undefined || v.intervalSeconds !== undefined, 'Provide enabled or intervalSeconds');
export type PatchScheduleRequest = z.infer<typeof patchScheduleRequest>;

const pageShape = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
export const pageQuery = z.strictObject(pageShape);
export type PageQuery = z.infer<typeof pageQuery>;

export const runsQuery = z.strictObject({
  ...pageShape,
  state: z.enum(RUN_STATES).optional(),
  outcome: z.enum(CHECK_STATUSES).optional(),
  trigger: z.enum(RUN_TRIGGERS).optional(),
  datasetId: uuid.optional(),
  batchId: uuid.optional(),
});
export type RunsQuery = z.infer<typeof runsQuery>;

export const resultsQuery = z.strictObject({
  ...pageShape,
  code: z.enum(CHECK_CODES).optional(),
  scope: z.enum(SCOPES).optional(),
  status: z.enum(CHECK_STATUSES).optional(),
});
export type ResultsQuery = z.infer<typeof resultsQuery>;

export const incidentsQuery = z.strictObject({
  ...pageShape,
  status: z.enum(INCIDENT_STATUSES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  runId: uuid.optional(),
});
export type IncidentsQuery = z.infer<typeof incidentsQuery>;

export const auditQuery = z.strictObject({
  ...pageShape,
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: uuid.optional(),
});
export type AuditQuery = z.infer<typeof auditQuery>;
