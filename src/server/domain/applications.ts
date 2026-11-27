import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { systemCtx } from '../security/context';
import { ConflictError, NotFoundError, ValidationError } from '../security/rbac';
import { randomToken, sha256 } from '../security/crypto';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { extractText } from '../integrations/storage';
import { isValidTimeZone, addBusinessDays } from './time';
import { getOrgSettings } from './policy';
import { sendAcknowledgement, templateVars, escalate } from '../agents/coordinator';
import { templates } from '../agents/templates';
import { createMessage } from './messages';

const ALLOWED_MIME = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown'];

export const ApplyInput = z.object({
  full_name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  location: z.string().trim().max(120).optional().or(z.literal('')),
  timezone: z.string().refine(isValidTimeZone, 'Unknown time zone'),
  answers: z.record(z.string(), z.string().max(4000)).default({}),
  resume: z.object({ filename: z.string().max(200), mime: z.string(), data_base64: z.string() }).optional().nullable(),
  resume_text: z.string().max(40000).optional().or(z.literal('')),
  consents: z.object({ privacy_notice_id: z.string().uuid(), ai_notice_id: z.string().uuid() }),
  human_review_only: z.boolean().default(false),
  accommodation: z.string().max(2000).optional().or(z.literal('')),
  self_id: z.record(z.string(), z.string().max(60)).optional().nullable(),
  source: z.enum(['careers_site', 'referral', 'job_board', 'sourced', 'agency']).default('careers_site'),
});
export type ApplyInput = z.infer<typeof ApplyInput>;

export async function findOpenJob(s: Services, orgSlug: string, jobSlug: string) {
  const job = await s.db.maybeOne(
    `select r.*, o.name as org_name, o.slug as org_slug from requisitions r join organizations o on o.id=r.org_id
     where o.slug=$1 and r.slug=$2 and r.status='open' and r.description_status='approved'`, [orgSlug, jobSlug]);
  if (!job) throw new NotFoundError('Job');
  return job;
}

export async function activeNotices(s: Services, orgId: string, jurisdiction: string) {
  const rows = await s.db.query(
    `select distinct on (kind) id, kind, version, title, body, jurisdiction_code from notices
     where org_id=$1 and active and jurisdiction_code in ($2,'DEFAULT')
     order by kind, (jurisdiction_code = $2) desc, version desc`, [orgId, jurisdiction]);
  return Object.fromEntries(rows.map((r: any) => [r.kind, r]));
}

