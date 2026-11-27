import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Services } from './services';
import { errorHandler, resolveSession } from './http';
import { authRoutes } from './routes/auth';
import { publicRoutes } from './routes/public';
import { candidateRoutes } from './routes/candidate';
import { recruitingRoutes } from './routes/recruiting';
import { interviewerRoutes } from './routes/interviewer';
import { adminRoutes } from './routes/admin';
import { analyticsRoutes } from './routes/analytics';

export async function buildApp(s: Services, opts: { staticDir?: string; logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger ? { redact: ['req.headers.cookie', 'req.headers.authorization', 'req.body'] } : false,
    bodyLimit: Math.ceil(s.config.MAX_UPLOAD_BYTES * 1.4) + 64 * 1024,
    genReqId: () => randomUUID(),
    trustProxy: true,
  });
  await app.register(cookie, { secret: s.config.SESSION_SECRET });
  await app.register(rateLimit, { global: false });
  app.decorateRequest('ctx', null);
  app.setErrorHandler(errorHandler);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // CSRF defence for cookie-authenticated mutations: require a custom header (forces CORS preflight cross-site).
    if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'hiring-desk')
      return reply.status(403).send({ error: 'forbidden', message: 'Missing request header' });
    req.ctx = await resolveSession(s, req);
  });

  app.get('/api/health', async () => ({ ok: true, ai_provider: s.aiProvider.name }));
  await app.register(authRoutes(s), { prefix: '/api/auth' });
  await app.register(publicRoutes(s), { prefix: '/api/public' });
  await app.register(candidateRoutes(s), { prefix: '/api/candidate' });
  await app.register(recruitingRoutes(s), { prefix: '/api' });
  await app.register(interviewerRoutes(s), { prefix: '/api' });
  await app.register(analyticsRoutes(s), { prefix: '/api/analytics' });
  await app.register(adminRoutes(s), { prefix: '/api/admin' });

  const staticDir = opts.staticDir ?? join(process.cwd(), 'dist/web');
  if (existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found', message: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
