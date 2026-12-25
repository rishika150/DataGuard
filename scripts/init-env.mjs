// Creates .env from .env.example with random secrets. Never overwrites and never prints a value.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const target = process.argv[2] ?? '.env';
const text = readFileSync(new URL('../.env.example', import.meta.url), 'utf8').replace(/=change-me$/gm, () => `=${randomBytes(24).toString('hex')}`);
try {
  writeFileSync(target, text, { flag: 'wx', mode: 0o600 });
} catch (e) {
  if (e.code !== 'EEXIST') throw e;
  console.error(`${target} already exists; it was not changed.`);
  process.exit(1);
}
console.log(`Created ${target}. Sign-in emails and passwords are in its SEED_* entries.`);
