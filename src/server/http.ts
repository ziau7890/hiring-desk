import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { Services } from './services';
import type { Ctx } from './security/context';
import { userCtx } from './security/context';
import { sha256, stableStringify } from './security/crypto';
import { j } from './db/client';

declare module 'fastify' {
  interface FastifyRequest { ctx: Ctx | null }
}

export const SESSION_COOKIE = 'hd_session';

export async function resolveSession(s: Services, req: FastifyRequest): Promise<Ctx | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const row = await s.db.maybeOne(
    `select u.id, u.name, u.email, u.timezone, u.org_id, u.status, array_agg(ur.role_key) as roles
     from sessions se join users u on u.id=se.user_id left join user_roles ur on ur.user_id=u.id
     where se.token_hash=$1 and se.expires_at > now() group by u.id`, [sha256(token)]);
  if (!row || row.status !== 'active') return null;
  return userCtx(row.org_id, { id: row.id, name: row.name, email: row.email, timezone: row.timezone, roles: (row.roles ?? []).filter(Boolean) }, req.id);
}

export function staff(req: FastifyRequest): Ctx {
  if (!req.ctx || req.ctx.actorType !== 'user') {
    const e: any = new Error('Sign in required');
    e.status = 401;
    throw e;
  }
  return req.ctx;
}

/** Map domain errors to safe HTTP responses. Internal details never leak; a request id is returned for support. */
export function errorHandler(err: any, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ZodError) {
    return reply.status(400).send({ error: 'validation_error', message: err.issues[0]?.message ?? 'Invalid input', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), requestId: req.id });
  }
  const status = err.status ?? err.statusCode ?? 500;
  if (status >= 500) {
    req.log.error({ err, requestId: req.id }, 'unhandled error');
    return reply.status(500).send({ error: 'internal_error', message: 'Something went wrong on our side. Please try again. If it keeps happening, share this reference with support.', requestId: req.id });
  }
  const code = status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 409 ? 'conflict' : status === 429 ? 'rate_limited' : 'bad_request';
  return reply.status(status).send({ error: code, message: err.message, details: err.details, requestId: req.id });
}

/**
 * Idempotency for unsafe operations. Same key + same body => stored response replayed.
 * Same key + different body => 409. Keys are scoped per tenant (or "public").
 */
export async function idempotent<T>(s: Services, req: FastifyRequest, reply: FastifyReply, scope: string, fn: () => Promise<{ status: number; body: T }>) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 200) {
    const r = await fn();
    return reply.status(r.status).send(r.body);
  }
  const route = req.routeOptions.url ?? req.url;
  const hash = sha256(stableStringify({ url: req.url, body: req.body ?? null }));
  const prior = await s.db.maybeOne(`select request_hash, status_code, response from idempotency_keys where scope=$1 and key=$2 and route=$3`, [scope, key, route]);
  if (prior) {
    if (prior.request_hash !== hash) return reply.status(409).send({ error: 'conflict', message: 'This idempotency key was already used with a different request.' });
    reply.header('idempotent-replay', 'true');
    return reply.status(prior.status_code).send(prior.response);
  }
  const r = await fn();
  if (r.status < 500)
    await s.db.query(`insert into idempotency_keys(scope, key, route, request_hash, status_code, response) values ($1,$2,$3,$4,$5,$6::jsonb) on conflict do nothing`, [scope, key, route, hash, r.status, j(r.body)]);
  return reply.status(r.status).send(r.body);
}
