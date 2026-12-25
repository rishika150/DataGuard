import {
  CANONICAL_FIELDS,
  type CanonicalField,
  type HealthResult,
  type ObservedType,
  type SchemaField,
  type SchemaSnapshot,
} from '@dataguard/contracts';
import { Decimal128, Double, Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { BatchBuilder, fingerprint, type Observed } from './normalize';
import { type CanonicalBatch, type ConfiguredDataset, type SourceAdapter, SourceError, type SourceErrorCode } from './types';

export const SCHEMA_SAMPLE_LIMIT = 200;

/** Keep BSON numeric wrappers so that a Double can never pass as an integer. */
const BSON = { promoteValues: false, promoteLongs: false, promoteBuffers: false } as const;

function observe(v: unknown): Observed {
  if (v === undefined) return { type: 'missing', value: null };
  if (v === null) return { type: 'null', value: null };
  if (typeof v === 'string') return { type: 'string', value: v };
  if (typeof v === 'boolean') return { type: 'boolean', value: v };
  if (v instanceof Int32) return { type: 'integer', value: BigInt(v.value) };
  if (v instanceof Long) return { type: 'integer', value: v.toBigInt() };
  if (v instanceof Double) return { type: 'float', value: v.value };
  if (v instanceof Decimal128) return { type: 'decimal', value: v.toString() };
  if (v instanceof Date) return { type: 'timestamp', value: v.getTime() };
  if (v instanceof ObjectId) return { type: 'object_id', value: v.toHexString() };
  return { type: 'other', value: null };
}

function classify(e: unknown): SourceErrorCode {
  const { code, name, message } = (e ?? {}) as { code?: unknown; name?: string; message?: string };
  if (code === 18 || /auth/i.test(message ?? '')) return code === 13 ? 'PERMISSION_DENIED' : 'AUTH_FAILED';
  if (code === 13) return 'PERMISSION_DENIED';
  if (code === 50 || name === 'MongoOperationTimeoutError' || name === 'MongoNetworkTimeoutError') return 'TIMEOUT';
  if (/ServerSelection|Network|Topology|PoolClosed|NotConnected/.test(name ?? '')) return 'UNREACHABLE';
  return 'QUERY_FAILED';
}

export class MongoAdapter implements SourceAdapter {
  readonly kind = 'MONGODB' as const;
  private readonly client: MongoClient;
  private readonly queryTimeoutMs: number;

  constructor(url: string, opts: { connectTimeoutMs: number; queryTimeoutMs: number }) {
    this.queryTimeoutMs = opts.queryTimeoutMs;
    this.client = new MongoClient(url, {
      maxPoolSize: 4,
      connectTimeoutMS: opts.connectTimeoutMs,
      serverSelectionTimeoutMS: opts.connectTimeoutMs,
      socketTimeoutMS: opts.queryTimeoutMs + 1000,
      retryReads: false,
      appName: 'dataguard',
    });
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      throw e instanceof SourceError ? e : new SourceError(classify(e));
    }
  }

  async health(): Promise<HealthResult> {
    const started = performance.now();
    let errorCode: SourceErrorCode | null = null;
    try {
      await this.guard(() => this.client.db().command({ ping: 1 }, { timeoutMS: this.queryTimeoutMs }));
    } catch (e) {
      errorCode = e instanceof SourceError ? e.code : 'QUERY_FAILED';
    }
    return { ok: errorCode === null, latencyMs: performance.now() - started, checkedAt: new Date().toISOString(), errorCode };
  }

  /** The database comes from the configured URL; the mapping names only the collection. */
  private collection({ mapping }: ConfiguredDataset) {
    return this.client.db().collection(mapping.relation);
  }

  async discoverSchema(dataset: ConfiguredDataset): Promise<SchemaSnapshot> {
    const docs = await this.guard(() =>
      this.collection(dataset)
        .find({}, { ...BSON, sort: { _id: -1 }, limit: SCHEMA_SAMPLE_LIMIT, maxTimeMS: this.queryTimeoutMs })
        .toArray(),
    );
    const census = new Map<string, { types: Set<ObservedType>; present: number; nulls: number }>();
    for (const doc of docs) {
      for (const [name, value] of Object.entries(doc)) {
        const entry = census.get(name) ?? { types: new Set<ObservedType>(), present: 0, nulls: 0 };
        const { type } = observe(value);
        entry.present += 1;
        if (type === 'null') entry.nulls += 1;
        else entry.types.add(type);
        census.set(name, entry);
      }
    }
    const fields: SchemaField[] = [...census]
      .slice(0, 500)
      .map(([name, c]) => ({
        name: name.slice(0, 128),
        types: [...c.types].sort(),
        nullable: c.nulls > 0 || c.present < docs.length,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      fields,
      fingerprint: fingerprint(fields),
      sampling: {
        method: 'BOUNDED_SAMPLE',
        inferred: true,
        sampleSize: docs.length,
        sampleLimit: SCHEMA_SAMPLE_LIMIT,
        note: `Inferred from the ${docs.length} highest _id documents; not a formal schema. Fields outside the sample are not seen.`,
      },
    };
  }

  describeRead({ mapping }: ConfiguredDataset): string {
    const projection = CANONICAL_FIELDS.map((f) => `"${mapping.fields[f].field}": 1`).join(', ');
    return (
      `db.${mapping.relation}.find({ "${mapping.fields.batch_id.field}": { "$eq": <batch> } }, { ${projection} })` +
      `.sort({ "${mapping.fields.row_id.field}": 1 }).limit(<cap + 1>)`
    );
  }

  async readBatch(dataset: ConfiguredDataset, batchId: string, limit: number): Promise<CanonicalBatch> {
    const started = performance.now();
    const { fields } = dataset.mapping;
    return this.guard(async () => {
      const cursor = this.collection(dataset).find(
        { [fields.batch_id.field]: { $eq: batchId } },
        {
          ...BSON,
          projection: Object.fromEntries(CANONICAL_FIELDS.map((f) => [fields[f].field, 1])),
          sort: { [fields.row_id.field]: 1 },
          limit: limit + 1,
          batchSize: 5000,
          maxTimeMS: this.queryTimeoutMs,
        },
      );
      const builder = new BatchBuilder(dataset.mapping);
      let read = 0;
      for await (const doc of cursor) {
        read += 1;
        if (read > limit) break;
        builder.add(
          Object.fromEntries(CANONICAL_FIELDS.map((f) => [f, observe(doc[fields[f].field])])) as Record<CanonicalField, Observed>,
        );
      }
      return builder.finish(read > limit, performance.now() - started);
    });
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
