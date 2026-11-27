import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { addBusinessDays } from './time';
import { getOrgSettings } from './policy';
import { STAGES } from '../../shared/domain';

export interface Cell { value: number | null; n: number | null; suppressed: boolean }

/** Small-cell suppression: groups smaller than k are not shown and not estimated. */
export const cell = (n: number, value: number | null, k: number): Cell =>
  n < k ? { value: null, n: null, suppressed: true } : { value, n, suppressed: false };

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
const DAY = 86400000;

export async function computeMetrics(s: Services, ctx: Ctx, opts: { requisitionId?: string } = {}) {
  requirePerm(ctx, 'analytics.read');
  const k = s.config.ANALYTICS_MIN_CELL;
  const now = s.now();
  const settings = await getOrgSettings(s.db, ctx.orgId);
  const reqFilter = opts.requisitionId ? 'and a.requisition_id = $2' : '';
  const params = opts.requisitionId ? [ctx.orgId, opts.requisitionId] : [ctx.orgId];

  const apps = await s.db.query(
    `select a.id, a.stage, a.source, a.created_at, a.first_response_at, a.stage_entered_at, r.recruiter_id
     from applications a join requisitions r on r.id=a.requisition_id where a.org_id=$1 ${reqFilter}`, params);
  const events = await s.db.query(
    `select e.application_id, e.type, e.from_stage, e.to_stage, e.at from application_events e join applications a on a.id=e.application_id
     where e.org_id=$1 ${reqFilter} order by e.at asc`, params);

  // Time to first response (hours, excludes automatic acknowledgements).
  const ttfr = apps.filter((a) => a.first_response_at).map((a) => (new Date(a.first_response_at).getTime() - new Date(a.created_at).getTime()) / 3600000);

  // Time in stage (days): from entering a stage until leaving it (or now for current stage).
  const byApp = new Map<string, any[]>();
  for (const e of events) if (e.type === 'stage_changed') (byApp.get(e.application_id) ?? byApp.set(e.application_id, []).get(e.application_id)!).push(e);
  const durations: Record<string, number[]> = Object.fromEntries(STAGES.map((st) => [st, []]));
  for (const a of apps) {
    let stage = 'applied';
    let since = new Date(a.created_at).getTime();
    for (const e of byApp.get(a.id) ?? []) {
      durations[stage]?.push((new Date(e.at).getTime() - since) / DAY);
      stage = e.to_stage; since = new Date(e.at).getTime();
    }
    if (['applied', 'screening', 'interviewing', 'offer'].includes(stage)) durations[stage]?.push((now.getTime() - since) / DAY);
  }
  const timeInStage: Record<string, Cell> = {};
  for (const st of ['applied', 'screening', 'interviewing', 'offer']) {
    const xs = durations[st];
    timeInStage[st] = cell(xs.length, round1(xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null), k);
  }

  // Time to schedule (days): entering interviewing -> first interview scheduled.
  const tts: number[] = [];
  for (const a of apps) {
    const entered = (byApp.get(a.id) ?? []).find((e) => e.to_stage === 'interviewing');
    const sched = events.find((e) => e.application_id === a.id && e.type === 'interview_scheduled');
    if (entered && sched) tts.push((new Date(sched.at).getTime() - new Date(entered.at).getTime()) / DAY);
  }

  // Feedback completion: submitted on time / interviews that have happened.
  const fb = await s.db.one(
    `select count(*)::int as due,
            count(f.id) filter (where f.status='submitted' and f.submitted_at <= i.feedback_due_at)::int as on_time,
            count(f.id) filter (where f.status='submitted')::int as submitted
     from interviews i join applications a on a.id=i.application_id
     left join feedback f on f.interview_id=i.id
     where i.org_id=$1 ${reqFilter} and i.status in ('scheduled','completed') and i.ends_at < now()`, params);

  // Drop-off: withdrawals by the stage the candidate left.
  const dropOff: Record<string, Cell> = {};
  for (const st of ['applied', 'screening', 'interviewing', 'offer']) {
    const n = events.filter((e) => e.type === 'stage_changed' && e.to_stage === 'withdrawn' && e.from_stage === st).length;
    const entered = st === 'applied' ? apps.length : events.filter((e) => e.type === 'stage_changed' && e.to_stage === st).length;
    dropOff[st] = cell(entered, entered ? round1((n / entered) * 100) : null, k);
  }

  // Source conversion.
  const reached = (appId: string, st: string) => (byApp.get(appId) ?? []).some((e) => e.to_stage === st);
  const sources: Record<string, { applied: Cell; to_interview_pct: Cell; to_offer_pct: Cell }> = {};
  for (const src of [...new Set(apps.map((a) => a.source))]) {
    const group = apps.filter((a) => a.source === src);
    const n = group.length;
    sources[src] = {
      applied: cell(n, n, k),
      to_interview_pct: cell(n, round1((group.filter((a) => reached(a.id, 'interviewing')).length / n) * 100), k),
      to_offer_pct: cell(n, round1((group.filter((a) => reached(a.id, 'offer')).length / n) * 100), k),
    };
  }

  // Workload (staff, not candidates — no suppression needed).
  const recruiterLoad = await s.db.query(
    `select u.name, count(a.id)::int as open_applications from applications a join requisitions r on r.id=a.requisition_id join users u on u.id=r.recruiter_id
     where a.org_id=$1 ${reqFilter} and a.stage in ('applied','screening','interviewing','offer') group by u.name order by 2 desc`, params);
  const interviewerLoad = await s.db.query(
    `select u.name, count(i.id)::int as upcoming_interviews from interviews i join users u on u.id=i.interviewer_id join applications a on a.id=i.application_id
     where i.org_id=$1 ${reqFilter} and i.status='scheduled' and i.starts_at between now() and now() + interval '14 days' group by u.name order by 2 desc`, params);

  // SLA: first-response breaches among active applications.
  const slaBreaches = apps.filter((a) => a.stage === 'applied' && !a.first_response_at && addBusinessDays(new Date(a.created_at), settings.first_response_sla_business_days) < now).length;
  const openFeedbackOverdue = await s.db.one(
    `select count(*)::int c from interviews i join applications a on a.id=i.application_id left join feedback f on f.interview_id=i.id and f.status='submitted'
     where i.org_id=$1 ${reqFilter} and i.status in ('scheduled','completed') and i.feedback_due_at < now() and f.id is null`, params);

  const suppressedCount = [...Object.values(timeInStage), ...Object.values(dropOff), ...Object.values(sources).flatMap((x) => Object.values(x))].filter((c) => c.suppressed).length;
  return {
    min_cell: k,
    total_applications: cell(apps.length, apps.length, k),
    time_to_first_response_hours: cell(ttfr.length, round1(median(ttfr)), k),
    time_in_stage_days: timeInStage,
    time_to_schedule_days: cell(tts.length, round1(median(tts)), k),
    feedback_completion: cell(fb.due, fb.due ? round1(fb.on_time / fb.due) : null, k),
    feedback_overdue: openFeedbackOverdue.c,
    drop_off_pct: dropOff,
    source_conversion: sources,
    workload: { recruiters: recruiterLoad, interviewers: interviewerLoad },
    sla: { first_response_breaches: slaBreaches, first_response_business_days: settings.first_response_sla_business_days, feedback_hours: settings.feedback_sla_hours },
    suppressed_count: suppressedCount,
  };
}

