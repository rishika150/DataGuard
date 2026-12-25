import type { AuditEntityType } from '@dataguard/contracts';
import type { Queryable } from '../common/db';

export interface AuditEntry {
  actorId: string | null;
  action: string;
  entityType: AuditEntityType;
  entityId: string;
  /** Safe, server-composed text. Never include user input, row data or connection details. */
  summary: string;
  requestId?: string;
}

export async function writeAudit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (actor_id, action, entity_type, entity_id, summary, request_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [e.actorId, e.action, e.entityType, e.entityId, e.summary, e.requestId ?? null],
  );
}
