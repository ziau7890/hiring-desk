import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { AuthzError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { lintCriteria, scan } from '../ai/guardrails';
import { loadRequisition } from './access';
import { isValidTimeZone } from './time';

export async function listRequisitions(s: Services, ctx: Ctx) {
  requirePerm(ctx, 'req.read', 'application.read_all');
  const own = !can(ctx, 'application.read_all');
  return s.db.query(
    `select r.id, r.title, r.slug, r.department, r.location, r.remote_policy, r.status, r.jurisdiction_code, r.description_status, r.is_demo,
            hm.name as hiring_manager, rc.name as recruiter, r.hiring_manager_id, r.recruiter_id,
            (select status from scorecards sc where sc.requisition_id=r.id order by version desc limit 1) as scorecard_status,
            (select count(*)::int from applications a where a.requisition_id=r.id and a.stage in ('applied','screening','interviewing','offer')) as active_applications
     from requisitions r left join users hm on hm.id=r.hiring_manager_id left join users rc on rc.id=r.recruiter_id
     where r.org_id=$1 ${own ? 'and r.hiring_manager_id=$2' : ''} order by r.created_at`,
    own ? [ctx.orgId, ctx.actor!.id] : [ctx.orgId],
  );
}

export const RequisitionInput = z.object({
  title: z.string().trim().min(3).max(120),
  department: z.string().trim().min(2).max(80),
  location: z.string().trim().min(2).max(120),
  remote_policy: z.enum(['onsite', 'hybrid', 'remote']),
  jurisdiction_code: z.string().min(2).max(40),
  hiring_manager_id: z.string().uuid(),
  salary_range: z.string().max(80).optional(),
  questions: z.array(z.object({ id: z.string().regex(/^[a-z0-9_]+$/), label: z.string().min(3).max(300), required: z.boolean().default(false), sensitive: z.boolean().default(false) })).max(10).default([]),
});

export async function createRequisition(s: Services, ctx: Ctx, raw: unknown) {
  const actor = requirePerm(ctx, 'req.write');
  const input = RequisitionInput.parse(raw);
  const hm = await s.db.maybeOne(`select id from users where id=$1 and org_id=$2`, [input.hiring_manager_id, ctx.orgId]);
  if (!hm) throw new ValidationError('Hiring manager not found in this organization');
  const slugBase = input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const n = (await s.db.one(`select count(*)::int c from requisitions where org_id=$1 and slug like $2`, [ctx.orgId, `${slugBase}%`])).c;
  const row = await s.db.one(
    `insert into requisitions(org_id, title, slug, department, location, remote_policy, jurisdiction_code, hiring_manager_id, recruiter_id, salary_range, questions)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) returning id`,
    [ctx.orgId, input.title, n ? `${slugBase}-${n + 1}` : slugBase, input.department, input.location, input.remote_policy, input.jurisdiction_code, input.hiring_manager_id, actor.id, input.salary_range ?? null, j(input.questions)],
  );
  await audit(s.db, ctx, { action: 'requisition.created', entityType: 'requisition', entityId: row.id });
  return row.id as string;
}

export const CompetencyInput = z.object({
  name: z.string().min(2).max(80),
  description: z.string().min(5).max(400),
  job_related_rationale: z.string().min(5).max(400),
  keywords: z.array(z.string().max(40)).max(12).default([]),
  rubric: z.object({ '1': z.string().min(3), '2': z.string().min(3), '3': z.string().min(3), '4': z.string().min(3) }),
});
export const DraftInput = z.object({ description_md: z.string().min(50).max(10000), competencies: z.array(CompetencyInput).min(2).max(10), ai_output_id: z.string().uuid().optional().nullable() });

export async function saveDescriptionDraft(s: Services, ctx: Ctx, reqId: string, raw: unknown) {
  const actor = requirePerm(ctx, 'scorecard.write');
  const input = DraftInput.parse(raw);
  const req = await loadRequisition(s.db, ctx, reqId);
  for (const c of input.competencies) {
    const hits = scan(`${c.name} ${c.description}`, 'competency', ['protected_trait', 'prohibited_inference']);
    if (hits.length) throw new ValidationError(`Competency "${c.name}" is not job-related (${hits.map((h) => h.term).join(', ')}).`);
  }
  const scId = await s.db.tx(async (t) => {
    await t.query(`update requisitions set description_md=$2, description_status='draft', description_approved_by=null, description_approved_at=null where id=$1`, [reqId, input.description_md]);
    await t.query(`update scorecards set status='superseded' where requisition_id=$1 and status='draft'`, [reqId]);
    const v = (await t.one(`select coalesce(max(version),0)+1 as v from scorecards where requisition_id=$1`, [reqId])).v;
    const sc = await t.one(`insert into scorecards(org_id, requisition_id, version, status, ai_output_id) values ($1,$2,$3,'draft',$4) returning id`, [ctx.orgId, reqId, v, input.ai_output_id ?? null]);
    let pos = 0;
    for (const c of input.competencies)
      await t.query(`insert into competencies(org_id, scorecard_id, name, description, job_related_rationale, keywords, weight, rubric, position) values ($1,$2,$3,$4,$5,$6,1,$7::jsonb,$8)`,
        [ctx.orgId, sc.id, c.name, c.description, c.job_related_rationale, c.keywords, j(c.rubric), pos++]);
    return sc.id as string;
  });
  if (input.ai_output_id) {
    const ai = await s.db.maybeOne(`select output from ai_outputs where id=$1 and org_id=$2 and subject_id=$3`, [input.ai_output_id, ctx.orgId, reqId]);
    if (ai?.output) {
      const same = ai.output.description_md === input.description_md && JSON.stringify(ai.output.competencies.map((c: any) => c.name)) === JSON.stringify(input.competencies.map((c) => c.name));
      await s.db.query(`update ai_outputs set disposition=$2, disposition_by=$3, disposition_at=now(), corrected_output=$4::jsonb where id=$1 and disposition='pending'`,
        [input.ai_output_id, same ? 'accepted' : 'edited', actor.id, same ? null : j(input)]);
    }
  }
  await audit(s.db, ctx, { action: 'requisition.draft_saved', entityType: 'requisition', entityId: req.id, data: { scorecard_id: scId, ai_output_id: input.ai_output_id ?? null } });
  return scId;
}

/** Hiring-manager approval of description + scorecard. Deterministic lint must pass (or be explicitly overridden with a reason). */
export async function approveDescriptionAndScorecard(s: Services, ctx: Ctx, reqId: string, override?: { reason: string }) {
  const actor = requirePerm(ctx, 'req.approve_description');
  requirePerm(ctx, 'scorecard.approve');
  const req = await loadRequisition(s.db, ctx, reqId);
  if (req.hiring_manager_id !== actor.id) throw new AuthzError('req.approve_description (not your requisition)');
  const flags = lintCriteria(req.description_md);
  if (flags.length && !(override?.reason && override.reason.trim().length >= 20))
    throw new ValidationError('The description contains flagged criteria. Revise it, or approve with a documented job-related justification.', { flags });
  const sc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='draft' order by version desc limit 1`, [reqId]);
  const approvedSc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='approved' order by version desc limit 1`, [reqId]);
  if (!sc && !approvedSc) throw new ValidationError('Create a scorecard draft first.');
  await s.db.tx(async (t) => {
    await t.query(`update requisitions set description_status='approved', description_approved_by=$2, description_approved_at=now() where id=$1`, [reqId, actor.id]);
    if (sc) {
      await t.query(`update scorecards set status='superseded' where requisition_id=$1 and status='approved'`, [reqId]);
      await t.query(`update scorecards set status='approved', approved_by=$2, approved_at=now() where id=$1`, [sc.id, actor.id]);
    }
  });
  await audit(s.db, ctx, { action: 'requisition.description_approved', entityType: 'requisition', entityId: reqId, data: { scorecard_id: sc?.id ?? approvedSc?.id, flags_overridden: flags.length ? flags.map((f) => f.text) : [], override_reason: override?.reason ?? null } });
}

