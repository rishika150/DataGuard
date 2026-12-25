import { randomUUID } from 'node:crypto';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, type PipeTransform } from '@nestjs/common';
import type { UserDto } from '@dataguard/contracts';
import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { AppError, badRequest } from './errors';
import { errorTag, log } from './logger';

export interface AppRequest extends Request {
  requestId: string;
  user?: UserDto;
}
export interface Actor {
  user: UserDto;
  requestId: string;
}

/** Assigns a server-generated correlation id and writes one access log line per API request. */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  const id = randomUUID();
  const started = performance.now();
  (req as AppRequest).requestId = id;
  res.setHeader('X-Request-Id', id);
  const { method, path } = req;
  res.on('finish', () => {
    if (path.startsWith('/api/')) {
      log.info('request', { requestId: id, method, path, status: res.statusCode, ms: Math.round(performance.now() - started) });
    }
  });
  next();
}

export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(
    private readonly schema: S,
    private readonly what = 'request',
  ) {}
  transform(value: unknown): z.output<S> {
    const r = this.schema.safeParse(value);
    if (r.success) return r.data;
    const issues = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || this.what}: ${i.message}`);
    throw badRequest(issues.join('; ').slice(0, 500));
  }
}

const DEFAULT_CODES: Record<number, [string, string]> = {
  400: ['BAD_REQUEST', 'Malformed request'],
  404: ['NOT_FOUND', 'Route not found'],
  413: ['PAYLOAD_TOO_LARGE', 'Request body is too large'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Unsupported media type'],
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<AppRequest>();
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'An internal error occurred';
    if (e instanceof AppError) {
      status = e.getStatus();
      code = e.code;
      message = e.message;
    } else {
      // Nest and body-parser errors: keep the status, replace the text.
      const s = e instanceof HttpException ? e.getStatus() : (e as { status?: unknown } | null)?.status;
      if (typeof s === 'number' && s >= 400 && s < 500) {
        status = s;
        [code, message] = DEFAULT_CODES[s] ?? ['REQUEST_REJECTED', 'Request rejected'];
      } else {
        log.error('unhandled request error', { requestId: req.requestId, error: errorTag(e) });
      }
    }
    if (res.headersSent) return;
    res.status(status).json({ error: { code, message, requestId: req.requestId } });
  }
}
