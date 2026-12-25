import { Injectable } from '@nestjs/common';
import type { HealthResult, Page, PageQuery, SchemaSnapshotDto, SourceDetailDto, SourceDto, SourceKind } from '@dataguard/contracts';
import { Db, paginate } from '../common/db';
import { notFound } from '../common/errors';
import { AdapterRegistry } from './registry';

interface SourceRow {
  id: string;
  code: string;
  kind: SourceKind;
  displayName: string;
  enabled: boolean;
  lastHealth: HealthResult | null;
}
const SELECT = `id, code, kind, display_name AS "displayName", enabled, last_health AS "lastHealth"`;

@Injectable()
export class SourcesService {
  constructor(
    private readonly db: Db,
    private readonly registry: AdapterRegistry,
  ) {}

  private toDto(r: SourceRow): SourceDto {
    if (!this.registry.isImplemented(r.kind)) {
      return {
        ...r,
        verificationState: 'NOT_CONFIGURED',
        statusNote: 'Not configured or verified. This release does not include a connector for this source.',
      };
    }
    if (!r.enabled) return { ...r, verificationState: 'NOT_CONFIGURED', statusNote: 'Disabled in the catalog.' };
    if (!r.lastHealth) return { ...r, verificationState: 'UNVERIFIED', statusNote: 'No run has contacted this source yet.' };
    return r.lastHealth.ok
      ? { ...r, verificationState: 'HEALTHY', statusNote: 'Responded during the most recent run.' }
      : { ...r, verificationState: 'UNHEALTHY', statusNote: 'Unavailable during the most recent run.' };
  }

  async list(q: PageQuery): Promise<Page<SourceDto>> {
    const page = await paginate<SourceRow>(this.db, { select: SELECT, from: 'sources', where: [], orderBy: 'enabled DESC, code', ...q });
    return { ...page, items: page.items.map((r) => this.toDto(r)) };
  }

  async detail(id: string): Promise<SourceDetailDto> {
    const [row] = await this.db.query<SourceRow>(`SELECT ${SELECT} FROM sources WHERE id = $1`, [id]);
    if (!row) throw notFound('Source');
    const snapshots = await this.db.query<SchemaSnapshotDto>(
      `SELECT DISTINCT ON (dataset_id) id, dataset_id AS "datasetId", fingerprint, schema_json AS fields,
         sampling_info AS sampling, observed_at AS "observedAt"
       FROM schema_snapshots WHERE source_id = $1 AND batch_id IS NULL ORDER BY dataset_id, observed_at DESC, id LIMIT 20`,
      [id],
    );
    return { ...this.toDto(row), snapshots };
  }
}
