import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { AuthzError, ConflictError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import type { Stage } from '../../shared/domain';
import { loadApplication, assertCanDecide } from './access';
import { draftStatusUpdate } from '../agents/coordinator';

/**
 * Deterministic application state machine. This is the ONLY code that changes `applications.stage`
 * for staff decisions. AI agents have no access to it. Every transition writes an approval record
 * (actor, roles, timestamp, reason, evidence) in the same transaction as the state change.
 */
export const TRANSITIONS: Record<Stage, Stage[]> = {
  applied: ['screening', 'rejected'],
  screening: ['interviewing', 'rejected'],
  interviewing: ['offer', 'rejected'],
  offer: ['hired', 'rejected'],
  rejected: ['screening'],      // reconsideration after human review
  hired: [],
  withdrawn: [],
};

export const Evidence = z.object({
  type: z.enum(['resume', 'answer', 'feedback', 'ai_output', 'interview', 'note', 'offer']),
  id: z.string().optional(),
  note: z.string().max(1000).optional(),
});
export const DecisionInput = z.object({
  to_stage: z.enum(['screening', 'interviewing', 'offer', 'hired', 'rejected']),
  expected_stage: z.enum(['applied', 'screening', 'interviewing', 'offer', 'hired', 'rejected', 'withdrawn']),
  reason: z.string().trim().min(10, 'Give a reason of at least 10 characters').max(2000),
  evidence: z.array(Evidence).min(1, 'Link at least one piece of evidence'),
});
export type DecisionInput = z.infer<typeof DecisionInput>;

function actionFor(from: Stage, to: Stage) {
  if (to === 'rejected') return 'reject';
  if (from === 'rejected') return 'reconsider';
  if (to === 'offer') return 'offer';
  if (to === 'hired') return 'hire';
  return 'advance';
}

async function validateEvidence(s: Services, ctx: Ctx, appId: string, evidence: DecisionInput['evidence']) {
  for (const e of evidence) {
    if (e.type === 'note') {
      if (!e.note || e.note.trim().length < 10) throw new ValidationError('A note used as evidence must be at least 10 characters.');
      continue;
    }
    if (!e.id) throw new ValidationError(`Evidence of type ${e.type} must reference an id.`);
    const table = { resume: 'resumes', answer: 'applications', feedback: 'feedback', ai_output: 'ai_outputs', interview: 'interviews', offer: 'offers' }[e.type];
    const col = e.type === 'answer' ? 'id' : e.type === 'ai_output' ? 'subject_id' : 'application_id';
    const row = await s.db.maybeOne(`select * from ${table} where id=$1 and org_id=$2 and ${col}=$3`, [e.type === 'answer' ? appId : e.id, ctx.orgId, appId]);
    if (!row) throw new ValidationError(`Evidence ${e.type}:${e.id} does not belong to this application.`);
    if (e.type === 'ai_output' && !['accepted', 'edited'].includes(row.disposition))
      throw new ValidationError('AI output can only be cited after a person has reviewed it (accepted or edited).');
    if (e.type === 'feedback' && row.status !== 'submitted') throw new ValidationError('Only submitted feedback can be cited.');
  }
}

export async function decide(s: Services, ctx: Ctx, applicationId: string, raw: unknown) {
  const input = DecisionInput.parse(raw);
  if (ctx.actorType !== 'user' || !ctx.actor) throw new AuthzError('human decision-maker');
  const app = await loadApplication(s.db, ctx, applicationId);
  assertCanDecide(ctx, app);
  const from = app.stage as Stage;
  const to = input.to_stage as Stage;
  if (from !== input.expected_stage) throw new ConflictError(`This application is now "${from}". Refresh and review before deciding.`);
  if (!TRANSITIONS[from].includes(to)) throw new ValidationError(`Cannot move from ${from} to ${to}.`);

  // Stage-specific rules.
  if (to === 'offer') {
    requirePerm(ctx, 'offer.approve');
    if (!can(ctx, 'application.read_all') && app.hiring_manager_id !== ctx.actor.id) throw new AuthzError('offer.approve (not your requisition)');
    const fb = await s.db.one(`select count(*)::int c from feedback where application_id=$1 and status='submitted'`, [applicationId]);
    if (fb.c < 1) throw new ValidationError('At least one submitted structured interview feedback is required before an offer.');
  }
  if (to === 'hired') {
    const offer = await s.db.maybeOne(`select id from offers where application_id=$1 and status='accepted'`, [applicationId]);
    if (!offer) throw new ValidationError('An approved offer must be accepted by the candidate before marking as hired.');
  }
  await validateEvidence(s, ctx, applicationId, input.evidence);
  const aiIds = input.evidence.filter((e) => e.type === 'ai_output').map((e) => e.id!);
  const action = actionFor(from, to);
  const terminal = to === 'hired' || to === 'rejected';

  const approval = await s.db.tx(async (t) => {
    const updated = await t.query(
      `update applications set stage=$2, stage_entered_at=now(), final_disposition_at=$4 where id=$1 and stage=$3 returning id`,
      [applicationId, to, from, terminal ? new Date() : null],
    );
    if (!updated.length) throw new ConflictError('The application changed while you were deciding. Refresh and try again.');
    const ap = await t.one(
      `insert into approvals(org_id, application_id, subject_type, subject_id, action, from_stage, to_stage, actor_id, actor_roles, reason, evidence, ai_output_ids)
       values ($1,$2,'application',$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) returning id, created_at`,
      [ctx.orgId, applicationId, action, from, to, ctx.actor!.id, ctx.actor!.roles, input.reason, j(input.evidence), aiIds],
    );
    await t.query(`insert into application_events(org_id, application_id, type, from_stage, to_stage, actor_id, data) values ($1,$2,'stage_changed',$3,$4,$5,$6::jsonb)`,
      [ctx.orgId, applicationId, from, to, ctx.actor!.id, j({ approval_id: ap.id })]);
    await t.query(`update tasks set status='done', completed_at=now() where application_id=$1 and org_id=$2 and type in ('review_application','reconsideration') and status='open'`, [applicationId, ctx.orgId]);
    return ap;
  });
  await audit(s.db, ctx, { action: `application.${action}`, entityType: 'application', entityId: applicationId, data: { approval_id: approval.id, from, to, evidence_count: input.evidence.length, ai_output_ids: aiIds } });
  // Candidate notification is drafted from an approved template and queued for human approval.
  const messageId = await draftStatusUpdate(s, ctx, applicationId, to);
  return { approvalId: approval.id as string, from, to, messageId };
}

/** Candidate-initiated withdrawal (status page). Not a staff decision; recorded and audited. */
export async function withdraw(s: Services, ctx: Ctx, applicationId: string) {
  const app = await s.db.one(`select stage from applications where id=$1 and org_id=$2`, [applicationId, ctx.orgId]);
  if (['hired', 'rejected', 'withdrawn'].includes(app.stage)) throw new ConflictError('This application is already closed.');
  await s.db.tx(async (t) => {
    await t.query(`update applications set stage='withdrawn', stage_entered_at=now(), final_disposition_at=now() where id=$1`, [applicationId]);
    await t.query(`insert into application_events(org_id, application_id, type, from_stage, to_stage) values ($1,$2,'stage_changed',$3,'withdrawn')`, [ctx.orgId, applicationId, app.stage]);
    await t.query(`update interviews set status='cancelled' where application_id=$1 and status in ('proposed','scheduled')`, [applicationId]);
    await t.query(`update tasks set status='cancelled', completed_at=now() where application_id=$1 and status='open'`, [applicationId]);
  });
  await audit(s.db, ctx, { action: 'application.withdrawn', entityType: 'application', entityId: applicationId, data: { from: app.stage } });
}

/** Record a human disposition on an AI output (accept / edit / reject), with optional correction. */
export async function dispositionAiOutput(s: Services, ctx: Ctx, aiOutputId: string, d: { disposition: 'accepted' | 'edited' | 'rejected'; note?: string; corrected_output?: unknown }) {
  const actor = requirePerm(ctx, 'ai.disposition');
  const row = await s.db.maybeOne(`select id, subject_type, subject_id, status from ai_outputs where id=$1 and org_id=$2`, [aiOutputId, ctx.orgId]);
  if (!row) throw new ValidationError('AI output not found');
  if (row.subject_type === 'application') await loadApplication(s.db, ctx, row.subject_id); // scope check
  if (row.status !== 'valid') throw new ValidationError('Only valid AI outputs can be dispositioned.');
  if (d.disposition !== 'accepted' && (!d.note || d.note.trim().length < 5)) throw new ValidationError('Explain the edit or rejection in a short note.');
  await s.db.query(
    `update ai_outputs set disposition=$2, disposition_by=$3, disposition_at=now(), disposition_note=$4, corrected_output=$5::jsonb where id=$1`,
    [aiOutputId, d.disposition, actor.id, d.note ?? null, d.corrected_output === undefined ? null : j(d.corrected_output)],
  );
  await audit(s.db, ctx, { action: `ai.disposition.${d.disposition}`, entityType: 'ai_output', entityId: aiOutputId, data: { application_id: row.subject_type === 'application' ? row.subject_id : undefined } });
}
