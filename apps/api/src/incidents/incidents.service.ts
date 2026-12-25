import { Injectable } from '@nestjs/common';
import type {
  CheckResultDto,
  IncidentDetailDto,
  IncidentDto,
  IncidentsQuery,
  IncidentStatus,
  Page,
} from '@dataguard/contracts';
import { writeAudit } from '../audit/audit';
import type { RunConfig } from '../checks/engine';
import { Db, paginate } from '../common/db';
import { conflict, notFound } from '../common/errors';
import type { Actor } from '../common/http';
import { RESULT_SELECT, RunsService } from '../runs/runs.service';
import { deterministicReport } from './report';

const FROM = `incidents i JOIN check_results c ON c.id = i.check_result_id JOIN runs r ON r.id = i.run_id
  JOIN batches b ON b.id = r.batch_id LEFT JOIN users ua ON ua.id = i.acknowledged_by LEFT JOIN users ur ON ur.id = i.resolved_by`;
const SELECT = `i.id, i.run_id AS "runId", i.check_result_id AS "checkResultId", c.code AS "checkCode", c.scope, c.status AS "checkStatus",
  c.metrics, r.dataset_id AS "datasetId", r.batch_id AS "batchId", b.batch_code AS "batchCode", b.demo, i.title, i.severity, i.status, i.created_at AS "createdAt",
  i.acknowledged_at AS "acknowledgedAt", ua.email AS "acknowledgedBy", i.resolved_at AS "resolvedAt",
  ur.email AS "resolvedBy", i.resolution_note AS "resolutionNote"`;

@Injectable()
export class IncidentsService {
  constructor(
    private readonly db: Db,
    private readonly runs: RunsService,
  ) {}

  async list(q: IncidentsQuery, actor: Actor): Promise<Page<IncidentDto>> {
    const page = await paginate<IncidentDto>(this.db, {
      select: SELECT,
      from: FROM,
      where: [
        ['i.status', q.status],
        ['i.severity', q.severity],
        ['i.run_id', q.runId],
      ],
      orderBy: 'i.created_at DESC, i.id',
      page: q.page,
      pageSize: q.pageSize,
    });
    return { ...page, items: page.items.map((i) => visibleTo(i, actor)) };
  }

  async detail(id: string, actor: Actor): Promise<IncidentDetailDto> {
    const [incident] = await this.db.query<IncidentDto>(`SELECT ${SELECT} FROM ${FROM} WHERE i.id = $1`, [id]);
    if (!incident) throw notFound('Incident');
    const [[result], run, [frozen]] = await Promise.all([
      this.db.query<CheckResultDto>(`SELECT ${RESULT_SELECT} FROM check_results c WHERE c.id = $1`, [incident.checkResultId]),
      this.runs.get(incident.runId),
      this.db.query<{ config: RunConfig }>('SELECT config_snapshot AS config FROM runs WHERE id = $1', [incident.runId]),
    ]);
    if (!result || !frozen) throw notFound('Incident evidence');
    return { ...visibleTo(incident, actor), result, run, report: deterministicReport(result, frozen.config) };
  }

  async acknowledge(id: string, actor: Actor): Promise<IncidentDetailDto> {
    await this.transition(id, actor, ['OPEN'], 'INCIDENT_ACKNOWLEDGED', 'Incident acknowledged', (q) =>
      q(`UPDATE incidents SET status = 'ACKNOWLEDGED', acknowledged_by = $2, acknowledged_at = now() WHERE id = $1`, [
        id,
        actor.user.id,
      ]),
    );
    return this.detail(id, actor);
  }

  async resolve(id: string, note: string, actor: Actor): Promise<IncidentDetailDto> {
    await this.transition(id, actor, ['OPEN', 'ACKNOWLEDGED'], 'INCIDENT_RESOLVED', 'Incident resolved with a note', (q) =>
      q(
        `UPDATE incidents SET status = 'RESOLVED', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`,
        [id, actor.user.id, note],
      ),
    );
    return this.detail(id, actor);
  }

  private transition(
    id: string,
    actor: Actor,
    from: IncidentStatus[],
    action: string,
    summary: string,
    apply: (q: (text: string, values: unknown[]) => Promise<unknown>) => Promise<unknown>,
  ): Promise<void> {
    return this.db.tx(async (q) => {
      const [row] = await q.query<{ status: IncidentStatus }>('SELECT status FROM incidents WHERE id = $1 FOR UPDATE', [id]);
      if (!row) throw notFound('Incident');
      if (!from.includes(row.status)) {
        throw conflict('INVALID_TRANSITION', `An incident that is ${row.status} cannot make this transition`);
      }
      await apply((text, values) => q.query(text, values));
      await writeAudit(q, { actorId: actor.user.id, action, entityType: 'INCIDENT', entityId: id, summary, requestId: actor.requestId });
    });
  }
}

/** Viewers may be anonymous demo visitors, so staff identities and free-text notes are withheld. */
function visibleTo(i: IncidentDto, actor: Actor): IncidentDto {
  if (actor.user.role !== 'VIEWER') return i;
  return { ...i, acknowledgedBy: null, resolvedBy: null, resolutionNote: null };
}
