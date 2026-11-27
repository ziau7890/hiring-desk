import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import { staff } from '../http';
import { requirePerm } from '../security/context';
import { NotFoundError, ValidationError, PERMISSIONS, ROLES } from '../security/rbac';
import { audit, verifyChain } from '../audit/audit';
import { complianceReport, exportAuditPackage } from '../agents/compliance';
import { processDsr, runRetentionSweep } from '../domain/retention';
import { PROMPTS, promptSha } from '../ai/prompts';
import { j } from '../db/client';
import { ROLE_KEYS } from '../../shared/domain';
import { isValidTimeZone } from '../domain/time';

export const adminRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  // ---- Users and roles -------------------------------------------------------------------------
  app.get('/users', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.users');
    return s.db.query(`select u.id, u.name, u.email, u.timezone, u.status, u.is_demo, coalesce(array_agg(ur.role_key) filter (where ur.role_key is not null), '{}') as roles from users u left join user_roles ur on ur.user_id=u.id where u.org_id=$1 group by u.id order by u.name`, [ctx.orgId]);
  });
  app.get('/roles', async (req) => {
    staff(req);
    return { roles: Object.entries(ROLES).map(([key, r]) => ({ key, ...r })), permissions: PERMISSIONS };
  });
  app.post('/users', async (req, reply) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.users');
    const b = z.object({ name: z.string().min(2).max(120), email: z.string().email(), timezone: z.string().refine(isValidTimeZone), roles: z.array(z.enum(ROLE_KEYS)).min(1) }).parse(req.body);
    const u = await s.db.one(`insert into users(org_id, email, name, timezone) values ($1,$2,$3,$4) returning id`, [ctx.orgId, b.email, b.name, b.timezone]);
    for (const r of b.roles) await s.db.query(`insert into user_roles(org_id, user_id, role_key) values ($1,$2,$3)`, [ctx.orgId, u.id, r]);
    await audit(s.db, ctx, { action: 'user.created', entityType: 'user', entityId: u.id, data: { roles: b.roles } });
    return reply.status(201).send({ id: u.id });
  });
  app.put('/users/:id/roles', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.users');
    const { roles } = z.object({ roles: z.array(z.enum(ROLE_KEYS)) }).parse(req.body);
    const id = (req.params as any).id;
    const u = await s.db.maybeOne(`select id from users where id=$1 and org_id=$2`, [id, ctx.orgId]);
    if (!u) throw new NotFoundError('User');
    if (id === ctx.actor!.id && !roles.includes('org_admin')) throw new ValidationError('You cannot remove your own admin role.');
    await s.db.tx(async (t) => {
      await t.query(`delete from user_roles where user_id=$1`, [id]);
      for (const r of roles) await t.query(`insert into user_roles(org_id, user_id, role_key) values ($1,$2,$3)`, [ctx.orgId, id, r]);
    });
    await s.db.query(`delete from sessions where user_id=$1`, [id]);
    await audit(s.db, ctx, { action: 'user.roles_changed', entityType: 'user', entityId: id, data: { roles } });
    return { ok: true };
  });

  // ---- Integrations ----------------------------------------------------------------------------
  app.get('/integrations', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.integrations');
    const integrations = await s.db.query(`select kind, provider, status, config, secret_env_var, updated_at from integrations where org_id=$1 order by kind`, [ctx.orgId]);
    const outbox = await s.db.query(`select id, subject, provider, status, attempts, last_error, created_at, sent_at from outbox where org_id=$1 order by created_at desc limit 50`, [ctx.orgId]);
    return { integrations: integrations.map((i: any) => ({ ...i, secret_present: i.secret_env_var ? !!process.env[i.secret_env_var] : null })), outbox, runtime: { ai_provider: s.aiProvider.name, ai_model: s.aiProvider.model, email: s.email.name, calendar: s.calendar.name, job_boards: s.jobBoards.name } };
  });

  // ---- Policies ----------------------------------------------------------------------------------
  app.get('/jurisdictions', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies', 'audit.read');
    return s.db.query(`select id, code, name, version, config, is_example, updated_at from jurisdiction_policies where org_id=$1 order by code`, [ctx.orgId]);
  });
  app.put('/jurisdictions/:code', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies');
    const b = z.object({
      name: z.string().min(2).max(120),
      config: z.object({ ai_summary_allowed: z.boolean(), ai_disclosure_required: z.boolean(), candidate_can_request_human_only: z.boolean(), bias_audit_required: z.boolean(), dsr_response_days: z.number().int().min(1).max(90), notes: z.string().max(2000) }),
    }).parse(req.body);
    const code = (req.params as any).code;
    if (!/^[A-Z0-9-]{2,40}$/.test(code)) throw new ValidationError('Code must be uppercase letters, digits and dashes');
    const row = await s.db.one(
      `insert into jurisdiction_policies(org_id, code, name, version, config, updated_by) values ($1,$2,$3,1,$4::jsonb,$5)
       on conflict (org_id, code) do update set name=excluded.name, config=excluded.config, version=jurisdiction_policies.version+1, updated_by=excluded.updated_by, updated_at=now()
       returning version`, [ctx.orgId, code, b.name, j(b.config), ctx.actor!.id]);
    await audit(s.db, ctx, { action: 'policy.jurisdiction_updated', entityType: 'jurisdiction_policy', entityId: code, data: { version: row.version, config: b.config } });
    return { ok: true, version: row.version };
  });
  app.get('/retention', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies', 'audit.read');
    return s.db.query(`select id, data_category, jurisdiction_code, retention_days, action, version, updated_at from retention_policies where org_id=$1 order by data_category, jurisdiction_code nulls first`, [ctx.orgId]);
  });
  app.put('/retention/:id', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies');
    const b = z.object({ retention_days: z.number().int().min(1).max(3650), action: z.enum(['delete', 'anonymize']) }).parse(req.body);
    const r = await s.db.query(`update retention_policies set retention_days=$3, action=$4, version=version+1, updated_by=$5, updated_at=now() where id=$1 and org_id=$2 returning version`, [(req.params as any).id, ctx.orgId, b.retention_days, b.action, ctx.actor!.id]);
    if (!r.length) throw new NotFoundError('Retention rule');
    await audit(s.db, ctx, { action: 'policy.retention_updated', entityType: 'retention_policy', entityId: (req.params as any).id, data: b });
    return { ok: true };
  });
  app.post('/retention/sweep', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies');
    return runRetentionSweep(s, ctx.orgId);
  });
  app.get('/notices', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies', 'audit.read');
    return s.db.query(`select id, kind, jurisdiction_code, version, title, body, active, created_at from notices where org_id=$1 order by kind, jurisdiction_code, version desc`, [ctx.orgId]);
  });
  app.post('/notices', async (req, reply) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.policies');
    const b = z.object({ kind: z.enum(['privacy', 'ai_disclosure', 'self_id', 'accommodation']), jurisdiction_code: z.string().min(2).max(40), title: z.string().min(3).max(200), body: z.string().min(20).max(20000) }).parse(req.body);
    const row = await s.db.tx(async (t) => {
      const v = (await t.one(`select coalesce(max(version),0)+1 v from notices where org_id=$1 and kind=$2 and jurisdiction_code=$3`, [ctx.orgId, b.kind, b.jurisdiction_code])).v;
      await t.query(`update notices set active=false where org_id=$1 and kind=$2 and jurisdiction_code=$3`, [ctx.orgId, b.kind, b.jurisdiction_code]);
      return t.one(`insert into notices(org_id, kind, jurisdiction_code, version, title, body) values ($1,$2,$3,$4,$5,$6) returning id, version`, [ctx.orgId, b.kind, b.jurisdiction_code, v, b.title, b.body]);
    });
    await audit(s.db, ctx, { action: 'notice.published', entityType: 'notice', entityId: row.id, data: { kind: b.kind, jurisdiction: b.jurisdiction_code, version: row.version } });
    return reply.status(201).send(row);
  });

  // ---- AI register -------------------------------------------------------------------------------
  app.get('/ai-register', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.ai_register', 'audit.read');
    const useCases = await s.db.query(`select * from ai_use_cases where org_id=$1 order by key`, [ctx.orgId]);
    const models = await s.db.query(`select * from model_versions where org_id=$1 order by status, provider`, [ctx.orgId]);
    const stats = await s.db.query(
      `select use_case_key, count(*)::int total, count(*) filter (where status='valid')::int valid, count(*) filter (where status='fallback')::int fallback,
              count(*) filter (where disposition='accepted')::int accepted, count(*) filter (where disposition='edited')::int edited, count(*) filter (where disposition='rejected')::int rejected,
              count(*) filter (where disposition='pending')::int pending, count(*) filter (where jsonb_array_length(injection_flags)>0)::int injection,
              round(avg(latency_ms))::int avg_latency_ms
       from ai_outputs where org_id=$1 group by use_case_key`, [ctx.orgId]);
    return { useCases, models, prompts: PROMPTS.map((p) => ({ key: p.key, version: p.version, agent: p.agent, sha256: promptSha(p), text: p.system })), stats, secondary_use: { env: s.config.ALLOW_SECONDARY_USE === 'true', org: (await s.db.one(`select secondary_use_enabled from organizations where id=$1`, [ctx.orgId])).secondary_use_enabled } };
  });
  app.post('/ai-register/:key/review', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.ai_register');
    const b = z.object({ status: z.enum(['active', 'paused', 'retired']), note: z.string().min(5).max(1000) }).parse(req.body);
    const r = await s.db.query(`update ai_use_cases set status=$3, last_reviewed_at=now() where org_id=$1 and key=$2 returning id`, [ctx.orgId, (req.params as any).key, b.status]);
    if (!r.length) throw new NotFoundError('Use case');
    await audit(s.db, ctx, { action: 'ai_use_case.reviewed', entityType: 'ai_use_case', entityId: r[0].id, data: b });
    return { ok: true };
  });
  app.get('/ai-outputs', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.ai_register', 'audit.read');
    const q = z.object({ agent: z.string().optional(), status: z.string().optional() }).parse(req.query);
    return s.db.query(
      `select id, agent, feature, status, provider, model, prompt_key, prompt_version, policy_code, policy_version, subject_type, subject_id, actor_type, input_refs, redactions,
              injection_flags, validation, confidence, attempts, latency_ms, tokens_in, tokens_out, disposition, disposition_note, created_at
       from ai_outputs where org_id=$1 and ($2::text is null or agent=$2) and ($3::text is null or status=$3) order by created_at desc limit 200`,
      [ctx.orgId, q.agent ?? null, q.status ?? null]);
  });
  app.get('/evaluations', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'admin.ai_register', 'audit.read');
    return s.db.query(`select id, suite, provider, model, prompt_versions, total, passed, failed, results, started_at, finished_at from evaluation_runs where org_id=$1 or org_id is null order by finished_at desc limit 20`, [ctx.orgId]);
  });
  app.post('/compliance-report', async (req) => complianceReport(s, staff(req)));

  // ---- Audit ----------------------------------------------------------------------------------------
  app.get('/audit', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'audit.read');
    const q = z.object({ action: z.string().max(80).optional(), entity: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return s.db.query(
      `select e.seq, e.action, e.actor_type, u.name as actor, e.entity_type, e.entity_id, e.data, e.redacted_at, e.created_at, e.hash
       from audit_events e left join users u on u.id=e.actor_id
       where e.org_id=$1 and ($2::text is null or e.action like $2 || '%') and ($3::text is null or e.entity_id=$3)
       order by e.seq desc limit $4`, [ctx.orgId, q.action ?? null, q.entity ?? null, q.limit]);
  });
  app.get('/audit/verify', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'audit.read');
    return verifyChain(s.db, ctx.orgId);
  });
  app.get('/audit/export', async (req, reply) => {
    const pkg = await exportAuditPackage(s, staff(req));
    reply.header('content-disposition', `attachment; filename="audit-package-${pkg.generated_at.slice(0, 10)}.json"`);
    return pkg;
  });

  // ---- Incidents -------------------------------------------------------------------------------------
  app.get('/incidents', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'incident.manage', 'audit.read');
    return s.db.query(`select i.*, u.name as reporter from incidents i left join users u on u.id=i.reported_by where i.org_id=$1 order by (i.status='resolved'), i.created_at desc`, [ctx.orgId]);
  });
  app.post('/incidents', async (req, reply) => {
    const ctx = staff(req);
    requirePerm(ctx, 'incident.manage');
    const b = z.object({ title: z.string().min(5).max(200), severity: z.enum(['low', 'medium', 'high', 'critical']), description: z.string().min(10).max(5000), ai_output_id: z.string().uuid().optional() }).parse(req.body);
    const row = await s.db.one(`insert into incidents(org_id, title, severity, description, ai_output_id, reported_by) values ($1,$2,$3,$4,$5,$6) returning id`, [ctx.orgId, b.title, b.severity, b.description, b.ai_output_id ?? null, ctx.actor!.id]);
    await audit(s.db, ctx, { action: 'incident.reported', entityType: 'incident', entityId: row.id, data: { severity: b.severity, ai_output_id: b.ai_output_id ?? null } });
    return reply.status(201).send({ id: row.id });
  });
  app.post('/incidents/:id/resolve', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'incident.manage');
    const { resolution } = z.object({ resolution: z.string().min(10).max(5000) }).parse(req.body);
    const r = await s.db.query(`update incidents set status='resolved', resolution=$3, resolved_at=now() where id=$1 and org_id=$2 returning id`, [(req.params as any).id, ctx.orgId, resolution]);
    if (!r.length) throw new NotFoundError('Incident');
    await audit(s.db, ctx, { action: 'incident.resolved', entityType: 'incident', entityId: r[0].id });
    return { ok: true };
  });

  // ---- Data subject requests --------------------------------------------------------------------------
  app.get('/dsr', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'dsr.manage');
    const rows = await s.db.query(`select d.*, c.full_name_enc, c.erased_at from data_subject_requests d left join candidates c on c.id=d.candidate_id where d.org_id=$1 order by (d.status in ('completed','rejected')), d.due_at`, [ctx.orgId]);
    return rows.map((r: any) => ({ id: r.id, type: r.type, status: r.status, requested_via: r.requested_via, details: r.details, due_at: r.due_at, created_at: r.created_at, completed_at: r.completed_at, candidate: r.erased_at ? '[erased]' : s.crypto.decrypt(r.full_name_enc), result: r.result, overdue: ['received', 'in_progress'].includes(r.status) && new Date(r.due_at) < s.now() }));
  });
  app.post('/dsr/:id/process', async (req) => {
    const b = z.object({ action: z.enum(['complete', 'reject']), note: z.string().min(5).max(2000) }).parse(req.body);
    return processDsr(s, staff(req), (req.params as any).id, b);
  });
  app.post('/applications/:id/legal-hold', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'dsr.manage');
    const { enabled, reason } = z.object({ enabled: z.boolean(), reason: z.string().min(10).max(1000) }).parse(req.body);
    const r = await s.db.query(`update applications set legal_hold=$3 where id=$1 and org_id=$2 returning id`, [(req.params as any).id, ctx.orgId, enabled]);
    if (!r.length) throw new NotFoundError('Application');
    await audit(s.db, ctx, { action: enabled ? 'legal_hold.set' : 'legal_hold.released', entityType: 'application', entityId: r[0].id, data: { reason } });
    return { ok: true };
  });
};
