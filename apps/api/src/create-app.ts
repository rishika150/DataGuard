import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { ApiModule } from './app.module';
import type { Config } from './common/config';
import { requestContext } from './common/http';
import { buildOpenApi, setOpenApi } from './openapi';

export async function createApp(config: Config): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule.create(config), {
    logger: ['error', 'warn'],
    bodyParser: false,
  });
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(requestContext);
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
          imgSrc: ["'self'", 'data:'],
        },
      },
      strictTransportSecurity: config.secureCookies,
    }),
  );
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use(cookieParser());
  if (config.WEB_DIST) serveWeb(app, resolve(config.WEB_DIST), config.DEMO_MODE);
  setOpenApi(buildOpenApi(app));
  app.enableShutdownHooks();
  return app;
}

/** Serves the built SPA from the API origin, with index.html for client-side routes only. */
function serveWeb(app: NestExpressApplication, root: string, demo: boolean) {
  const index = join(root, 'index.html');
  if (!existsSync(index)) throw new Error('WEB_DIST does not contain index.html');
  const html = readFileSync(index, 'utf8').replace('content="__DEMO_MODE__"', `content="${demo}"`);
  app.use(express.static(root, { index: false, maxAge: '1h' }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isPage = req.method === 'GET' && !/^\/(api|health)(\/|$)/.test(req.path) && !/\.\w+$/.test(req.path);
    if (!isPage) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(html);
  });
}