/** Aggregate voluntary self-ID by furthest stage reached. Separate permission, suppressed. Never used in selection. */
export async function diversityAggregate(s: Services, ctx: Ctx, requisitionId?: string) {
  requirePerm(ctx, 'diversity.aggregate');
  const k = s.config.ANALYTICS_MIN_CELL;
  const rows = await s.db.query(
    `select si.data_enc, a.stage from self_identifications si join applications a on a.id=si.application_id where si.org_id=$1 ${requisitionId ? 'and si.requisition_id=$2' : ''}`,
    requisitionId ? [ctx.orgId, requisitionId] : [ctx.orgId],
  );
  const counts: Record<string, Record<string, Record<string, number>>> = {};
  for (const r of rows) {
    const data = s.crypto.decryptJson<Record<string, string>>(r.data_enc) ?? {};
    for (const [field, value] of Object.entries(data)) {
      if (!value || value === 'prefer_not_to_say') continue;
      counts[field] ??= {};
      counts[field][value] ??= { applied: 0, interviewing_or_later: 0 };
      counts[field][value].applied++;
      if (['interviewing', 'offer', 'hired'].includes(r.stage)) counts[field][value].interviewing_or_later++;
    }
  }
  const out: Record<string, Record<string, { applied: Cell; interviewing_or_later: Cell }>> = {};
  for (const [field, vals] of Object.entries(counts))
    for (const [v, c] of Object.entries(vals)) {
      out[field] ??= {};
      out[field][v] = { applied: cell(c.applied, c.applied, k), interviewing_or_later: cell(c.applied, c.interviewing_or_later, k) };
    }
  return { min_cell: k, respondents: cell(rows.length, rows.length, k), breakdown: out, note: 'Voluntary data. Stored separately and never available to reviewers, interviewers or AI features.' };
}
