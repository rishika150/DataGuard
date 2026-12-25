import { Controller, Get, type INestApplication } from '@nestjs/common';
import { ApiExcludeController, DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import {
  auditQuery,
  createInvestigationRequest,
  createRunRequest,
  incidentsQuery,
  loginRequest,
  pageQuery,
  patchScheduleRequest,
  resolveIncidentRequest,
  resultsQuery,
  runsQuery,
} from '@dataguard/contracts';
import { z } from 'zod';

type Schema = Record<string, unknown>;
const json = (s: z.ZodType): Schema => {
  const { $schema: _, ...rest } = z.toJSONSchema(s, { io: 'input', target: 'openapi-3.0', unrepresentable: 'any' });
  return rest;
};

/** The same Zod schemas that validate requests describe them here, so the document cannot drift. */
const BODIES: Record<string, z.ZodType> = {
  'post /api/v1/auth/login': loginRequest,
  'post /api/v1/runs': createRunRequest,
  'post /api/v1/incidents/{id}/resolve': resolveIncidentRequest,
  'post /api/v1/incidents/{id}/investigations': createInvestigationRequest,
  'patch /api/v1/schedules/{id}': patchScheduleRequest,
};
const QUERIES: Record<string, z.ZodType> = {
  '/api/v1/sources': pageQuery,
  '/api/v1/datasets': pageQuery,
  '/api/v1/datasets/{id}/batches': pageQuery,
  '/api/v1/checks': pageQuery,
  '/api/v1/schedules': pageQuery,
  '/api/v1/incidents/{id}/investigations': pageQuery,
  '/api/v1/runs': runsQuery,
  '/api/v1/runs/{id}/results': resultsQuery,
  '/api/v1/incidents': incidentsQuery,
  '/api/v1/audit': auditQuery,
};
const ERROR: Schema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'requestId'],
      properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string', format: 'uuid' } },
    },
  },
};

interface Operation {
  parameters?: Schema[];
  requestBody?: Schema;
  responses: Record<string, Schema>;
  security?: Schema[];
}
const PUBLIC = /^\/health\/|\/auth\/(login|logout|demo)$/;

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('DataGuard API')
      .setDescription('Mutations require a same-origin Origin header. Every error uses the shared error envelope.')
      .setVersion('1')
      .addCookieAuth('dg_session')
      .build(),
  );
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item) as [string, Operation][]) {
      const params: Schema[] = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
        name: m[1],
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      }));
      const query = method === 'get' ? QUERIES[path] : undefined;
      if (query) {
        const { properties } = json(query) as { properties: Record<string, Schema> };
        for (const [name, schema] of Object.entries(properties)) params.push({ name, in: 'query', required: false, schema });
      }
      if (method === 'post' && path === '/api/v1/runs') {
        params.push({
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{8,128}$' },
        });
      }
      op.parameters = params;
      const body = BODIES[`${method} ${path}`];
      if (body) {
        const required = body !== createInvestigationRequest;
        op.requestBody = { required, content: { 'application/json': { schema: json(body) } } };
      } else delete op.requestBody;
      op.responses.default = { description: 'Error', content: { 'application/json': { schema: ERROR } } };
      if (!PUBLIC.test(path)) op.security = [{ cookie: [] }];
    }
  }
  return doc;
}

let current: OpenAPIObject | null = null;
export const setOpenApi = (doc: OpenAPIObject) => {
  current = doc;
};

@ApiExcludeController()
@Controller('api/v1/openapi.json')
export class OpenApiController {
  @Get()
  get() {
    return current;
  }
}
