import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  type Page,
  type PageQuery,
  pageQuery,
  type PatchScheduleRequest,
  patchScheduleRequest,
  type ScheduleDto,
  uuid,
} from '@dataguard/contracts';
import { writeAudit } from '../audit/audit';
import { CurrentActor, RequireRole } from '../auth/guard';
import { Db, paginate } from '../common/db';
import { notFound } from '../common/errors';
import { type Actor, ZodPipe } from '../common/http';

const FROM = `schedules s JOIN datasets d ON d.id = s.dataset_id JOIN batches b ON b.id = s.batch_id
  LEFT JOIN LATERAL (SELECT id, created_at FROM runs WHERE schedule_id = s.id ORDER BY created_at DESC LIMIT 1) l ON true`;
const SELECT = `s.id, s.dataset_id AS "datasetId", d.code AS "datasetCode", s.batch_id AS "batchId", b.batch_code AS "batchCode",
  s.enabled, s.interval_seconds AS "intervalSeconds", CASE WHEN s.enabled THEN s.next_due_at END AS "nextDueAt",
  l.id AS "lastRunId", l.created_at AS "lastRunAt"`;

@Controller('api/v1/schedules')
export class SchedulesController {
  constructor(private readonly db: Db) {}

  @Get()
  list(@Query(new ZodPipe(pageQuery, 'query')) q: PageQuery): Promise<Page<ScheduleDto>> {
    return paginate<ScheduleDto>(this.db, { select: SELECT, from: FROM, where: [], orderBy: 'd.code, b.batch_code, s.id', ...q });
  }

  /** Enabling or changing the interval restarts the grid: the first run is one full interval from now. */
  @Patch(':id')
  @RequireRole('ADMIN')
  async patch(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(patchScheduleRequest, 'body')) body: PatchScheduleRequest,
    @CurrentActor() actor: Actor,
  ): Promise<ScheduleDto> {
    await this.db.tx(async (q) => {
      const [row] = await q.query<{ enabled: boolean; interval_seconds: number }>(
        'SELECT enabled, interval_seconds FROM schedules WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!row) throw notFound('Schedule');
      const enabled = body.enabled ?? row.enabled;
      const interval = body.intervalSeconds ?? row.interval_seconds;
      if (enabled === row.enabled && interval === row.interval_seconds) return;
      await q.query(
        `UPDATE schedules SET enabled = $2, interval_seconds = $3::int,
           next_due_at = CASE WHEN $2 THEN now() + make_interval(secs => $3::int) ELSE next_due_at END WHERE id = $1`,
        [id, enabled, interval],
      );
      await writeAudit(q, {
        actorId: actor.user.id,
        action: 'SCHEDULE_UPDATED',
        entityType: 'SCHEDULE',
        entityId: id,
        summary: `Schedule ${enabled ? 'enabled' : 'disabled'}; interval ${interval}s`,
        requestId: actor.requestId,
      });
    });
    const [schedule] = await this.db.query<ScheduleDto>(`SELECT ${SELECT} FROM ${FROM} WHERE s.id = $1`, [id]);
    if (!schedule) throw notFound('Schedule');
    return schedule;
  }
}
