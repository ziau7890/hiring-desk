import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import { activeNotices, findOpenJob, submitApplication } from '../domain/applications';
import { idempotent } from '../http';
import { NotFoundError } from '../security/rbac';
import { PRODUCT_NAME } from '../../shared/brand';

export const publicRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  const limit = { config: { rateLimit: { max: s.config.RATE_LIMIT_PUBLIC_PER_MIN, timeWindow: '1 minute' } } };

  app.get('/config', async () => {
    const org = await s.db.maybeOne(`select name, slug from organizations order by created_at limit 1`);
    return { productName: PRODUCT_NAME, defaultOrg: org, authMode: s.config.AUTH_MODE };
  });

  app.get('/orgs/:org/jobs', { ...limit }, async (req) => {
    const { org } = req.params as { org: string };
    const q = z.object({
      q: z.string().max(100).optional(),
      department: z.string().max(80).optional(),
      location: z.string().max(80).optional(),
      remote: z.enum(['onsite', 'hybrid', 'remote']).optional(),
    }).parse(req.query);
    const o = await s.db.maybeOne(`select id, name, slug from organizations where slug=$1`, [org]);
    if (!o) throw new NotFoundError('Organization');
    const params: unknown[] = [o.id];
    const clauses = [`r.org_id=$1`, `r.status='open'`, `r.description_status='approved'`];
    const add = (sql: (n: string) => string, v: unknown) => {
      params.push(v);
      clauses.push(sql('$' + params.length));
    };
    if (q.q) add((n) => `(r.title ilike ${n} or r.description_md ilike ${n})`, `%${q.q}%`);
    if (q.department) add((n) => `r.department=${n}`, q.department);
    if (q.location) add((n) => `r.location ilike ${n}`, `%${q.location}%`);
    if (q.remote) add((n) => `r.remote_policy=${n}`, q.remote);
    const jobs = await s.db.query(
      `select r.title, r.slug, r.department, r.location, r.remote_policy, r.employment_type, r.salary_range, r.opened_at, r.is_demo
       from requisitions r where ${clauses.join(' and ')} order by r.opened_at desc`, params);
    const departments = (await s.db.query(`select distinct department from requisitions where org_id=$1 and status='open' order by 1`, [o.id])).map((r: any) => r.department);
    return { org: { name: o.name, slug: o.slug }, jobs, departments };
  });

  app.get('/orgs/:org/jobs/:slug', { ...limit }, async (req) => {
    const { org, slug } = req.params as { org: string; slug: string };
    const job = await findOpenJob(s, org, slug);
    const notices = await activeNotices(s, job.org_id, job.jurisdiction_code);
    return {
      job: {
        title: job.title, slug: job.slug, department: job.department, location: job.location, remote_policy: job.remote_policy,
        employment_type: job.employment_type, salary_range: job.salary_range, description_md: job.description_md, is_demo: job.is_demo,
        questions: (job.questions as any[]).map((q) => ({ id: q.id, label: q.label, required: !!q.required, sensitive: !!q.sensitive })),
      },
      org: { name: job.org_name, slug: job.org_slug },
      notices,
    };
  });

  app.post('/orgs/:org/jobs/:slug/apply', { ...limit }, async (req, reply) => {
    const { org, slug } = req.params as { org: string; slug: string };
    return idempotent(s, req, reply, `public:${org}`, async () => {
      const r = await submitApplication(s, org, slug, req.body, req.id);
      return { status: 201, body: { applicationId: r.applicationId, statusToken: r.statusToken, statusUrl: `/status/${r.statusToken}` } };
    });
  });
};
