import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './app.module';
import { loadConfig } from './common/config';
import { buildOpenApi } from './openapi';

/** Writes the OpenAPI document. Preview mode builds the route table without connecting to anything. */
async function main() {
  const config = loadConfig({ CONTROL_DATABASE_URL: 'postgres://unused', JWT_SECRET: 'x'.repeat(32) }, 'api');
  const app = await NestFactory.create(ApiModule.create(config), { logger: ['error'], preview: true });
  writeFileSync(process.argv[2] ?? 'openapi.json', `${JSON.stringify(buildOpenApi(app), null, 2)}\n`);
  process.exit(0);
}
void main();
