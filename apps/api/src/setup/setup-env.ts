import { setTimeout as sleep } from 'node:timers/promises';

export function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

/** Setup-only secrets: refuses short or placeholder values. */
export function secret(name: string): string {
  const v = required(name);
  if (v.length < 12 || /change[-_]?me/i.test(v)) throw new Error(`${name} must be a non-placeholder value of 12+ characters`);
  return v;
}

export async function retry<T>(what: string, work: () => Promise<T>, attempts = 30): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (i >= attempts) throw new Error(`${what} did not become available`, { cause: e });
      await sleep(1000);
    }
  }
}

export function runMain(main: () => Promise<void>) {
  main().then(
    () => process.exit(0),
    (e: unknown) => {
      const own = e instanceof Error && e.constructor === Error;
      const { name, code } = (e ?? {}) as { name?: string; code?: string };
      console.error(own ? `setup failed: ${e.message}` : `setup failed: ${name ?? 'error'} ${code ?? ''}`);
      process.exit(1);
    },
  );
}
