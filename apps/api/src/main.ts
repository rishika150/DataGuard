import 'reflect-metadata';
import { loadConfig } from './common/config';
import { errorTag, log } from './common/logger';
import { createApp } from './create-app';

async function main() {
  const config = loadConfig(process.env, 'api');
  const app = await createApp(config);
  await app.listen(config.PORT, '0.0.0.0');
  log.info('api listening', { port: config.PORT, aiMode: config.AI_MODE, demoMode: config.DEMO_MODE });
}

main().catch((e: unknown) => {
  // Configuration errors are written by us and name keys only; other errors are reduced to a tag.
  log.error('api failed to start', { error: e instanceof Error && e.constructor === Error ? e.message : errorTag(e) });
  process.exit(1);
});
