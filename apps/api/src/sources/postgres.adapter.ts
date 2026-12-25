import {
  CANONICAL_FIELDS,
  type CanonicalField,
  type HealthResult,
  type ObservedType,
  type SchemaField,
  type SchemaSnapshot,
} from '@dataguard/contracts';
import { Client, Pool, type PoolClient, type types } from 'pg';
import { errorTag, log } from '../common/logger';
import { BatchBuilder, fingerprint, type Observed } from './normalize';
import {
  type CanonicalBatch,
  type ConfiguredDataset,
  type ReadContext,
  type SourceAdapter,
  SourceError,
  type SourceErrorCode,
} from './types';

/** Every value arrives as wire text, so nothing is rounded or coerced before validation. */
const rawText = { getTypeParser: () => (v: string) => v } as unknown as typeof types;

const TYPE_NAMES: Record<string, ObservedType> = {
  text: 'string',
  'character varying': 'string',
  character: 'string',
  smallint: 'integer',
  integer: 'integer',
  bigint: 'integer',
  numeric: 'decimal',
  real: 'float',
  'double precision': 'float',
  date: 'date',
  'timestamp with time zone': 'timestamp',
  'timestamp without time zone': 'timestamp_naive',
  boolean: 'boolean',
};

const quote = (identifier: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(identifier)) throw new Error('Untrusted identifier');
  return `"${identifier}"`;
};

function classify(e: unknown): SourceErrorCode {
  const code = (e as { code?: string } | null)?.code ?? '';
  const message = e instanceof Error ? e.message : '';
  if (code.startsWith('28') || code === '3D000') return 'AUTH_FAILED';
  if (code === '42501') return 'PERMISSION_DENIED';
  if (code === '42P01' || code === '3F000') return 'RELATION_MISSING';
  if (code === '57014' || /timeout/i.test(message)) return 'TIMEOUT';
  if (/^(E[A-Z]+|08.*|57P.*|53300)$/.test(code) || /terminated|ended|closed/i.test(message)) return 'UNREACHABLE';
  return 'QUERY_FAILED';
}

const COLUMNS_SQL = `SELECT column_name, data_type, is_nullable FROM information_schema.columns
WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position LIMIT 500`;
const CANCEL_TIMEOUT_MS = 1000;

export class PostgresAdapter implements SourceAdapter {
  readonly kind = 'POSTGRES' as const;
  private readonly pool: Pool;

  constructor(
    private readonly url: string,
    opts: { connectTimeoutMs: number; queryTimeoutMs: number },
  ) {
    this.pool = new Pool({
      connectionString: url,
      max: 4,
      connectionTimeoutMillis: opts.connectTimeoutMs,
      statement_timeout: opts.queryTimeoutMs,
      query_timeout: opts.queryTimeoutMs + 1000,
      types: rawText,
      // Defence in depth; the role itself holds SELECT only.
      options: '-c default_transaction_read_only=on -c timezone=UTC -c datestyle=ISO',
    });
    this.pool.on('error', (e) => log.warn('source connection lost', { source: 'POSTGRES', error: errorTag(e) }));
  }

  private async connect(signal?: AbortSignal): Promise<PoolClient> {
    signal?.throwIfAborted();
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (e) {
      signal?.throwIfAborted();
      const code = classify(e);
      throw new SourceError(code === 'QUERY_FAILED' ? 'UNREACHABLE' : code);
    }
    if (signal?.aborted) {
      client.release();
      throw signal.reason;
    }
    return client;
  }

  private async withClient<T>(work: (c: PoolClient) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const client = await this.connect(signal);
    let cancelling: Promise<void> | undefined;
    const onAbort = () => {
      cancelling = this.cancel(client);
    };
    // The pool stops listening while a client is checked out. The query itself also rejects, so nothing is hidden.
    const onError = (e: Error) => log.warn('source connection lost', { source: 'POSTGRES', error: errorTag(e) });
    client.on('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (discard: boolean) => {
      signal?.removeEventListener('abort', onAbort);
      client.off('error', onError);
      client.release(discard);
    };
    try {
      const result = await work(client);
      signal?.throwIfAborted();
      finish(false);
      return result;
    } catch (e) {
      await cancelling;
      // The connection may still be busy after a timeout or cancellation, so it is never reused.
      finish(true);
      signal?.throwIfAborted();
      throw e instanceof SourceError ? e : new SourceError(classify(e));
    }
  }

