import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { ConflictError, NotFoundError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { scan } from '../ai/guardrails';
import { redactPII } from '../ai/sanitize';

export async function assignedInterviews(s: Services, ctx: Ctx) {
  const actor = requirePerm(ctx, 'interview.read_assigned', 'feedback.submit');
  return s.db.query(
    `select i.id, i.application_id, i.plan_stage_key, i.starts_at, i.ends_at, i.status, i.feedback_due_at, i.interviewer_timezone,
            r.title as job_title, f.status as feedback_status, f.submitted_at
     from interviews i join applications a on a.id=i.application_id join requisitions r on r.id=a.requisition_id
     left join feedback f on f.interview_id=i.id and f.interviewer_id=i.interviewer_id
     where i.org_id=$1 and i.interviewer_id=$2 and i.status in ('scheduled','completed') order by i.starts_at`, [ctx.orgId, actor.id]);
}

/** Everything an interviewer needs, and nothing more: no contact details, no other feedback until submitted. */
export async function interviewWorkspace(s: Services, ctx: Ctx, interviewId: string) {
  const actor = requirePerm(ctx, 'interview.read_assigned', 'feedback.read_all');
  const iv = await s.db.maybeOne(`select * from interviews where id=$1 and org_id=$2`, [interviewId, ctx.orgId]);
  if (!iv || (iv.interviewer_id !== actor.id && !can(ctx, 'feedback.read_all'))) throw new NotFoundError('Interview');
  const app = await s.db.one(`select a.id, a.requisition_id, a.candidate_id, r.title from applications a join requisitions r on r.id=a.requisition_id where a.id=$1`, [iv.application_id]);
  const cand = await s.db.one(`select full_name_enc from candidates where id=$1`, [app.candidate_id]);
  const plan = await s.db.maybeOne(`select stages, kit, scorecard_id from interview_plans where requisition_id=$1 and status='approved' order by created_at desc limit 1`, [app.requisition_id]);
  const stage = (plan?.stages ?? []).find((x: any) => x.key === iv.plan_stage_key);
  const competencies = plan ? await s.db.query(`select id, name, description, rubric from competencies where scorecard_id=$1 order by position`, [plan.scorecard_id]) : [];
  const stageComps = competencies.filter((c: any) => !stage?.competency_ids?.length || stage.competency_ids.includes(c.id));
  const kitStage = (plan?.kit?.stages ?? []).find((x: any) => x.stage_key === iv.plan_stage_key);
  const resume = await s.db.maybeOne(`select text_enc from resumes where application_id=$1 order by created_at desc limit 1`, [iv.application_id]);
  const mine = await s.db.maybeOne(`select * from feedback where interview_id=$1 and interviewer_id=$2`, [interviewId, iv.interviewer_id]);
  const others = mine?.status === 'submitted' || can(ctx, 'feedback.read_all')
    ? await s.db.query(`select f.ratings, f.status, f.submitted_at, u.name from feedback f join users u on u.id=f.interviewer_id where f.application_id=$1 and f.interviewer_id<>$2 and f.status='submitted'`, [iv.application_id, iv.interviewer_id])
    : null;
  return {
    interview: { id: iv.id, stage_key: iv.plan_stage_key, stage_name: stage?.name ?? iv.plan_stage_key, starts_at: iv.starts_at, ends_at: iv.ends_at, feedback_due_at: iv.feedback_due_at, status: iv.status, interviewer_timezone: iv.interviewer_timezone },
    candidate: { display_name: s.crypto.decrypt(cand.full_name_enc) ?? 'Candidate', application_id: iv.application_id },
    job_title: app.title,
    competencies: stageComps,
    questions: kitStage?.questions ?? [],
    debrief_template: plan?.kit?.debrief_template ?? [],
    resume_text: resume ? redactPII(s.crypto.decrypt(resume.text_enc) ?? '').text : null,
    feedback: mine ? { ...mine, notes: s.crypto.decrypt(mine.notes_enc), notes_enc: undefined } : null,
    other_feedback: others,
    other_feedback_hidden_reason: others ? null : 'Other interviewers’ feedback is hidden until you submit yours, to keep assessments independent.',
  };
}

export const FeedbackInput = z.object({
  ratings: z.array(z.object({ competency_id: z.string().uuid(), score: z.number().int().min(1).max(4).nullable(), evidence: z.string().max(2000) })),
  notes: z.string().max(8000).default(''),
  submit: z.boolean().default(false),
  acknowledge_warnings: z.boolean().default(false),
});

export async function saveFeedback(s: Services, ctx: Ctx, interviewId: string, raw: unknown) {
  const actor = requirePerm(ctx, 'feedback.submit');
  const input = FeedbackInput.parse(raw);
  const iv = await s.db.maybeOne(`select * from interviews where id=$1 and org_id=$2 and interviewer_id=$3`, [interviewId, ctx.orgId, actor.id]);
  if (!iv) throw new NotFoundError('Interview');
  const existing = await s.db.maybeOne(`select id, status from feedback where interview_id=$1 and interviewer_id=$2`, [interviewId, actor.id]);
  if (existing?.status === 'submitted') throw new ConflictError('Feedback has already been submitted. Contact the recruiter to amend it.');
  const ws = await interviewWorkspace(s, ctx, interviewId);
  const allowed = new Set(ws.competencies.map((c: any) => c.id));
  for (const r of input.ratings) if (!allowed.has(r.competency_id)) throw new ValidationError('Rating references a competency not in this interview’s scorecard.');
  const warnings = scan([input.notes, ...input.ratings.map((r) => r.evidence)].join('\n'), 'feedback', ['protected_trait', 'prohibited_inference', 'final_decision']);
  if (input.submit) {
    const missing = ws.competencies.filter((c: any) => !input.ratings.find((r) => r.competency_id === c.id));
    if (missing.length) throw new ValidationError(`Rate every competency, or mark it "not assessed": ${missing.map((m: any) => m.name).join(', ')}`);
    const thin = input.ratings.filter((r) => r.score !== null && r.evidence.trim().length < 15);
    if (thin.length) throw new ValidationError('Each score needs specific evidence (at least a sentence) describing what the candidate said or did.');
    if (warnings.length && !input.acknowledge_warnings)
      throw new ValidationError('Your feedback mentions topics that are not job-related. Please revise, or confirm they are job-related.', { warnings: [...new Set(warnings.map((w) => w.term))] });
  }
  const status = input.submit ? 'submitted' : 'draft';
  const row = await s.db.one(
    `insert into feedback(org_id, interview_id, application_id, interviewer_id, ratings, notes_enc, status, submitted_at)
     values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
     on conflict (interview_id, interviewer_id) do update set ratings=excluded.ratings, notes_enc=excluded.notes_enc, status=excluded.status, submitted_at=excluded.submitted_at
     returning id`,
    [ctx.orgId, interviewId, iv.application_id, actor.id, j(input.ratings), s.crypto.encrypt(input.notes), status, input.submit ? s.now() : null],
  );
  if (input.submit) {
    await s.db.query(`update interviews set status='completed' where id=$1 and ends_at < now()`, [interviewId]);
    await s.db.query(`update tasks set status='done', completed_at=now() where org_id=$1 and type='feedback_due' and data->>'interview_id'=$2 and status='open'`, [ctx.orgId, interviewId]);
    await s.db.query(`insert into application_events(org_id, application_id, type, actor_id, data) values ($1,$2,'feedback_submitted',$3,$4::jsonb)`, [ctx.orgId, iv.application_id, actor.id, j({ feedback_id: row.id })]);
    await audit(s.db, ctx, { action: 'feedback.submitted', entityType: 'feedback', entityId: row.id, data: { application_id: iv.application_id, interview_id: interviewId, warnings_acknowledged: warnings.length ? [...new Set(warnings.map((w) => w.term))] : [] } });
  }
  return { id: row.id as string, status, warnings: [...new Set(warnings.map((w) => w.term))] };
}
