// Runs each argument as a shell command concurrently; fails if any fails.
import { spawn } from 'node:child_process';
const codes = await Promise.all(
  process.argv.slice(2).map(
    (cmd) => new Promise((resolve) => spawn(cmd, { shell: true, stdio: 'inherit' }).on('exit', (c) => resolve(c ?? 1))),
  ),
);
process.exit(codes.some((c) => c !== 0) ? 1 : 0);
