import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { ConflictError, NotFoundError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { formatInZone, partsInZone } from './time';
import { loadApplication } from './access';
import { getOrgSettings } from './policy';
import { createMessage } from './messages';
import { templateVars } from '../agents/coordinator';
import { templates } from '../agents/templates';

async function busyFor(s: Services, orgId: string, interviewerId: string) {
  const rows = await s.db.query(`select starts_at, ends_at from interviews where org_id=$1 and interviewer_id=$2 and status='scheduled'`, [orgId, interviewerId]);
  return rows.map((r: any) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) }));
}

/** Offer interview slots to the candidate (coordinator agent, deterministic). */
export async function proposeInterview(s: Services, ctx: Ctx, applicationId: string, args: { stage_key: string; interviewer_id: string; duration_minutes?: number }) {
  requirePerm(ctx, 'interview.schedule');
  const app = await loadApplication(s.db, ctx, applicationId);
  if (app.stage !== 'interviewing') throw new ValidationError('Move the application to Interviewing (a human decision) before scheduling.');
  const interviewer = await s.db.maybeOne(`select u.id, u.timezone from users u join user_roles ur on ur.user_id=u.id where u.id=$1 and u.org_id=$2 and ur.role_key in ('interviewer','hiring_manager','recruiter') limit 1`, [args.interviewer_id, ctx.orgId]);
  if (!interviewer) throw new NotFoundError('Interviewer');
  const cand = await s.db.one(`select timezone from candidates where id=$1`, [app.candidate_id]);
  const duration = args.duration_minutes ?? 60;
  const all = await s.calendar.freeSlots({ interviewerTz: interviewer.timezone, busy: await busyFor(s, ctx.orgId, interviewer.id), from: s.now(), days: 10, durationMinutes: duration, max: 80 });
  // Prefer times that are also reasonable for the candidate (08:00–20:00 their time); fall back to any interviewer slot.
  const humane = all.filter((d) => {
    const p = partsInZone(d, cand.timezone);
    const startMin = p.hour * 60 + p.minute;
    return startMin >= 8 * 60 && startMin + duration <= 20 * 60;
  });
  const slots = (humane.length ? humane : all).slice(0, 6);
  if (!slots.length) throw new ValidationError('No free slots in the next 10 days for this interviewer.');
  if (!humane.length)
    await s.db.query(`insert into tasks(org_id, application_id, type, title, priority, data) values ($1,$2,'scheduling','No overlap with candidate daytime hours; consider another interviewer or ask the candidate','normal',$3::jsonb)`,
      [ctx.orgId, applicationId, j({ candidate_timezone: cand.timezone, interviewer_timezone: interviewer.timezone })]);
  const iv = await s.db.one(
    `insert into interviews(org_id, application_id, plan_stage_key, interviewer_id, candidate_timezone, interviewer_timezone, proposed_slots, status)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,'proposed') returning id`,
    [ctx.orgId, applicationId, args.stage_key, interviewer.id, cand.timezone, interviewer.timezone, j(slots.map((d) => ({ start: d.toISOString(), minutes: duration })))],
  );
  const t = templates.scheduling_invite(await templateVars(s, ctx.orgId, applicationId), slots.map((d) => formatInZone(d, cand.timezone)));
  await createMessage(s, ctx, { applicationId, kind: 'scheduling', subject: t.subject, body: t.body, requiresApproval: false });
  await audit(s.db, ctx, { action: 'interview.proposed', entityType: 'interview', entityId: iv.id, data: { application_id: applicationId, slots: slots.length } });
  return { interviewId: iv.id as string, slots };
}

