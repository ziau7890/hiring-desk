import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { systemCtx } from '../security/context';
import { applicationByToken } from '../domain/applications';
import { handleInboundMessage, escalate, templateVars } from '../agents/coordinator';
import { templates } from '../agents/templates';
import { createMessage } from '../domain/messages';
import { bookSlot, requestReschedule } from '../domain/scheduling';
import { withdraw } from '../domain/workflow';
import { createDsr } from '../domain/retention';
import { audit } from '../audit/audit';
import { CANDIDATE_STATUS, type Stage } from '../../shared/domain';
import { formatInZone } from '../domain/time';
import { ValidationError } from '../security/rbac';

/**
 * Candidate status page API. The bearer of the status token (sent once, by email/confirmation page)
 * is treated as the candidate. Tokens are stored hashed; erased applications return 404.
 */
export const candidateRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  const limit = { config: { rateLimit: { max: s.config.RATE_LIMIT_PUBLIC_PER_MIN, timeWindow: '1 minute' } } };
  const load = async (req: FastifyRequest) => {
    const { token } = req.params as { token: string };
    const a = await applicationByToken(s, token);
    const ctx: Ctx = { ...systemCtx(a.org_id, req.id), actorType: 'candidate' };
    return { a, ctx };
  };

  app.get('/:token', { ...limit }, async (req) => {
    const { a } = await load(req);
    const tz = a.candidate_timezone;
    const messages = await s.db.query(
      `select id, direction, kind, subject, body, status, created_at, sent_at from messages
       where application_id=$1 and ((direction='outbound' and status='sent') or direction='inbound') order by created_at`, [a.id]);
    const interviews = await s.db.query(`select id, plan_stage_key, status, starts_at, ends_at, proposed_slots, candidate_timezone from interviews where application_id=$1 and status in ('proposed','scheduled') order by created_at`, [a.id]);
    const openRequests = await s.db.query(`select type, status, created_at from data_subject_requests where candidate_id=$1 order by created_at desc`, [a.candidate_id]);
    const accommodation = await s.db.query(`select status, created_at from accommodation_requests where application_id=$1 order by created_at desc`, [a.id]);
    const reconsideration = await s.db.maybeOne(`select status, created_at from tasks where application_id=$1 and type='reconsideration' order by created_at desc limit 1`, [a.id]);
    const st = CANDIDATE_STATUS[a.stage as Stage];
    return {
      org: { name: a.org_name, slug: a.org_slug },
      job_title: a.job_title,
      is_demo: a.is_demo,
      submitted_at: a.created_at,
      timezone: tz,
      status: { stage: a.stage, label: st.label, detail: st.detail },
      human_review_only: a.human_review_only,
      messages,
      interviews: interviews.map((iv: any) => ({
        id: iv.id, status: iv.status, stage: iv.plan_stage_key,
        scheduled_local: iv.starts_at ? formatInZone(new Date(iv.starts_at), tz) : null,
        options: iv.status === 'proposed' ? (iv.proposed_slots as any[]).map((x) => ({ start: x.start, label: formatInZone(new Date(x.start), tz), minutes: x.minutes })) : [],
      })),
      requests: { data: openRequests, accommodation, reconsideration },
    };
  });

  app.post('/:token/messages', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { body } = z.object({ body: z.string().trim().min(2).max(4000) }).parse(req.body);
    const r = await handleInboundMessage(s, ctx, a.id, body);
    return { ok: true, escalated: r.escalated, autoSent: (r as any).autoSent ?? false };
  });

  app.post('/:token/interviews/:id/book', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { start } = z.object({ start: z.string().datetime() }).parse(req.body);
    const r = await bookSlot(s, ctx, a.id, (req.params as any).id, start);
    return { ok: true, scheduled_local: r.candidateLocal };
  });

  app.post('/:token/interviews/:id/reschedule', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const r = await requestReschedule(s, ctx, a.id, (req.params as any).id);
    return { ok: true, options: r.slots.length };
  });

  app.post('/:token/accommodation', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { details } = z.object({ details: z.string().trim().min(3).max(2000) }).parse(req.body);
    await s.db.query(`insert into accommodation_requests(org_id, application_id, candidate_id, details_enc) values ($1,$2,$3,$4)`, [a.org_id, a.id, a.candidate_id, s.crypto.encrypt(details)]);
    await escalate(s, ctx, a.id, 'accommodation', 'Adjustment request (restricted)', {});
    const t = templates.accommodation_ack(await templateVars(s, a.org_id, a.id));
    await createMessage(s, ctx, { applicationId: a.id, kind: 'general', subject: t.subject, body: t.body, requiresApproval: false });
    await audit(s.db, ctx, { action: 'accommodation.requested', entityType: 'application', entityId: a.id });
    return { ok: true };
  });

  app.post('/:token/reconsideration', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { details } = z.object({ details: z.string().trim().max(4000).default('') }).parse(req.body ?? {});
    if (a.stage !== 'rejected') throw new ValidationError('A human review can be requested once a decision has been made.');
    const inbound = await createMessage(s, ctx, { applicationId: a.id, direction: 'inbound', kind: 'reconsideration', subject: 'Request for human review', body: details || '(no details provided)', requiresApproval: false, status: 'received' });
    await escalate(s, ctx, a.id, 'reconsideration', 'Candidate requested human review of decision', { message_id: inbound });
    const t = templates.reconsideration_ack(await templateVars(s, a.org_id, a.id));
    await createMessage(s, ctx, { applicationId: a.id, kind: 'general', subject: t.subject, body: t.body, requiresApproval: false });
    await audit(s.db, ctx, { action: 'reconsideration.requested', entityType: 'application', entityId: a.id });
    return { ok: true };
  });

  app.post('/:token/human-review-only', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await s.db.query(`update applications set human_review_only=$2 where id=$1`, [a.id, enabled]);
    await audit(s.db, ctx, { action: 'application.human_review_only', entityType: 'application', entityId: a.id, data: { enabled } });
    return { ok: true };
  });

  app.post('/:token/withdraw', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    await withdraw(s, ctx, a.id);
    return { ok: true };
  });

  app.post('/:token/data-request', { ...limit }, async (req) => {
    const { a, ctx } = await load(req);
    const { type, details } = z.object({ type: z.enum(['export', 'delete', 'correct']), details: z.string().max(2000).optional() }).parse(req.body);
    const id = await createDsr(s, ctx, a.candidate_id, type, 'status_page', details);
    return { ok: true, requestId: id };
  });
};
