import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type CreateRunRequest,
  createRunRequest,
  idempotencyKey,
  type ResultsQuery,
  resultsQuery,
  type RunsQuery,
  runsQuery,
  uuid,
} from '@dataguard/contracts';
import { CurrentActor, RequireRole } from '../auth/guard';
import { type Actor, ZodPipe } from '../common/http';
import { RunsService } from './runs.service';

const keyPipe = new ZodPipe(idempotencyKey, 'Idempotency-Key header');

@Controller('api/v1/runs')
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Post()
  @HttpCode(202)
  @RequireRole('OPERATOR')
  create(
    @Headers('idempotency-key') key: unknown,
    @Body(new ZodPipe(createRunRequest, 'body')) body: CreateRunRequest,
    @CurrentActor() actor: Actor,
  ) {
    return this.runs.create(body, keyPipe.transform(key), actor);
  }

  @Get()
  list(@Query(new ZodPipe(runsQuery, 'query')) q: RunsQuery) {
    return this.runs.list(q);
  }

  @Get(':id')
  detail(@Param('id', new ZodPipe(uuid, 'id')) id: string) {
    return this.runs.detail(id);
  }

  @Get(':id/results')
  results(@Param('id', new ZodPipe(uuid, 'id')) id: string, @Query(new ZodPipe(resultsQuery, 'query')) q: ResultsQuery) {
    return this.runs.results(id, q);
  }
}