  /** Stops the statement on the server, which closing the socket alone would not do, then drops the connection. */
  private async cancel(client: PoolClient): Promise<void> {
    const { processID } = client as unknown as { processID: number | null };
    const side = new Client({ connectionString: this.url, connectionTimeoutMillis: CANCEL_TIMEOUT_MS, query_timeout: CANCEL_TIMEOUT_MS });
    side.on('error', () => undefined);
    try {
      await side.connect();
      await side.query('SELECT pg_cancel_backend($1)', [processID]);
    } catch (e) {
      // statement_timeout still bounds the statement on the server.
      log.warn('source query could not be cancelled', { source: 'POSTGRES', error: errorTag(e) });
    } finally {
      side.end().catch(() => undefined);
      (client as unknown as Client).end().catch(() => undefined);
    }
  }

  async health({ signal }: ReadContext = {}): Promise<HealthResult> {
    const started = performance.now();
    let errorCode: SourceErrorCode | null = null;
    try {
      await this.withClient((c) => c.query('SELECT 1'), signal);
    } catch (e) {
      signal?.throwIfAborted();
      errorCode = e instanceof SourceError ? e.code : 'QUERY_FAILED';
    }
    return { ok: errorCode === null, latencyMs: performance.now() - started, checkedAt: new Date().toISOString(), errorCode };
  }

  private async columns(c: PoolClient, { mapping }: ConfiguredDataset, onRead: ReadContext['onRead']): Promise<SchemaField[]> {
    const { rows } = await c.query<{ column_name: string; data_type: string; is_nullable: string }>(COLUMNS_SQL, [
      mapping.namespace,
      mapping.relation,
    ]);
    onRead?.(COLUMNS_SQL);
    if (rows.length === 0) throw new SourceError('RELATION_MISSING');
    return rows.map((r) => ({
      name: r.column_name,
      types: [TYPE_NAMES[r.data_type] ?? 'other'],
      nullable: r.is_nullable === 'YES',
    }));
  }

  async discoverSchema(dataset: ConfiguredDataset, { signal, onRead }: ReadContext = {}): Promise<SchemaSnapshot> {
    const fields = await this.withClient((c) => this.columns(c, dataset, onRead), signal);
    return {
      fields,
      fingerprint: fingerprint(fields),
      sampling: {
        method: 'INFORMATION_SCHEMA',
        inferred: false,
        sampleSize: null,
        sampleLimit: null,
        note: 'Column metadata declared by the database (information_schema)',
      },
    };
  }

  /** Declared columns apply to every batch, so there is nothing to sample. */
  sampleBatchSchema(): Promise<null> {
    return Promise.resolve(null);
  }

  private statement({ mapping }: ConfiguredDataset, fields: readonly CanonicalField[]): string {
    const col = (f: CanonicalField) => quote(mapping.fields[f].field);
    return (
      `SELECT ${fields.map(col).join(', ')} FROM ${quote(mapping.namespace)}.${quote(mapping.relation)} ` +
      `WHERE ${col('batch_id')} = $1 ORDER BY ${col('row_id')} LIMIT $2`
    );
  }

  async readBatch(
    dataset: ConfiguredDataset,
    batchId: string,
    limit: number,
    { signal, onRead }: ReadContext = {},
  ): Promise<CanonicalBatch> {
    const started = performance.now();
    return this.withClient(async (c) => {
      const types = new Map((await this.columns(c, dataset, onRead)).map((f) => [f.name, f.types[0] ?? 'other']));
      const fieldOf = (f: CanonicalField) => dataset.mapping.fields[f].field;
      if (!types.has(fieldOf('batch_id')) || !types.has(fieldOf('row_id'))) throw new SourceError('QUERY_FAILED');
      const present = CANONICAL_FIELDS.filter((f) => types.has(fieldOf(f)));
      const text = this.statement(dataset, present);
      const { rows } = await c.query<(string | null)[]>({ text, values: [batchId, limit + 1], rowMode: 'array' });
      onRead?.(text);
      const builder = new BatchBuilder(dataset.mapping);
      for (const row of rows.slice(0, limit)) {
        const raw = Object.fromEntries(CANONICAL_FIELDS.map((f) => [f, { type: 'missing', value: null }])) as Record<
          CanonicalField,
          Observed
        >;
        present.forEach((f, i) => {
          raw[f] = observe(types.get(fieldOf(f)) ?? 'other', row[i] ?? null);
        });
        builder.add(raw);
      }
      return builder.finish(rows.length > limit, performance.now() - started);
    }, signal);
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

function observe(type: ObservedType, text: string | null): Observed {
  if (text === null) return { type: 'null', value: null };
  if (type === 'integer') return { type, value: BigInt(text) };
  // "2026-12-24 00:00:00+00" to ISO; "infinity" and BC dates parse to NaN and are reported invalid.
  if (type === 'timestamp') return { type, value: Date.parse(text.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')) };
  return { type, value: text };
}
