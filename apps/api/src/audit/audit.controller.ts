import { Controller, Get, Query } from '@nestjs/common';
import { type AuditDto, type AuditQuery, auditQuery, type Page } from '@dataguard/contracts';
import { CurrentActor } from '../auth/guard';
import { Db, paginate } from '../common/db';
import { type Actor, ZodPipe } from '../common/http';

@Controller('api/v1/audit')
export class AuditController {
  constructor(private readonly db: Db) {}

  @Get()
  async list(
    @Query(new ZodPipe(auditQuery, 'query')) q: AuditQuery,
    @CurrentActor() actor: Actor,
  ): Promise<Page<AuditDto>> {
    const page = await paginate<AuditDto>(this.db, {
      select: `a.id, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.summary,
        a.created_at AS "createdAt", u.email AS actor, a.request_id AS "requestId"`,
      from: 'audit_events a LEFT JOIN users u ON u.id = a.actor_id',
      where: [
        ['a.entity_type', q.entityType],
        ['a.entity_id', q.entityId],
      ],
      orderBy: 'a.created_at DESC, a.id',
      page: q.page,
      pageSize: q.pageSize,
    });
    // Viewers get the event trail without identities or trace ids.
    if (actor.user.role === 'VIEWER') page.items = page.items.map((i) => ({ ...i, actor: null, requestId: null }));
    return page;
  }
}