/** Candidate books one of the offered slots from the status page. */
export async function bookSlot(s: Services, ctx: Ctx, applicationId: string, interviewId: string, startIso: string) {
  const iv = await s.db.maybeOne(`select * from interviews where id=$1 and application_id=$2 and org_id=$3`, [interviewId, applicationId, ctx.orgId]);
  if (!iv) throw new NotFoundError('Interview');
  if (iv.status !== 'proposed') throw new ConflictError('This interview is already scheduled or cancelled.');
  const slot = (iv.proposed_slots as { start: string; minutes: number }[]).find((x) => new Date(x.start).getTime() === new Date(startIso).getTime());
  if (!slot) throw new ValidationError('That time is not one of the offered options.');
  const start = new Date(slot.start);
  const end = new Date(start.getTime() + slot.minutes * 60000);
  if (start <= s.now()) throw new ValidationError('That time has passed. Please choose another.');
  const clash = (await busyFor(s, ctx.orgId, iv.interviewer_id)).some((b) => start < b.end && end > b.start);
  if (clash) throw new ConflictError('That time was just taken. Please choose another option.');
  const settings = await getOrgSettings(s.db, ctx.orgId);
  const ev = await s.calendar.createEvent({ start, end, title: 'Interview' });
  await s.db.query(
    `update interviews set starts_at=$2, ends_at=$3, status='scheduled', calendar_event_id=$4, feedback_due_at=$5 where id=$1`,
    [interviewId, start, end, ev.eventId, new Date(end.getTime() + settings.feedback_sla_hours * 3600000)],
  );
  await s.db.query(`insert into feedback(org_id, interview_id, application_id, interviewer_id) values ($1,$2,$3,$4) on conflict do nothing`, [ctx.orgId, interviewId, applicationId, iv.interviewer_id]);
  await s.db.query(`insert into application_events(org_id, application_id, type, data) values ($1,$2,'interview_scheduled',$3::jsonb)`, [ctx.orgId, applicationId, j({ interview_id: interviewId })]);
  await s.db.query(`insert into tasks(org_id, application_id, assignee_id, type, title, due_at, data) values ($1,$2,$3,'feedback_due','Submit structured interview feedback',$4,$5::jsonb)`,
    [ctx.orgId, applicationId, iv.interviewer_id, new Date(end.getTime() + settings.feedback_sla_hours * 3600000), j({ interview_id: interviewId })]);
  const when = `${formatInZone(start, iv.candidate_timezone)}`;
  const t = templates.interview_confirmation(await templateVars(s, ctx.orgId, applicationId), when);
  await createMessage(s, ctx, { applicationId, kind: 'scheduling', subject: t.subject, body: t.body, requiresApproval: false });
  await audit(s.db, ctx, { action: 'interview.scheduled', entityType: 'interview', entityId: interviewId, data: { application_id: applicationId, starts_at: start.toISOString() } });
  return { start, end, candidateLocal: formatInZone(start, iv.candidate_timezone), interviewerLocal: formatInZone(start, iv.interviewer_timezone) };
}

/** Candidate asks for different times: cancel the booking (if any) and offer new options. */
export async function requestReschedule(s: Services, ctx: Ctx, applicationId: string, interviewId: string) {
  const iv = await s.db.maybeOne(`select * from interviews where id=$1 and application_id=$2 and org_id=$3`, [interviewId, applicationId, ctx.orgId]);
  if (!iv) throw new NotFoundError('Interview');
  if (!['proposed', 'scheduled'].includes(iv.status)) throw new ConflictError('This interview cannot be rescheduled.');
  if (iv.calendar_event_id) await s.calendar.cancelEvent(iv.calendar_event_id);
  const duration = (iv.proposed_slots as any[])[0]?.minutes ?? 60;
  const existingStarts = new Set((iv.proposed_slots as any[]).map((x) => x.start));
  const busy = (await busyFor(s, ctx.orgId, iv.interviewer_id)).filter((b) => !iv.starts_at || b.start.getTime() !== new Date(iv.starts_at).getTime());
  const fresh = (await s.calendar.freeSlots({ interviewerTz: iv.interviewer_timezone, busy, from: s.now(), days: 14, durationMinutes: duration, max: 12 }))
    .filter((d) => !existingStarts.has(d.toISOString())).slice(0, 6);
  await s.db.query(`update interviews set status='proposed', starts_at=null, ends_at=null, calendar_event_id=null, proposed_slots=$2::jsonb where id=$1`,
    [interviewId, j(fresh.map((d) => ({ start: d.toISOString(), minutes: duration })))]);
  await s.db.query(`update tasks set status='cancelled' where org_id=$1 and type='feedback_due' and data->>'interview_id'=$2 and status='open'`, [ctx.orgId, interviewId]);
  const t = templates.scheduling_invite(await templateVars(s, ctx.orgId, applicationId), fresh.map((d) => formatInZone(d, iv.candidate_timezone)));
  await createMessage(s, ctx, { applicationId, kind: 'scheduling', subject: t.subject, body: t.body, requiresApproval: false });
  await audit(s.db, ctx, { action: 'interview.reschedule_requested', entityType: 'interview', entityId: interviewId, data: { application_id: applicationId } });
  return { slots: fresh };
}

/** Reminder job: candidate reminders 24h ahead; interviewer feedback reminders when overdue. */
export async function runReminders(s: Services, ctx: Ctx) {
  const soon = await s.db.query(
    `select id, application_id, starts_at, candidate_timezone from interviews where org_id=$1 and status='scheduled' and reminder_sent_at is null
     and starts_at between $2 and $3`, [ctx.orgId, s.now(), new Date(s.now().getTime() + 24 * 3600000)]);
  for (const iv of soon) {
    const t = templates.reminder(await templateVars(s, ctx.orgId, iv.application_id), formatInZone(new Date(iv.starts_at), iv.candidate_timezone));
    await createMessage(s, ctx, { applicationId: iv.application_id, kind: 'reminder', subject: t.subject, body: t.body, requiresApproval: false });
    await s.db.query(`update interviews set reminder_sent_at=now() where id=$1`, [iv.id]);
  }
  const overdue = await s.db.query(
    `select t.id from tasks t where t.org_id=$1 and t.type='feedback_due' and t.status='open' and t.due_at < $2 and t.priority <> 'high'`, [ctx.orgId, s.now()]);
  for (const t of overdue) await s.db.query(`update tasks set priority='high', title='Overdue: submit structured interview feedback' where id=$1`, [t.id]);
  return { candidateReminders: soon.length, overdueFeedback: overdue.length };
}
