import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import { idempotent, staff } from '../http';
import { can, requirePerm } from '../security/context';
import { NotFoundError, ValidationError } from '../security/rbac';
import { loadApplication, loadRequisition } from '../domain/access';
import {
  listRequisitions, createRequisition, saveDescriptionDraft, approveDescriptionAndScorecard, saveAndApprovePlan, publishRequisition,
} from '../domain/requisitions';
import { draftJobDescription } from '../agents/jobDescription';
import { draftInterviewKit } from '../agents/interviewKit';
import { summarizeCandidate } from '../agents/candidateSummary';
import { decide, dispositionAiOutput } from '../domain/workflow';
import { decisionRecord } from '../agents/compliance';
import { proposeInterview } from '../domain/scheduling';
import { approveAndSend, discardMessage } from '../domain/messages';
import { approveOffer, createOffer, recordOfferResponse } from '../domain/offers';
import { searchTalentPool, draftOutreach, approveOutreach } from '../agents/sourcing';
import { addBusinessDays } from '../domain/time';
import { getOrgSettings } from '../domain/policy';
import { STAGE_LABELS, type Stage } from '../../shared/domain';
import { audit } from '../audit/audit';
import { lintCriteria } from '../ai/guardrails';

export const recruitingRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  // ---- Tasks ------------------------------------------------------------------------------------
  app.get('/me/tasks', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'task.manage', 'feedback.submit');
    const showAccommodation = can(ctx, 'accommodation.manage');
    return s.db.query(
      `select t.id, t.type, t.title, t.priority, t.due_at, t.status, t.created_at, t.application_id, t.requisition_id, t.data, r.title as job_title
       from tasks t left join applications a on a.id=t.application_id left join requisitions r on r.id=coalesce(t.requisition_id, a.requisition_id)
       where t.org_id=$1 and t.status='open'
         and (t.assignee_id=$2 or (t.assignee_id is null and $3))
         and (t.type <> 'accommodation' or $4)
         and (t.type <> 'dsr' or $5)
       order by (t.priority='high') desc, t.due_at nulls last limit 200`,
      [ctx.orgId, ctx.actor!.id, can(ctx, 'application.read_all'), showAccommodation, can(ctx, 'dsr.manage')],
    );
  });
  app.post('/tasks/:id/complete', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'task.manage', 'feedback.submit');
    const r = await s.db.query(`update tasks set status='done', completed_at=now() where id=$1 and org_id=$2 and (assignee_id=$3 or assignee_id is null) returning id`, [(req.params as any).id, ctx.orgId, ctx.actor!.id]);
    if (!r.length) throw new NotFoundError('Task');
    await audit(s.db, ctx, { action: 'task.completed', entityType: 'task', entityId: (req.params as any).id });
    return { ok: true };
  });

  // ---- Requisitions ---------------------------------------------------------------------------
  app.get('/requisitions', async (req) => listRequisitions(s, staff(req)));
  app.post('/requisitions', async (req, reply) => reply.status(201).send({ id: await createRequisition(s, staff(req), req.body) }));
  app.get('/requisitions/:id', async (req) => {
    const ctx = staff(req);
    const r = await loadRequisition(s.db, ctx, (req.params as any).id);
    const scorecards = await s.db.query(`select id, version, status, approved_at, ai_output_id from scorecards where requisition_id=$1 order by version desc`, [r.id]);
    const current = scorecards.find((x: any) => x.status === 'draft') ?? scorecards.find((x: any) => x.status === 'approved');
    const competencies = current ? await s.db.query(`select id, name, description, job_related_rationale, keywords, rubric from competencies where scorecard_id=$1 order by position`, [current.id]) : [];
    const plan = await s.db.maybeOne(`select id, stages, kit, status, approved_at from interview_plans where requisition_id=$1 order by created_at desc limit 1`, [r.id]);
    const users = await s.db.query(`select u.id, u.name from users u join user_roles ur on ur.user_id=u.id where u.org_id=$1 and ur.role_key='hiring_manager'`, [ctx.orgId]);
    return { requisition: r, scorecards, current_scorecard: current ?? null, competencies, plan, lint: lintCriteria(r.description_md), hiring_managers: users };
  });
  app.post('/requisitions/:id/jd-draft', async (req) => {
    const { notes } = z.object({ notes: z.string().min(10).max(8000) }).parse(req.body);
    return draftJobDescription(s, staff(req), (req.params as any).id, notes);
  });
  app.put('/requisitions/:id/draft', async (req) => ({ scorecardId: await saveDescriptionDraft(s, staff(req), (req.params as any).id, req.body) }));
  app.post('/requisitions/:id/approve', async (req) => {
    const body = z.object({ override_reason: z.string().max(1000).optional() }).parse(req.body ?? {});
    await approveDescriptionAndScorecard(s, staff(req), (req.params as any).id, body.override_reason ? { reason: body.override_reason } : undefined);
    return { ok: true };
  });
  app.post('/requisitions/:id/kit-draft', async (req) => {
    const { stages } = z.object({ stages: z.array(z.object({ key: z.string(), name: z.string(), competency_ids: z.array(z.string().uuid()) })).min(1) }).parse(req.body);
    return draftInterviewKit(s, staff(req), (req.params as any).id, stages);
  });
  app.put('/requisitions/:id/plan', async (req) => ({ planId: await saveAndApprovePlan(s, staff(req), (req.params as any).id, req.body) }));
  app.post('/requisitions/:id/publish', async (req) => { await publishRequisition(s, staff(req), (req.params as any).id); return { ok: true }; });

  // ---- Pipeline (kanban) ------------------------------------------------------------------------
  app.get('/requisitions/:id/pipeline', async (req) => {
    const ctx = staff(req);
    const r = await loadRequisition(s.db, ctx, (req.params as any).id);
    if (!can(ctx, 'application.read_all') && !(can(ctx, 'application.read_own_reqs') && r.hiring_manager_id === ctx.actor!.id)) throw new NotFoundError('Requisition');
    const settings = await getOrgSettings(s.db, ctx.orgId);
    const rows = await s.db.query(
      `select a.id, a.stage, a.source, a.created_at, a.stage_entered_at, a.first_response_at, a.human_review_only, a.is_demo, c.full_name_enc, c.possible_duplicate_of,
              (select count(*)::int from feedback f where f.application_id=a.id and f.status='submitted') as feedback_submitted,
              (select count(*)::int from interviews i where i.application_id=a.id and i.status='scheduled') as interviews_scheduled,
              (select count(*)::int from messages m where m.application_id=a.id and m.status='pending_approval') as messages_pending,
              (select count(*)::int from ai_outputs o where o.subject_type='application' and o.subject_id=a.id and o.agent='candidate_summary' and o.status='valid') as summaries
       from applications a join candidates c on c.id=a.candidate_id where a.requisition_id=$1 and a.org_id=$2 and c.erased_at is null
       order by a.created_at`, [r.id, ctx.orgId]);
    const now = s.now();
    const cards = rows.map((a: any) => ({
      id: a.id, stage: a.stage, name: s.crypto.decrypt(a.full_name_enc), source: a.source, applied_at: a.created_at, stage_entered_at: a.stage_entered_at,
      days_in_stage: Math.floor((now.getTime() - new Date(a.stage_entered_at).getTime()) / 86400000),
      next_action: STAGE_LABELS[a.stage as Stage].next,
      sla_breach: a.stage === 'applied' && !a.first_response_at && addBusinessDays(new Date(a.created_at), settings.first_response_sla_business_days) < now,
      flags: { possible_duplicate: !!a.possible_duplicate_of, human_review_only: a.human_review_only, messages_pending: a.messages_pending, demo: a.is_demo },
      feedback_submitted: a.feedback_submitted, interviews_scheduled: a.interviews_scheduled, has_summary: a.summaries > 0,
    }));
    return { requisition: { id: r.id, title: r.title, status: r.status }, cards };
  });

  // ---- Candidate profile ------------------------------------------------------------------------
  app.get('/applications/:id', async (req) => {
    const ctx = staff(req);
    const a = await loadApplication(s.db, ctx, (req.params as any).id);
    if (!can(ctx, 'application.read_all') && !can(ctx, 'application.read_own_reqs')) throw new NotFoundError('Application');
    const c = await s.db.one(`select * from candidates where id=$1`, [a.candidate_id]);
    const req0 = await s.db.one(`select questions from requisitions where id=$1`, [a.requisition_id]);
    const answers = s.crypto.decryptJson<Record<string, string>>(a.answers_enc) ?? {};
    const resume = await s.db.maybeOne(`select id, filename, mime, size_bytes, text_enc, created_at from resumes where application_id=$1 order by created_at desc limit 1`, [a.id]);
    const summaries = await s.db.query(
      `select id, status, output, validation, confidence, model, provider, prompt_key, prompt_version, policy_code, policy_version, injection_flags, redactions,
              disposition, disposition_note, disposition_at, created_at from ai_outputs where subject_type='application' and subject_id=$1 and agent='candidate_summary' order by created_at desc`, [a.id]);
    const messages = await s.db.query(`select id, direction, kind, subject, body, status, requires_approval, ai_output_id, created_at, sent_at from messages where application_id=$1 order by created_at`, [a.id]);
    const events = await s.db.query(`select e.type, e.from_stage, e.to_stage, e.at, u.name as actor from application_events e left join users u on u.id=e.actor_id where e.application_id=$1 order by e.at`, [a.id]);
    const tasks = await s.db.query(`select id, type, title, priority, due_at, status from tasks where application_id=$1 and status='open' and (type<>'accommodation' or $2) order by due_at nulls last`, [a.id, can(ctx, 'accommodation.manage')]);
    const interviews = await s.db.query(`select i.id, i.plan_stage_key, i.status, i.starts_at, i.ends_at, i.candidate_timezone, i.interviewer_timezone, i.feedback_due_at, u.name as interviewer from interviews i join users u on u.id=i.interviewer_id where i.application_id=$1 order by i.created_at`, [a.id]);
    const feedback = can(ctx, 'feedback.read_all')
      ? await s.db.query(`select f.id, f.ratings, f.status, f.submitted_at, u.name as interviewer from feedback f join users u on u.id=f.interviewer_id where f.application_id=$1 and f.status='submitted'`, [a.id])
      : [];
    const approvals = await s.db.query(`select ap.id, ap.action, ap.from_stage, ap.to_stage, ap.reason, ap.evidence, ap.created_at, u.name as actor from approvals ap join users u on u.id=ap.actor_id where ap.application_id=$1 order by ap.created_at`, [a.id]);
    const offers = await s.db.query(`select id, status, details_enc, approved_at, created_at from offers where application_id=$1 order by created_at desc`, [a.id]);
    const accommodation = await s.db.one(`select count(*)::int c, count(*) filter (where status<>'resolved')::int open from accommodation_requests where application_id=$1`, [a.id]);
    const plan = await s.db.maybeOne(`select stages from interview_plans where requisition_id=$1 and status='approved' order by created_at desc limit 1`, [a.requisition_id]);
    const scorecard = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='approved' order by version desc limit 1`, [a.requisition_id]);
    const competencies = scorecard ? await s.db.query(`select id, name, description, rubric from competencies where scorecard_id=$1 order by position`, [scorecard.id]) : [];
    await audit(s.db, ctx, { action: 'application.viewed', entityType: 'application', entityId: a.id, data: { contact_visible: can(ctx, 'candidate.contact_read') } });
    return {
      application: { id: a.id, stage: a.stage, stage_label: STAGE_LABELS[a.stage as Stage], source: a.source, created_at: a.created_at, stage_entered_at: a.stage_entered_at, job_title: a.job_title, requisition_id: a.requisition_id, human_review_only: a.human_review_only, legal_hold: a.legal_hold, is_demo: a.is_demo, jurisdiction_code: a.jurisdiction_code },
      candidate: {
        name: s.crypto.decrypt(c.full_name_enc), location: c.location, timezone: c.timezone,
        email: can(ctx, 'candidate.contact_read') ? s.crypto.decrypt(c.email_enc) : null,
        phone: can(ctx, 'candidate.contact_read') ? s.crypto.decrypt(c.phone_enc) : null,
        possible_duplicate_of: c.possible_duplicate_of, duplicate_reason: c.duplicate_reason,
      },
      questions: req0.questions,
      answers,
      resume: resume ? { id: resume.id, filename: resume.filename, mime: resume.mime, size_bytes: resume.size_bytes, text: s.crypto.decrypt(resume.text_enc), created_at: resume.created_at } : null,
      summaries, messages, events, tasks, interviews, feedback, approvals,
      offers: offers.map((o: any) => ({ id: o.id, status: o.status, details: s.crypto.decryptJson(o.details_enc), approved_at: o.approved_at, created_at: o.created_at })),
      accommodation: { exists: accommodation.c > 0, open: accommodation.open, details_visible_to_you: can(ctx, 'accommodation.manage') },
      plan_stages: plan?.stages ?? [],
      competencies,
      permissions: { decide: can(ctx, 'application.decide'), approve_offer: can(ctx, 'offer.approve'), schedule: can(ctx, 'interview.schedule'), send: can(ctx, 'message.approve_send'), ai: can(ctx, 'ai.run'), create_offer: can(ctx, 'offer.create') },
    };
  });

  app.post('/applications/:id/summary', async (req) => summarizeCandidate(s, staff(req), (req.params as any).id));
  app.post('/ai-outputs/:id/disposition', async (req) => {
    const body = z.object({ disposition: z.enum(['accepted', 'edited', 'rejected']), note: z.string().max(2000).optional(), corrected_output: z.any().optional() }).parse(req.body);
    await dispositionAiOutput(s, staff(req), (req.params as any).id, body);
    return { ok: true };
  });
  app.post('/applications/:id/decisions', async (req, reply) => {
    const ctx = staff(req);
    return idempotent(s, req, reply, ctx.orgId, async () => ({ status: 201, body: await decide(s, ctx, (req.params as any).id, req.body) }));
  });
  app.get('/applications/:id/decision-record', async (req) => decisionRecord(s, staff(req), (req.params as any).id));
  app.post('/applications/:id/interviews/propose', async (req) => {
    const body = z.object({ stage_key: z.string(), interviewer_id: z.string().uuid(), duration_minutes: z.number().int().min(15).max(240).optional() }).parse(req.body);
    const r = await proposeInterview(s, staff(req), (req.params as any).id, body);
    return { interviewId: r.interviewId, slots: r.slots };
  });
  app.get('/interviewers', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'interview.schedule');
    return s.db.query(`select distinct u.id, u.name, u.timezone from users u join user_roles ur on ur.user_id=u.id where u.org_id=$1 and ur.role_key in ('interviewer','hiring_manager') and u.status='active' order by u.name`, [ctx.orgId]);
  });

  // ---- Messages ---------------------------------------------------------------------------------
  app.post('/messages/:id/approve', async (req) => {
    const body = z.object({ subject: z.string().max(200).optional(), body: z.string().max(8000).optional() }).parse(req.body ?? {});
    return { status: await approveAndSend(s, staff(req), (req.params as any).id, body) };
  });
  app.post('/messages/:id/discard', async (req) => {
    const { reason } = z.object({ reason: z.string().min(3).max(500) }).parse(req.body);
    await discardMessage(s, staff(req), (req.params as any).id, reason);
    return { ok: true };
  });
  app.post('/applications/:id/messages', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'message.draft');
    const a = await loadApplication(s.db, ctx, (req.params as any).id);
    const body = z.object({ subject: z.string().min(2).max(200), body: z.string().min(2).max(8000) }).parse(req.body);
    const { createMessage } = await import('../domain/messages');
    return { id: await createMessage(s, ctx, { applicationId: a.id, kind: 'general', subject: body.subject, body: body.body, requiresApproval: true }) };
  });

  // ---- Offers -----------------------------------------------------------------------------------
  app.post('/applications/:id/offers', async (req, reply) => reply.status(201).send({ id: await createOffer(s, staff(req), (req.params as any).id, req.body) }));
  app.post('/offers/:id/approve', async (req) => {
    const { reason } = z.object({ reason: z.string().min(10).max(2000) }).parse(req.body);
    await approveOffer(s, staff(req), (req.params as any).id, reason);
    return { ok: true };
  });
  app.post('/offers/:id/response', async (req) => {
    const { status } = z.object({ status: z.enum(['extended', 'accepted', 'declined']) }).parse(req.body);
    await recordOfferResponse(s, staff(req), (req.params as any).id, status);
    return { ok: true };
  });

  // ---- Accommodations (restricted) -------------------------------------------------------------
  app.get('/accommodations', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'accommodation.manage');
    const rows = await s.db.query(
      `select ar.id, ar.application_id, ar.status, ar.details_enc, ar.created_at, ar.resolved_at, r.title as job_title, c.full_name_enc
       from accommodation_requests ar join applications a on a.id=ar.application_id join requisitions r on r.id=a.requisition_id join candidates c on c.id=a.candidate_id
       where ar.org_id=$1 order by (ar.status='resolved'), ar.created_at desc`, [ctx.orgId]);
    await audit(s.db, ctx, { action: 'accommodation.list_viewed', entityType: 'accommodation_request', entityId: null, data: { count: rows.length } });
    return rows.map((r: any) => ({ id: r.id, application_id: r.application_id, status: r.status, details: s.crypto.decrypt(r.details_enc), created_at: r.created_at, resolved_at: r.resolved_at, job_title: r.job_title, candidate: s.crypto.decrypt(r.full_name_enc) }));
  });
  app.post('/accommodations/:id/resolve', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'accommodation.manage');
    const { resolution } = z.object({ resolution: z.string().min(5).max(2000) }).parse(req.body);
    const r = await s.db.query(`update accommodation_requests set status='resolved', resolved_at=now(), resolution_enc=$3, assigned_to=$4 where id=$1 and org_id=$2 returning application_id`, [(req.params as any).id, ctx.orgId, s.crypto.encrypt(resolution), ctx.actor!.id]);
    if (!r.length) throw new NotFoundError('Accommodation request');
    await s.db.query(`update tasks set status='done', completed_at=now() where application_id=$1 and type='accommodation' and status='open'`, [r[0].application_id]);
    await audit(s.db, ctx, { action: 'accommodation.resolved', entityType: 'accommodation_request', entityId: (req.params as any).id, data: { application_id: r[0].application_id } });
    return { ok: true };
  });

  // ---- Sourcing ---------------------------------------------------------------------------------
  app.get('/sourcing/:reqId/search', async (req) => searchTalentPool(s, staff(req), (req.params as any).reqId));
  app.post('/sourcing/drafts', async (req) => {
    const body = z.object({ requisition_id: z.string().uuid(), prospect_id: z.string().uuid() }).parse(req.body);
    return draftOutreach(s, staff(req), body.requisition_id, body.prospect_id);
  });
  app.get('/sourcing/drafts', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'sourcing.search');
    return s.db.query(`select d.id, d.subject, d.body, d.status, d.created_at, d.ai_output_id, p.headline, r.title as job_title from outreach_drafts d join talent_pool_prospects p on p.id=d.prospect_id join requisitions r on r.id=d.requisition_id where d.org_id=$1 order by d.created_at desc`, [ctx.orgId]);
  });
  app.post('/sourcing/drafts/:id/approve', async (req) => {
    const { reason } = z.object({ reason: z.string().min(10).max(1000) }).parse(req.body);
    return { status: await approveOutreach(s, staff(req), (req.params as any).id, reason) };
  });
  app.post('/sourcing/drafts/:id/reject', async (req) => {
    const ctx = staff(req);
    requirePerm(ctx, 'outreach.approve');
    const r = await s.db.query(`update outreach_drafts set status='rejected' where id=$1 and org_id=$2 and status='pending_approval' returning ai_output_id`, [(req.params as any).id, ctx.orgId]);
    if (!r.length) throw new ValidationError('Draft not found or already handled');
    if (r[0].ai_output_id) await s.db.query(`update ai_outputs set disposition='rejected', disposition_by=$2, disposition_at=now() where id=$1`, [r[0].ai_output_id, ctx.actor!.id]);
    return { ok: true };
  });
};
