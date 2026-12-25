import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  emptyRequest,
  type IncidentsQuery,
  incidentsQuery,
  type ResolveIncidentRequest,
  resolveIncidentRequest,
  uuid,
} from '@dataguard/contracts';
import { CurrentActor, RequireRole } from '../auth/guard';
import { type Actor, ZodPipe } from '../common/http';
import { IncidentsService } from './incidents.service';

@Controller('api/v1/incidents')
export class IncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get()
  list(@Query(new ZodPipe(incidentsQuery, 'query')) q: IncidentsQuery, @CurrentActor() actor: Actor) {
    return this.incidents.list(q, actor);
  }

  @Get(':id')
  detail(@Param('id', new ZodPipe(uuid, 'id')) id: string, @CurrentActor() actor: Actor) {
    return this.incidents.detail(id, actor);
  }

  @Post(':id/acknowledge')
  @HttpCode(200)
  @RequireRole('OPERATOR')
  acknowledge(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(emptyRequest, 'body')) _body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.incidents.acknowledge(id, actor);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequireRole('OPERATOR')
  resolve(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(resolveIncidentRequest, 'body')) body: ResolveIncidentRequest,
    @CurrentActor() actor: Actor,
  ) {
    return this.incidents.resolve(id, body.note, actor);
  }
}