/** Public application submission. Returns the status token ONCE; only its hash is stored. */
export async function submitApplication(s: Services, orgSlug: string, jobSlug: string, raw: unknown, requestId: string) {
  const input = ApplyInput.parse(raw);
  const job = await findOpenJob(s, orgSlug, jobSlug);
  const ctx: Ctx = { ...systemCtx(job.org_id, requestId), actorType: 'candidate' };
  const notices = await activeNotices(s, job.org_id, job.jurisdiction_code);
  if (input.consents.privacy_notice_id !== notices.privacy?.id) throw new ValidationError('Please acknowledge the current privacy notice.');
  if (input.consents.ai_notice_id !== notices.ai_disclosure?.id) throw new ValidationError('Please acknowledge the current AI-use notice.');
  for (const q of job.questions as { id: string; label: string; required?: boolean }[])
    if (q.required && !input.answers[q.id]?.trim()) throw new ValidationError(`Please answer: ${q.label}`);

  let fileBuf: Buffer | null = null;
  if (input.resume) {
    if (!ALLOWED_MIME.includes(input.resume.mime)) throw new ValidationError('Resume must be PDF, DOCX, TXT or Markdown.');
    fileBuf = Buffer.from(input.resume.data_base64, 'base64');
    if (fileBuf.length > s.config.MAX_UPLOAD_BYTES) throw new ValidationError('Resume file is too large.');
  }
  const resumeText = (input.resume_text?.trim() || (fileBuf && input.resume ? extractText(input.resume.mime, fileBuf) : null)) ?? null;

  const emailHash = s.crypto.lookupHash(input.email, 'email');
  const phoneHash = s.crypto.lookupHash(input.phone || null, 'phone');
  const nameHash = s.crypto.lookupHash(input.full_name, 'name');
  const statusToken = randomToken();
  const storageKey = fileBuf ? s.files.put(job.org_id, fileBuf) : null;

  const result = await s.db.tx(async (t) => {
    let candidate = await t.maybeOne(`select id from candidates where org_id=$1 and email_hash=$2 and erased_at is null`, [job.org_id, emailHash]);
    if (candidate) {
      const dup = await t.maybeOne(`select id from applications where candidate_id=$1 and requisition_id=$2 and stage not in ('rejected','withdrawn')`, [candidate.id, job.id]);
      if (dup) throw new ConflictError('You already have an active application for this role. Use the status link from your confirmation email.');
      await t.query(`update candidates set full_name_enc=$2, phone_enc=coalesce($3, phone_enc), phone_hash=coalesce($4, phone_hash), name_hash=$5, location=$6, timezone=$7 where id=$1`,
        [candidate.id, s.crypto.encrypt(input.full_name), s.crypto.encrypt(input.phone || null), phoneHash, nameHash, input.location || null, input.timezone]);
    } else {
      // Possible duplicate under a different email: same name AND same phone. Flag for a human; never auto-merge.
      const possible = phoneHash
        ? await t.maybeOne(`select id from candidates where org_id=$1 and name_hash=$2 and phone_hash=$3 and erased_at is null limit 1`, [job.org_id, nameHash, phoneHash])
        : null;
      candidate = await t.one(
        `insert into candidates(org_id, full_name_enc, email_enc, email_hash, phone_enc, phone_hash, name_hash, location, timezone, possible_duplicate_of, duplicate_reason)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [job.org_id, s.crypto.encrypt(input.full_name), s.crypto.encrypt(input.email), emailHash, s.crypto.encrypt(input.phone || null), phoneHash, nameHash,
          input.location || null, input.timezone, possible?.id ?? null, possible ? 'Same name and phone number as an existing candidate with a different email' : null],
      );
    }
    const app = await t.one(
      `insert into applications(org_id, requisition_id, candidate_id, status_token_hash, answers_enc, source, human_review_only)
       values ($1,$2,$3,$4,$5,$6,$7) returning id, created_at`,
      [job.org_id, job.id, candidate.id, sha256(statusToken), s.crypto.encryptJson(input.answers), input.source, input.human_review_only],
    );
    if (fileBuf || resumeText) {
      await t.query(
        `insert into resumes(org_id, candidate_id, application_id, filename, mime, size_bytes, storage_key, text_enc, sha256) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [job.org_id, candidate.id, app.id, input.resume?.filename ?? 'pasted-resume.txt', input.resume?.mime ?? 'text/plain', fileBuf?.length ?? resumeText!.length,
          storageKey, s.crypto.encrypt(resumeText), sha256(fileBuf ?? Buffer.from(resumeText!))],
      );
    }
    for (const kind of ['privacy', 'ai_disclosure'] as const) {
      await t.query(`insert into consents(org_id, candidate_id, application_id, notice_id, notice_kind, notice_version, granted) values ($1,$2,$3,$4,$5,$6,true)`,
        [job.org_id, candidate.id, app.id, notices[kind].id, kind, notices[kind].version]);
    }
    if (input.self_id && Object.values(input.self_id).some((v) => v)) {
      await t.query(`insert into self_identifications(org_id, application_id, requisition_id, data_enc) values ($1,$2,$3,$4)`,
        [job.org_id, app.id, job.id, s.crypto.encryptJson(input.self_id)]);
    }
    if (input.accommodation?.trim()) {
      await t.query(`insert into accommodation_requests(org_id, application_id, candidate_id, details_enc) values ($1,$2,$3,$4)`,
        [job.org_id, app.id, candidate.id, s.crypto.encrypt(input.accommodation.trim())]);
    }
    await t.query(`insert into application_events(org_id, application_id, type, to_stage, data) values ($1,$2,'created','applied',$3::jsonb)`, [job.org_id, app.id, j({ source: input.source })]);
    const settings = await getOrgSettings(t, job.org_id);
    await t.query(
      `insert into tasks(org_id, application_id, requisition_id, assignee_id, type, title, due_at) values ($1,$2,$3,$4,'review_application','Review new application',$5)`,
      [job.org_id, app.id, job.id, job.recruiter_id, addBusinessDays(new Date(app.created_at), settings.first_response_sla_business_days)],
    );
    return { applicationId: app.id as string, candidateId: candidate.id as string, possibleDuplicate: !!(await t.maybeOne(`select possible_duplicate_of from candidates where id=$1 and possible_duplicate_of is not null`, [candidate.id])) };
  });

  await audit(s.db, ctx, { action: 'application.submitted', entityType: 'application', entityId: result.applicationId, data: { candidate_id: result.candidateId, requisition_id: job.id, has_resume: !!(fileBuf || resumeText), human_review_only: input.human_review_only, self_id_provided: !!input.self_id, accommodation_requested: !!input.accommodation?.trim() } });
  if (result.possibleDuplicate) await escalate(s, ctx, result.applicationId, 'duplicate_review', 'Possible duplicate candidate: review and merge manually if appropriate', { candidate_id: result.candidateId }, 'normal');
  if (input.accommodation?.trim()) {
    await escalate(s, ctx, result.applicationId, 'accommodation', 'Adjustment requested at application (restricted)', {});
    const t = templates.accommodation_ack(await templateVars(s, job.org_id, result.applicationId, statusToken));
    await createMessage(s, ctx, { applicationId: result.applicationId, kind: 'general', subject: t.subject, body: t.body, requiresApproval: false });
  }
  await sendAcknowledgement(s, ctx, result.applicationId, statusToken);
  return { applicationId: result.applicationId, statusToken };
}

export async function applicationByToken(s: Services, token: string) {
  const app = await s.db.maybeOne(
    `select a.*, r.title as job_title, r.jurisdiction_code, o.name as org_name, o.slug as org_slug, c.timezone as candidate_timezone, c.erased_at
     from applications a join requisitions r on r.id=a.requisition_id join organizations o on o.id=a.org_id join candidates c on c.id=a.candidate_id
     where a.status_token_hash=$1`, [sha256(token)]);
  if (!app || app.erased_at) throw new NotFoundError('Application');
  return app;
}
