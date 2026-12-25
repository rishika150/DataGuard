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
import {
  type CanonicalBatch,
  type ConfiguredDataset,
  type ReadContext,
  type SourceAdapter,
  SourceError,
  type SourceErrorCode,
} from './types';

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

/** The scope filter as displayed, with a placeholder where the batch value was bound. */
const scopeText = (field: string) => `{${JSON.stringify(field)}:{"$eq":<batch>}}`;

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

  private async guard<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    try {
      const result = await work();
      signal?.throwIfAborted();
      return result;
    } catch (e) {
      // On abort the driver closes the cursor and drops the connection it was using.
      signal?.throwIfAborted();
      throw e instanceof SourceError ? e : new SourceError(classify(e));
    }
  }

  async health({ signal }: ReadContext = {}): Promise<HealthResult> {
    const started = performance.now();
    let errorCode: SourceErrorCode | null = null;
    try {
      await this.guard(() => this.client.db().command({ ping: 1 }, { timeoutMS: this.queryTimeoutMs, signal }), signal);
    } catch (e) {
      signal?.throwIfAborted();
      errorCode = e instanceof SourceError ? e.code : 'QUERY_FAILED';
    }
    return { ok: errorCode === null, latencyMs: performance.now() - started, checkedAt: new Date().toISOString(), errorCode };
  }

  /** The database comes from the configured URL; the mapping names only the collection. */
  private collection({ mapping }: ConfiguredDataset) {
    return this.client.db().collection(mapping.relation);
  }

  discoverSchema(dataset: ConfiguredDataset, ctx: ReadContext = {}): Promise<SchemaSnapshot> {
    return this.sample(dataset, null, ctx);
  }

  sampleBatchSchema(dataset: ConfiguredDataset, batchId: string, ctx: ReadContext = {}): Promise<SchemaSnapshot> {
    return this.sample(dataset, batchId, ctx);
  }

  private async sample(dataset: ConfiguredDataset, batchId: string | null, { signal, onRead }: ReadContext): Promise<SchemaSnapshot> {
    const { relation, fields: mapped } = dataset.mapping;
    const batchField = mapped.batch_id.field;
    const sort = { [mapped.row_id.field]: -1 as const };
    const docs = await this.guard(
      () =>
        this.collection(dataset)
          .find(batchId === null ? {} : { [batchField]: { $eq: batchId } }, {
            ...BSON,
            sort,
            limit: SCHEMA_SAMPLE_LIMIT,
            maxTimeMS: this.queryTimeoutMs,
            signal,
          })
          .toArray(),
      signal,
    );
    onRead?.(
      `db.${relation}.find(${batchId === null ? '{}' : scopeText(batchField)}).sort(${JSON.stringify(sort)}).limit(${SCHEMA_SAMPLE_LIMIT})`,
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
    const where = batchId === null ? 'in the collection, across all batches' : 'of this batch';
    return {
      fields,
      fingerprint: fingerprint(fields),
      sampling: {
        method: 'BOUNDED_SAMPLE',
        inferred: true,
        sampleSize: docs.length,
        sampleLimit: SCHEMA_SAMPLE_LIMIT,
        note: `Inferred from the ${docs.length} highest _id documents ${where}; not a formal schema. Fields outside the sample are not seen.`,
      },
    };
  }

  async readBatch(
    dataset: ConfiguredDataset,
    batchId: string,
    limit: number,
    { signal, onRead }: ReadContext = {},
  ): Promise<CanonicalBatch> {
    const started = performance.now();
    const { fields, relation } = dataset.mapping;
    const projection = Object.fromEntries(CANONICAL_FIELDS.map((f) => [fields[f].field, 1 as const]));
    const sort = { [fields.row_id.field]: 1 as const };
    return this.guard(async () => {
      const cursor = this.collection(dataset).find(
        { [fields.batch_id.field]: { $eq: batchId } },
        { ...BSON, projection, sort, limit: limit + 1, batchSize: 5000, maxTimeMS: this.queryTimeoutMs, signal },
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
      onRead?.(
        `db.${relation}.find(${scopeText(fields.batch_id.field)}, ${JSON.stringify(projection)})` +
          `.sort(${JSON.stringify(sort)}).limit(<cap + 1>)`,
      );
      return builder.finish(read > limit, performance.now() - started);
    }, signal);
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
