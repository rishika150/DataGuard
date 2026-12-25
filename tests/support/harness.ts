import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { type Db as MongoDb, Int32, MongoClient } from 'mongodb';
import { Client, Pool } from 'pg';
import request from 'supertest';
import { WorkerModule } from '../../apps/api/src/app.module';
import { type Config, loadConfig } from '../../apps/api/src/common/config';
import { createApp } from '../../apps/api/src/create-app';
import { insertPostgres, prepareMongo } from '../../apps/api/src/setup/seed-sources';
import type { OrderRow } from '../../apps/api/src/setup/fixtures';
import { RunQueue } from '../../apps/api/src/worker/queue';
import { Worker } from '../../apps/api/src/worker/worker';

export const PG_HOST = '127.0.0.1:55432';
export const MONGO_HOST = '127.0.0.1:57017';
const PG_ADMIN = `postgres://test_admin:test-only-password@${PG_HOST}`;
const MONGO_ADMIN = `mongodb://test_admin:test-only-password@${MONGO_HOST}/?authSource=admin`;
export const ORIGIN = 'http://localhost:8080';
export const AS_OF = '2026-12-24T00:00:00.000Z';

export const pgReader = (db: string) => `postgres://dataguard_reader:test-reader-password@${PG_HOST}/${db}`;
export const mongoReader = (db: string) => `mongodb://dataguard_reader:test-reader-password@${MONGO_HOST}/${db}`;

export type Role = 'admin' | 'operator' | 'viewer';

export class Harness {
  readonly name = `dgt_${randomUUID().slice(0, 8)}`;
  control!: Pool;
  source!: Client;
  mongoClient!: MongoClient;
  mongo!: MongoDb;
  config!: Config;
  datasetId!: string;
  private readonly closers: (() => Promise<unknown>)[] = [];

  /** golden: read the shared 10k fixtures. Otherwise the suite gets its own empty source databases. */
  static async create(opts: { golden?: boolean; env?: Record<string, string> } = {}): Promise<Harness> {
    const h = new Harness();
    const sourceDb = opts.golden ? 'dgt_golden' : `${h.name}_src`;
    const admin = new Client({ connectionString: `${PG_ADMIN}/postgres` });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${h.name}" TEMPLATE dgt_control_template`);
    if (!opts.golden) await admin.query(`CREATE DATABASE "${sourceDb}" TEMPLATE dgt_source_template`);
    await admin.end();
    if (!opts.golden) await prepareMongo(MONGO_ADMIN, sourceDb, 'test-reader-password');
    h.control = new Pool({ connectionString: `${PG_ADMIN}/${h.name}`, max: 3 });
    h.source = new Client({ connectionString: `${PG_ADMIN}/${sourceDb}` });
    await h.source.connect();
    h.mongoClient = await MongoClient.connect(MONGO_ADMIN);
    h.mongo = h.mongoClient.db(sourceDb);
    h.config = loadConfig(
      {
        NODE_ENV: 'test',
        PUBLIC_ORIGIN: ORIGIN,
        CONTROL_DATABASE_URL: `postgres://dataguard_app:test-app-password@${PG_HOST}/${h.name}`,
        JWT_SECRET: 'test-only-signing-key-0123456789abcdef',
        SOURCE_POSTGRES_URL: pgReader(sourceDb),
        SOURCE_MONGODB_URL: mongoReader(sourceDb),
        WORKER_POLL_MS: '50',
        DEMO_MODE: 'true',
        ...opts.env,
      },
      'api',
    );
    const { rows } = await h.control.query<{ id: string }>('SELECT id FROM datasets');
    h.datasetId = rows[0]!.id;
    return h;
  }

  async api(overrides: Partial<Config> = {}): Promise<NestExpressApplication> {
    const app = await createApp({ ...this.config, ...overrides });
    await app.init();
    this.closers.push(() => app.close());
    return app;
  }

  async worker(overrides: Partial<Config> = {}): Promise<{ ctx: INestApplicationContext; worker: Worker; queue: RunQueue }> {
    const ctx = await NestFactory.createApplicationContext(WorkerModule.create({ ...this.config, ...overrides }), { logger: ['error'] });
    this.closers.push(() => ctx.close());
    return { ctx, worker: ctx.get(Worker), queue: ctx.get(RunQueue) };
  }

  async batchId(code: string): Promise<string> {
    const { rows } = await this.control.query<{ id: string }>('SELECT id FROM batches WHERE batch_code = $1', [code]);
    return rows[0]!.id;
  }

  /** Registers a small batch and writes its rows to both sources. */
  async batch(code: string, reference: OrderRow[], downstream: Record<string, unknown>[], opts: { expected?: number | null; asOf?: string | null } = {}) {
    if (reference.length) await insertPostgres(this.source, reference);
    if (downstream.length) await this.mongo.collection('orders').insertMany(downstream);
    const { rows } = await this.control.query<{ id: string }>(
      'INSERT INTO batches (dataset_id, batch_code, as_of, expected_count) VALUES ($1, $2, $3, $4) RETURNING id',
      [this.datasetId, code, opts.asOf === undefined ? AS_OF : opts.asOf, opts.expected ?? null],
    );
    return rows[0]!.id;
  }

  async close() {
    for (const c of this.closers.reverse()) await c();
    await Promise.all([this.control.end(), this.source.end(), this.mongoClient.close()]);
  }
}

export const doc = (r: OrderRow): Record<string, unknown> => {
  const { row_id, ...rest } = r;
  return { _id: row_id, ...rest, amount_minor: new Int32(r.amount_minor) };
};

/** A signed-in API client that sends the same-origin header a browser would. */
export class Session {
  constructor(
    private readonly app: NestExpressApplication,
    readonly cookie: string,
  ) {}
  static async login(app: NestExpressApplication, role: Role) {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: `${role}@test.local`, password: `test-${role}-password` })
      .expect(200);
    return new Session(app, res.get('Set-Cookie')![0]!.split(';')[0]!);
  }
  get(path: string) {
    return request(this.app.getHttpServer()).get(`/api/v1${path}`).set('Cookie', this.cookie);
  }
  post(path: string, body?: object) {
    return request(this.app.getHttpServer()).post(`/api/v1${path}`).set('Cookie', this.cookie).set('Origin', ORIGIN).send(body);
  }
  patch(path: string, body: object) {
    return request(this.app.getHttpServer()).patch(`/api/v1${path}`).set('Cookie', this.cookie).set('Origin', ORIGIN).send(body);
  }
  async run(datasetId: string, batchId: string, key: string = randomUUID()): Promise<string> {
    const res = await this.post('/runs', { datasetId, batchId }).set('Idempotency-Key', key).expect(202);
    return res.body.id as string;
  }
}