export const PlanInput = z.object({
  stages: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), name: z.string().min(2).max(80), duration_minutes: z.number().int().min(15).max(240), competency_ids: z.array(z.string().uuid()).min(1) })).min(1).max(6),
  kit: z.any(),
  ai_output_id: z.string().uuid().optional().nullable(),
});
export async function saveAndApprovePlan(s: Services, ctx: Ctx, reqId: string, raw: unknown) {
  const actor = requirePerm(ctx, 'scorecard.approve');
  const input = PlanInput.parse(raw);
  const req = await loadRequisition(s.db, ctx, reqId);
  if (req.hiring_manager_id !== actor.id && !can(ctx, 'application.read_all')) throw new AuthzError('scorecard.approve (not your requisition)');
  const sc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='approved' order by version desc limit 1`, [reqId]);
  if (!sc) throw new ValidationError('Approve the scorecard first.');
  const valid = new Set((await s.db.query(`select id from competencies where scorecard_id=$1`, [sc.id])).map((r: any) => r.id));
  for (const st of input.stages) for (const c of st.competency_ids) if (!valid.has(c)) throw new ValidationError('Plan references a competency not on the approved scorecard.');
  const row = await s.db.one(
    `insert into interview_plans(org_id, requisition_id, scorecard_id, stages, kit, status, approved_by, approved_at, ai_output_id) values ($1,$2,$3,$4::jsonb,$5::jsonb,'approved',$6,now(),$7) returning id`,
    [ctx.orgId, reqId, sc.id, j(input.stages), j(input.kit ?? {}), actor.id, input.ai_output_id ?? null],
  );
  if (input.ai_output_id) await s.db.query(`update ai_outputs set disposition='accepted', disposition_by=$2, disposition_at=now() where id=$1 and disposition='pending'`, [input.ai_output_id, actor.id]);
  await audit(s.db, ctx, { action: 'interview_plan.approved', entityType: 'interview_plan', entityId: row.id, data: { requisition_id: reqId } });
  return row.id as string;
}

export async function publishRequisition(s: Services, ctx: Ctx, reqId: string) {
  requirePerm(ctx, 'req.write');
  const req = await loadRequisition(s.db, ctx, reqId);
  if (req.description_status !== 'approved') throw new ValidationError('The hiring manager must approve the description before publishing.');
  const sc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='approved'`, [reqId]);
  if (!sc) throw new ValidationError('The scorecard must be approved before publishing.');
  await s.db.query(`update requisitions set status='open', opened_at=coalesce(opened_at, now()) where id=$1`, [reqId]);
  const posted = await s.jobBoards.publish({ id: reqId, title: req.title, location: req.location, url: `${s.config.PUBLIC_BASE_URL}/careers/${req.slug}` });
  await audit(s.db, ctx, { action: 'requisition.published', entityType: 'requisition', entityId: reqId, data: { job_board: s.jobBoards.name, external_id: posted.externalId } });
}

export function assertTz(tz: string) {
  if (!isValidTimeZone(tz)) throw new ValidationError('Unknown time zone');
}
