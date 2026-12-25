import { Controller, Get, type OnModuleInit, Param, Query } from '@nestjs/common';
import {
  type BatchDto,
  type CheckDefinitionDto,
  type DatasetDto,
  datasetMappingsSchema,
  type Page,
  type PageQuery,
  pageQuery,
  uuid,
} from '@dataguard/contracts';
import { Db, paginate } from '../common/db';
import { notFound } from '../common/errors';
import { ZodPipe } from '../common/http';

/** Read-only view of the configured scopes and rules. There is no API to add or edit them. */
@Controller('api/v1')
export class CatalogController implements OnModuleInit {
  constructor(private readonly db: Db) {}

  /** Refuses to start on a catalog whose mappings fall outside the contract. */
  async onModuleInit() {
    const rows = await this.db.query<{ code: string; mappings: unknown }>('SELECT code, mappings FROM datasets');
    for (const r of rows) {
      if (!datasetMappingsSchema.safeParse(r.mappings).success) throw new Error(`Dataset ${r.code} has an invalid mapping`);
    }
  }

  @Get('datasets')
  datasets(@Query(new ZodPipe(pageQuery, 'query')) q: PageQuery): Promise<Page<DatasetDto>> {
    return paginate<DatasetDto>(this.db, {
      select: `id, code, display_name AS "displayName", reference_source_id AS "referenceSourceId",
        downstream_source_id AS "downstreamSourceId", max_rows AS "maxRows", freshness_hours AS "freshnessHours"`,
      from: 'datasets',
      where: [],
      orderBy: 'code',
      ...q,
    });
  }

  @Get('datasets/:id/batches')
  async batches(
    @Param('id', new ZodPipe(uuid, 'id')) id: string,
    @Query(new ZodPipe(pageQuery, 'query')) q: PageQuery,
  ): Promise<Page<BatchDto>> {
    const [dataset] = await this.db.query('SELECT id FROM datasets WHERE id = $1', [id]);
    if (!dataset) throw notFound('Dataset');
    return paginate<BatchDto>(this.db, {
      select: `id, dataset_id AS "datasetId", batch_code AS "batchCode", demo, as_of AS "asOf", expected_count AS "expectedCount"`,
      from: 'batches',
      where: [['dataset_id', id]],
      orderBy: 'batch_code DESC, id',
      ...q,
    });
  }

  @Get('checks')
  checks(@Query(new ZodPipe(pageQuery, 'query')) q: PageQuery): Promise<Page<CheckDefinitionDto>> {
    return paginate<CheckDefinitionDto>(this.db, {
      select: 'id, code, version, enabled, description',
      from: 'check_definitions',
      where: [],
      orderBy: 'code',
      ...q,
    });
  }
}
