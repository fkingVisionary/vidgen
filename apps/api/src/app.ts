import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { ChannelConfigError } from '@docengine/channel';
import { TransitionError } from '@docengine/core';
import { DomainError, serviceFault } from '@docengine/pipeline';
import { VersionConflictError } from '@docengine/storyboard';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { studioAuth } from './studio-auth.ts';
import { studioOperationsRoutes } from './studio-operations.ts';
import { studioReviewRoutes } from './studio-review.ts';
import type { AppContainer } from './container.ts';
import { animationRoutes } from './routes/animation.ts';
import { channelRoutes } from './routes/channels.ts';
import { episodeSuggestRoutes } from './routes/episode-suggest.ts';
import { benchRoutes } from './routes/bench.ts';
import { modelTrialRoutes } from './routes/model-trial.ts';
import { brandRoutes } from './routes/brand.ts';
import { modernAnchorRoutes } from './routes/modern-anchors.ts';
import { episodeRoutes } from './routes/episodes.ts';
import { healthRoutes } from './routes/health.ts';
import { jobRoutes } from './routes/jobs.ts';
import { judgeRoutes } from './routes/judge.ts';
import { productionRoutes } from './routes/productions.ts';
import { activityRoutes } from './routes/activity.ts';
import { registerBoardCache } from './board-cache.ts';
import { studioRoutes } from './routes/studio.ts';
import { projectRoutes } from './routes/projects.ts';
import { storyRoutes } from './routes/story.ts';
import { scriptRoutes } from './routes/script.ts';
import { storyboardRoutes } from './routes/storyboard.ts';
import { visualRoutes } from './routes/visual.ts';
import { voiceRoutes } from './routes/voice.ts';
import { writingRoutes } from './routes/writing.ts';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

/**
 * KI-921: in production a browser that has reached the dashboard over HTTPS is told to keep to HTTPS for a year.
 * Not elsewhere: local development and the tests are served over plain HTTP.
 */
export function securityHeaders(nodeEnv: string): Record<string, string> {
  return nodeEnv === 'production' ? { ...SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000' } : SECURITY_HEADERS;
}

export function defaultWebDir(): string {
  // apps/api/src/app.ts (dev) and apps/api/dist/server.js (prod) both resolve to apps/web/dist.
  return fileURLToPath(new URL('../../web/dist', import.meta.url));
}

export async function buildApp(c: AppContainer): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: c.logger,
    // Replaced by the concise onResponse log line below.
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: true, // behind Railway's proxy
    bodyLimit: 1024 * 1024,
  }) as unknown as FastifyInstance;

  const headers = securityHeaders(c.env.NODE_ENV);
  app.addHook('onSend', async (_req, reply) => {
    reply.headers(headers);
  });

  // One concise structured line per request; dashboard polling (GET /api/*) only at debug level.
  app.addHook('onResponse', async (req, reply) => {
    const entry = { method: req.method, url: req.url.split('?')[0], statusCode: reply.statusCode, durationMs: Math.round(reply.elapsedTime) };
    if (reply.statusCode >= 500) req.log.error(entry, 'request');
    else if (req.method === 'GET' && req.url.startsWith('/api/')) req.log.debug(entry, 'request');
    else req.log.info(entry, 'request');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: 'Invalid request',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    // A storyboard saved since the editor opened it: the newest version number lets the page offer to save over it.
    if (err instanceof VersionConflictError) return reply.code(409).send({ error: err.code, message: err.message, latestVersion: err.latestVersion });
    if (err instanceof DomainError) return reply.code(err.httpStatus).send({ error: err.code, message: err.message });
    // A channel configuration that cannot be resolved (a guide that cannot be read, a pin to another channel's guide).
    if (err instanceof ChannelConfigError) return reply.code(err.httpStatus).send({ error: err.code, message: err.message });
    if (err instanceof TransitionError) return reply.code(409).send({ error: 'CONFLICT', message: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'BAD_REQUEST', message: err instanceof Error ? err.message : 'Bad request' });
    }
    // KI-970: a service that is down for the moment is named, with what to do. The price on a render's page,
    // which reads the story's kept cast from the storage, would only say "Internal server error" for it.
    const down = serviceFault(err, Object.values(c.providers));
    if (down) {
      req.log.error({ err, down }, 'a service did not answer');
      return reply.code(503).send({ error: 'SERVICE_DOWN', message: `${down}. Try again in a minute.` });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id });
  });

  await studioAuth(app, c);
  if (c.env.STUDIO_BILLING !== 'off') {
    const { billingRoutes } = await import('./billing.ts');
    await billingRoutes(app, c);
  }
  await studioOperationsRoutes(app, c);
  await studioReviewRoutes(app, c);

  await healthRoutes(app, c);
  if (c.env.STUDIO_KIND === 'owner') {
    await (await import('./routes/ops.ts')).opsRoutes(app, c);
    await benchRoutes(app, c);
    await modelTrialRoutes(app, c);
  }
  await projectRoutes(app, c);
  await storyRoutes(app, c);
  await scriptRoutes(app, c);
  await voiceRoutes(app, c);
  await storyboardRoutes(app, c);
  await visualRoutes(app, c);
  await writingRoutes(app, c);
  await animationRoutes(app, c);
  await channelRoutes(app, c);
  await episodeSuggestRoutes(app, c);
  await brandRoutes(app, c);
  await modernAnchorRoutes(app, c);
  await (await import('./routes/sample.ts')).sampleRoutes(app, c);
  await judgeRoutes(app, c);
  await productionRoutes(app, c);
  await activityRoutes(app, c);
  registerBoardCache(app, c);
  await studioRoutes(app, c);
  await episodeRoutes(app, c);
  await (await import('./routes/episode-final.ts')).episodeFinalRoutes(app, c);
  await jobRoutes(app, c);
  await (await import('./routes/decisions.ts')).decisionRoutes(app, c);

  const webDir = c.env.WEB_DIST_DIR ?? defaultWebDir();
  const hasWeb = existsSync(join(webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDir,
      setHeaders(res, path) {
        // Vite fingerprints everything under /assets; index.html must always be revalidated.
        res.header('cache-control', path.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  } else {
    app.log.info({ webDir }, 'dashboard build not found: serving the API only (use `pnpm dev` for the dashboard)');
  }

  app.setNotFoundHandler((req, reply) => {
    if (hasWeb && req.method === 'GET' && !req.url.startsWith('/api/')) {
      // Client-side routing: unknown paths get the SPA shell.
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` });
  });

  return app;
}
