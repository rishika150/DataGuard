import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AccessGuard } from './auth/guard';
import { CheckEngine } from './checks/engine';
import { CONFIG, type Config } from './common/config';
import { Db } from './common/db';
import { HealthController } from './common/health.controller';
import { ErrorFilter } from './common/http';
import { CatalogController } from './contracts/catalog.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { IncidentsController } from './incidents/incidents.controller';
import { IncidentsService } from './incidents/incidents.service';
import { AiProvider } from './investigations/ai/provider';
import { InvestigationsController } from './investigations/investigations.controller';
import { InvestigationsService } from './investigations/investigations.service';
import { OpenApiController } from './openapi';
import { RunsController } from './runs/runs.controller';
import { RunsService } from './runs/runs.service';
import { SchedulesController } from './schedules/schedules.controller';
import { AdapterRegistry } from './sources/registry';
import { SourcesController } from './sources/sources.controller';
import { SourcesService } from './sources/sources.service';
import { RunQueue } from './worker/queue';
import { Worker } from './worker/worker';

const core = (config: Config) => [
  { provide: CONFIG, useValue: config },
  { provide: Db, useFactory: () => new Db(config.CONTROL_DATABASE_URL) },
  AdapterRegistry,
  CheckEngine,
];

@Module({})
export class ApiModule {
  static create(config: Config): DynamicModule {
    return {
      module: ApiModule,
      controllers: [
        HealthController,
        AuthController,
        DashboardController,
        SourcesController,
        CatalogController,
        RunsController,
        IncidentsController,
        InvestigationsController,
        SchedulesController,
        AuditController,
        OpenApiController,
      ],
      providers: [
        ...core(config),
        AuthService,
        SourcesService,
        RunsService,
        IncidentsService,
        AiProvider,
        InvestigationsService,
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}

@Module({})
export class WorkerModule {
  static create(config: Config): DynamicModule {
    return { module: WorkerModule, providers: [...core(config), RunQueue, Worker] };
  }
}
