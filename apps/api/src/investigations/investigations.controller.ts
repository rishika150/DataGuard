import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { createInvestigationRequest, emptyRequest, type PageQuery, pageQuery, uuid } from '@dataguard/contracts';
import { CurrentActor, RequireRole } from '../auth/guard';
import { type Actor, ZodPipe } from '../common/http';
import { InvestigationsService } from './investigations.service';

@Controller('api/v1')
export class InvestigationsController {
  constructor(private readonly investigations: InvestigationsService) {}

  /** `question` is validated for the contract and then dropped: free text is never sent to a model (D-24). */
  @Post('incidents/:id/investigations')
  @HttpCode(201)
  @RequireRole('OPERATOR')
  propose(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(createInvestigationRequest, 'body')) _body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.investigations.propose(id, actor);
  }

  @Get('incidents/:id/investigations')
  list(@Param('id', new ZodPipe(uuid, 'id')) id: string, @Query(new ZodPipe(pageQuery, 'query')) q: PageQuery) {
    return this.investigations.list(id, q);
  }

  @Post('investigations/:id/approve')
  @HttpCode(200)
  @RequireRole('OPERATOR')
  approve(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(emptyRequest, 'body')) _body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.investigations.approve(id, actor);
  }

  @Post('investigations/:id/execute')
  @HttpCode(200)
  @RequireRole('OPERATOR')
  execute(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Body(new ZodPipe(emptyRequest, 'body')) _body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.investigations.execute(id, actor);
  }
}
