import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import { SESSION_COOKIE } from '../http';
import { randomToken, sha256 } from '../security/crypto';
import { audit } from '../audit/audit';
import { userCtx } from '../security/context';
import { PRODUCT_NAME } from '../../shared/brand';

export const authRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  app.get('/me', async (req) => {
    if (!req.ctx?.actor) return { user: null, authMode: s.config.AUTH_MODE, productName: PRODUCT_NAME };
    const a = req.ctx.actor;
    const org = await s.db.one(`select name, slug from organizations where id=$1`, [req.ctx.orgId]);
    return { user: { id: a.id, name: a.name, email: a.email, timezone: a.timezone, roles: a.roles, permissions: [...a.permissions] }, org, authMode: s.config.AUTH_MODE, productName: PRODUCT_NAME };
  });

  /** DEV ONLY: list demo users to sign in as. Disabled unless AUTH_MODE=dev (refused in production by config). */
  app.get('/dev-users', async (_req, reply) => {
    if (s.config.AUTH_MODE !== 'dev') return reply.status(404).send({ error: 'not_found', message: 'Not found' });
    return s.db.query(
      `select u.id, u.name, u.timezone, o.name as org_name, array_agg(ur.role_key order by ur.role_key) as roles
       from users u join organizations o on o.id=u.org_id join user_roles ur on ur.user_id=u.id where u.is_demo group by u.id, o.name order by o.name, u.name`);
  });

  app.post('/dev-login', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (s.config.AUTH_MODE !== 'dev') return reply.status(404).send({ error: 'not_found', message: 'Not found' });
    const { userId } = z.object({ userId: z.string().uuid() }).parse(req.body);
    const user = await s.db.maybeOne(`select id, org_id, name, email, timezone from users where id=$1 and is_demo and status='active'`, [userId]);
    if (!user) return reply.status(404).send({ error: 'not_found', message: 'User not found' });
    const token = randomToken(32);
    await s.db.query(`insert into sessions(token_hash, user_id, org_id, expires_at) values ($1,$2,$3, now() + interval '8 hours')`, [sha256(token), user.id, user.org_id]);
    reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: s.config.NODE_ENV === 'production', maxAge: 8 * 3600 });
    await audit(s.db, userCtx(user.org_id, { ...user, roles: [] }, req.id), { action: 'auth.login', entityType: 'user', entityId: user.id, data: { mode: 'dev' } });
    return { ok: true };
  });

  /** Production identity: OIDC adapter placeholder. See docs/CONFIGURATION.md. */
  app.get('/oidc/start', async (_req, reply) => {
    if (s.config.AUTH_MODE !== 'oidc') return reply.status(404).send({ error: 'not_found', message: 'Not found' });
    return reply.status(501).send({ error: 'not_implemented', message: 'OIDC sign-in adapter is not implemented in this build. See docs/CONFIGURATION.md.' });
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await s.db.query(`delete from sessions where token_hash=$1`, [sha256(token)]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
};
