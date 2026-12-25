import { z } from 'zod';
import { CLEANUP_GRACE_MS } from './budget';

export const CONFIG = Symbol('CONFIG');

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const int = (def: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(def);
const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(8080, 0, 65535),
  PUBLIC_ORIGIN: z.url({ protocol: /^https?$/ }).default('http://localhost:8080'),
  CONTROL_DATABASE_URL: z.string().min(1),
  JWT_SECRET: optional,
  SESSION_TTL_MINUTES: int(60, 1, 720),
  LOGIN_MAX_FAILURES: int(10, 1, 1000),
  TRUST_PROXY_HOPS: int(0, 0, 3),
  DEMO_MODE: bool,
  AI_MODE: z.enum(['off', 'openai', 'anthropic']).default('off'),
  SOURCE_POSTGRES_URL: optional,
  SOURCE_MONGODB_URL: optional,
  SOURCE_ORACLE_URL: optional,
  CONNECT_TIMEOUT_MS: int(5000, 100, 30_000),
  QUERY_TIMEOUT_MS: int(10_000, 100, 60_000),
  RUN_BUDGET_MS: int(90_000, 1000, 90_000),
  LEASE_SECONDS: int(120, 2, 600),
  RETRY_DELAYS_SECONDS: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .default('5,15')
    .transform((v) => v.split(',').map(Number)),
  WORKER_POLL_MS: int(1000, 20, 60_000),
  WEB_DIST: optional,
});

export type SourceRef = 'SOURCE_POSTGRES_URL' | 'SOURCE_MONGODB_URL' | 'SOURCE_ORACLE_URL';
export type Config = z.infer<typeof schema> & { origin: string; secureCookies: boolean };

/** Fails startup on bad configuration, naming keys only so that values never reach logs. */
export function loadConfig(env: NodeJS.ProcessEnv, role: 'api' | 'worker'): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`Invalid configuration: ${keys.join(', ')}`);
  }
  const c = parsed.data;
  if (c.AI_MODE !== 'off') {
    throw new Error(`AI_MODE=${c.AI_MODE} has no implemented provider in this release; set AI_MODE=off`);
  }
  if (c.LEASE_SECONDS * 1000 <= c.RUN_BUDGET_MS + CLEANUP_GRACE_MS) {
    throw new Error('LEASE_SECONDS must exceed RUN_BUDGET_MS plus the cleanup grace period');
  }
  const url = new URL(c.PUBLIC_ORIGIN);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (role === 'api') {
    if (!c.JWT_SECRET || c.JWT_SECRET.length < 32 || /change[-_]?me/i.test(c.JWT_SECRET)) {
      throw new Error('JWT_SECRET must be a non-placeholder value of at least 32 characters');
    }
    if (c.NODE_ENV === 'production' && url.protocol !== 'https:' && !local) {
      throw new Error('PUBLIC_ORIGIN must use https in production unless it is localhost');
    }
  }
  return { ...c, origin: url.origin, secureCookies: url.protocol === 'https:' };
}
