import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/guard';
import { Db } from './db';
import { AppError } from './errors';

@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly db: Db) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** Ready means the control database answers and the catalog has been loaded. */
  @Get('ready')
  async ready() {
    const ok = await this.db
      .query('SELECT 1 FROM check_definitions LIMIT 1')
      .then((rows) => rows.length === 1)
      .catch(() => false);
    if (!ok) throw new AppError(503, 'NOT_READY', 'Service is not ready');
    return { status: 'ready' };
  }
}
