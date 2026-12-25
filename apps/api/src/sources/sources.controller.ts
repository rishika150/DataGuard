import { Controller, Get, Param, Query } from '@nestjs/common';
import { type PageQuery, pageQuery, uuid } from '@dataguard/contracts';
import { ZodPipe } from '../common/http';
import { SourcesService } from './sources.service';

@Controller('api/v1/sources')
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @Get()
  list(@Query(new ZodPipe(pageQuery, 'query')) q: PageQuery) {
    return this.sources.list(q);
  }

  @Get(':id')
  detail(@Param('id', new ZodPipe(uuid, 'id')) id: string) {
    return this.sources.detail(id);
  }
}
