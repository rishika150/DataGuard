import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './app.module';
import { loadConfig } from './common/config';
import { errorTag, log } from './common/logger';
import { Worker } from './worker/worker';

async function main() {
  const config = loadConfig(process.env, 'worker');
  const app = await NestFactory.createApplicationContext(WorkerModule.create(config), { logger: ['error', 'warn'] });
  const worker = app.get(Worker);
  worker.start();
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await worker.stop();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((e: unknown) => {
  log.error('worker failed to start', { error: e instanceof Error && e.constructor === Error ? e.message : errorTag(e) });
  process.exit(1);
});
