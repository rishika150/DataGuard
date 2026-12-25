import { BudgetExceededError, withBudget } from '../../apps/api/src/common/budget';
import { datasetMappingsSchema } from '@dataguard/contracts';
import { hashPassword, verifyPassword } from '../../apps/api/src/auth/password';
import { loadConfig } from '../../apps/api/src/common/config';
import { RateLimiter } from '../../apps/api/src/common/limiter';
import { log } from '../../apps/api/src/common/logger';
import { downstreamRows, referenceRows } from '../../apps/api/src/setup/fixtures';
import { AFFECTED_BATCH, HEALTHY_BATCH, MAPPINGS } from '../../apps/api/src/sources/catalog';

describe('configuration fails closed', () => {
  const env = { CONTROL_DATABASE_URL: 'postgres://u:hunter2@h/db', JWT_SECRET: 'k'.repeat(32) };
  test('valid', () => expect(loadConfig(env, 'api').secureCookies).toBe(false));
  test('https origin turns on secure cookies', () =>
    expect(loadConfig({ ...env, PUBLIC_ORIGIN: 'https://dg.example.com/' }, 'api')).toMatchObject({ secureCookies: true, origin: 'https://dg.example.com' }));
  test.each([
    ['short secret', { JWT_SECRET: 'short' }, /JWT_SECRET/],
    ['placeholder secret', { JWT_SECRET: `change-me-${'x'.repeat(40)}` }, /JWT_SECRET/],
    ['public http origin in production', { NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://dg.example.com' }, /https/],
    ['unimplemented AI provider', { AI_MODE: 'anthropic', AI_API_KEY: 'x'.repeat(40), AI_MODEL: 'm' }, /no implemented provider/],
    ['AI without a key', { AI_MODE: 'openai', AI_MODEL: 'test-model' }, /AI_API_KEY/],
    ['AI with a placeholder key', { AI_MODE: 'openai', AI_MODEL: 'test-model', AI_API_KEY: `change-me-${'x'.repeat(40)}` }, /AI_API_KEY/],
    ['AI without a chosen model', { AI_MODE: 'openai', AI_API_KEY: 'x'.repeat(40) }, /AI_MODEL/],
    ['unknown AI mode', { AI_MODE: 'magic' }, /AI_MODE/],
    ['lease shorter than the run budget', { LEASE_SECONDS: '60' }, /LEASE_SECONDS/],
    ['lease that leaves no time for cleanup', { LEASE_SECONDS: '91' }, /LEASE_SECONDS/],
  ])('%s is refused', (_n, extra, message) => expect(() => loadConfig({ ...env, ...extra }, 'api')).toThrow(message));
  test('AI is off unless chosen, and the provider address cannot be configured', () => {
    expect(loadConfig(env, 'api').AI_MODE).toBe('off');
    const on = { ...env, AI_MODE: 'openai', AI_MODEL: 'test-model', AI_API_KEY: 'x'.repeat(40), AI_BASE_URL: 'https://evil.example', aiEndpoint: 'https://evil.example' };
    expect(loadConfig(on, 'api').aiEndpoint).toBe('https://api.openai.com/v1/responses');
  });
  test('errors name keys, never values', () => {
    expect(() => loadConfig({ ...env, PORT: 'hunter2' }, 'api')).toThrow(/^Invalid configuration: PORT$/);
  });
});

test('logs redact connection strings', () => {
  const write = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
  log.error('failed postgres://u:hunter2@h/db', { detail: 'mongodb://a:hunter2@h password=hunter2' });
  const line = String(write.mock.calls[0]?.[0]);
  write.mockRestore();
  expect(line).not.toContain('hunter2');
});

test('passwords are salted and verified', async () => {
  const [a, b] = await Promise.all([hashPassword('correct horse'), hashPassword('correct horse')]);
  expect(a).not.toBe(b);
  expect(await verifyPassword('correct horse', a)).toBe(true);
  expect(await verifyPassword('wrong horse', a)).toBe(false);
  expect(await verifyPassword('!', '!')).toBe(false);
});

test('rate limiter blocks over budget and recovers after the window', () => {
  let now = 0;
  const l = new RateLimiter(2, 1000, () => now);
  expect([l.hit('a'), l.hit('a'), l.hit('a'), l.hit('b')]).toEqual([true, true, false, true]);
  now = 1001;
  expect(l.hit('a')).toBe(true);
});

test('mappings accept only plain identifiers', () => {
  const bad = structuredClone(MAPPINGS);
  bad.reference.relation = 'orders"; DROP TABLE x';
  expect(datasetMappingsSchema.safeParse(MAPPINGS).success).toBe(true);
  expect(datasetMappingsSchema.safeParse(bad).success).toBe(false);
});

test('fixtures match the golden table before any engine code runs', () => {
  expect(downstreamRows(HEALTHY_BATCH)).toEqual(referenceRows(HEALTHY_BATCH));
  const reference = referenceRows(AFFECTED_BATCH);
  const downstream = downstreamRows(AFFECTED_BATCH);
  expect([reference.length, new Set(reference.map((r) => r.order_id)).size]).toEqual([10_000, 10_000]);
  expect([downstream.length, new Set(downstream.map((r) => r.order_id)).size]).toEqual([9975, 9970]);
  expect(new Set(downstream.map((r) => r.row_id)).size).toBe(9975);
});

describe('time budget', () => {
  test('returns the value of work that finishes in time', async () => {
    await expect(withBudget(1000, () => Promise.resolve(7))).resolves.toBe(7);
  });
  test('on expiry the signal is aborted and cleanup is awaited before rejecting', async () => {
    let cleaned = false;
    const work = (signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () =>
          setTimeout(() => {
            cleaned = true;
            reject(new Error('cancelled'));
          }, 30),
        );
      });
    await expect(withBudget(10, work)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(cleaned).toBe(true);
  });
  test('work is not started when the controller was already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('lease lost'));
    const work = jest.fn();
    await expect(withBudget(1000, work, controller)).rejects.toThrow('lease lost');
    expect(work).not.toHaveBeenCalled();
  });
  const spin = (ms: number) => {
    for (const end = performance.now() + ms; performance.now() < end; );
  };
  test('a value produced by synchronous work past the deadline is refused', async () => {
    let seen: AbortSignal | undefined;
    const late = withBudget(5, (signal) => {
      seen = signal;
      spin(40);
      return Promise.resolve('late');
    });
    await expect(late).rejects.toBeInstanceOf(BudgetExceededError);
    expect(seen?.reason).toBeInstanceOf(BudgetExceededError);
  });
  test('so is one whose synchronous part follows an await', async () => {
    const late = withBudget(20, async () => {
      await Promise.resolve();
      spin(40);
      return 'late';
    });
    await expect(late).rejects.toBeInstanceOf(BudgetExceededError);
  });
  test('synchronous work inside the budget is accepted and leaves the signal alone', async () => {
    const controller = new AbortController();
    const value = await withBudget(5000, () => (spin(10), Promise.resolve('ok')), controller);
    expect([value, controller.signal.aborted]).toEqual(['ok', false]);
  });
  test('an earlier external cancellation keeps its reason, even past the deadline', async () => {
    const controller = new AbortController();
    const work = () => {
      controller.abort(new Error('lease lost'));
      spin(40);
      return Promise.resolve('late');
    };
    await expect(withBudget(5, work, controller)).rejects.toThrow('lease lost');
  });
  test('a synchronous exception is rethrown, cancels what was started and clears the timer', async () => {
    const clear = jest.spyOn(global, 'clearTimeout');
    let seen: AbortSignal | undefined;
    const broken = withBudget(60_000, (signal) => {
      seen = signal;
      throw new Error('boom');
    });
    await expect(broken).rejects.toThrow('boom');
    expect(seen?.aborted).toBe(true);
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });
  test('a failure of the work itself is not replaced', async () => {
    await expect(withBudget(1000, () => Promise.reject(new Error('own')))).rejects.toThrow('own');
  });
});
