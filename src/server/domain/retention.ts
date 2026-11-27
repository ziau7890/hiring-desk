import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm, systemCtx } from '../security/context';
import { NotFoundError, ValidationError, ConflictError } from '../security/rbac';
import { audit, redactAuditForEntity } from '../audit/audit';
import { j } from '../db/client';
import { getPolicy } from './policy';

/**
 * Candidate erasure. Removes or overwrites personal data, keeps a minimal, non-identifying shell
 * (stage, timestamps, source) for aggregate analytics and the audit trail. Audit payloads referencing
 * the candidate are pseudonymised; hashes are preserved so the chain still verifies.
 */
export async function eraseCandidate(s: Services, ctx: Ctx, candidateId: string, reason: string) {
  const cand = await s.db.maybeOne(`select id, erased_at from candidates where id=$1 and org_id=$2`, [candidateId, ctx.orgId]);
  if (!cand) throw new NotFoundError('Candidate');
  if (cand.erased_at) return { alreadyErased: true };
  const held = await s.db.maybeOne(`select id from applications where candidate_id=$1 and legal_hold`, [candidateId]);
  if (held) throw new ConflictError('A legal hold applies to this candidate. Erasure is blocked until the hold is lifted.');
  const appIds: string[] = (await s.db.query(`select id from applications where candidate_id=$1`, [candidateId])).map((r: any) => r.id);
  const files: string[] = (await s.db.query(`select storage_key from resumes where candidate_id=$1 and storage_key is not null`, [candidateId])).map((r: any) => r.storage_key);
  await s.db.tx(async (t) => {
    await t.query(`update candidates set full_name_enc=null, email_enc=null, email_hash=null, phone_enc=null, phone_hash=null, name_hash=null, location=null, possible_duplicate_of=null, erased_at=now() where id=$1`, [candidateId]);
    await t.query(`update candidates set possible_duplicate_of=null where possible_duplicate_of=$1`, [candidateId]);
    await t.query(`delete from resumes where candidate_id=$1`, [candidateId]);
    await t.query(`update applications set answers_enc=null where candidate_id=$1`, [candidateId]);
    await t.query(`delete from self_identifications where application_id = any($1::uuid[])`, [appIds]);
    await t.query(`update accommodation_requests set details_enc=$2, resolution_enc=null where candidate_id=$1`, [candidateId, s.crypto.encrypt('[erased]')]);
    await t.query(`update messages set subject='[erased]', body='[erased]' where application_id = any($1::uuid[])`, [appIds]);
    await t.query(`update outbox set to_enc=$2, body='[erased]' where message_id in (select id from messages where application_id = any($1::uuid[]))`, [appIds, s.crypto.encrypt('[erased]')]);
    await t.query(`update feedback set notes_enc=null, ratings=(select coalesce(jsonb_agg(r - 'evidence'), '[]'::jsonb) from jsonb_array_elements(ratings) r) where application_id = any($1::uuid[])`, [appIds]);
    await t.query(`update ai_outputs set output=null, corrected_output=null, injection_flags='[]'::jsonb where subject_type='application' and subject_id = any($1::uuid[])`, [appIds]);
    await t.query(`update offers set details_enc=$2 where application_id = any($1::uuid[])`, [appIds, s.crypto.encryptJson({ erased: true })]);
    await t.query(`update applications set status_token_hash='erased:' || id::text where candidate_id=$1`, [candidateId]);
  });
  for (const f of files) s.files.delete(f);
  const redacted = await redactAuditForEntity(s.db, ctx.orgId, [candidateId, ...appIds]);
  await audit(s.db, ctx, { action: 'candidate.erased', entityType: 'candidate_tombstone', entityId: null, data: { reason, applications: appIds.length, audit_events_pseudonymised: redacted } });
  return { alreadyErased: false, applications: appIds.length, auditEventsPseudonymised: redacted };
}

/** Everything held about a candidate, decrypted, for a data-subject export. */
export async function exportCandidateData(s: Services, ctx: Ctx, candidateId: string) {
  const c = await s.db.maybeOne(`select * from candidates where id=$1 and org_id=$2`, [candidateId, ctx.orgId]);
  if (!c) throw new NotFoundError('Candidate');
  const apps = await s.db.query(`select a.*, r.title from applications a join requisitions r on r.id=a.requisition_id where a.candidate_id=$1`, [candidateId]);
  const appIds = apps.map((a: any) => a.id);
  const out = {
    exported_at: s.now().toISOString(),
    candidate: { name: s.crypto.decrypt(c.full_name_enc), email: s.crypto.decrypt(c.email_enc), phone: s.crypto.decrypt(c.phone_enc), location: c.location, timezone: c.timezone, created_at: c.created_at },
    applications: await Promise.all(apps.map(async (a: any) => ({
      id: a.id, job_title: a.title, stage: a.stage, source: a.source, created_at: a.created_at, human_review_only: a.human_review_only,
      answers: s.crypto.decryptJson(a.answers_enc),
      resumes: (await s.db.query(`select filename, mime, created_at, text_enc from resumes where application_id=$1`, [a.id])).map((r: any) => ({ filename: r.filename, mime: r.mime, created_at: r.created_at, text: s.crypto.decrypt(r.text_enc) })),
      consents: await s.db.query(`select notice_kind, notice_version, granted, created_at from consents where application_id=$1`, [a.id]),
      messages: await s.db.query(`select direction, kind, subject, body, status, created_at, sent_at from messages where application_id=$1 order by created_at`, [a.id]),
      decisions: await s.db.query(`select action, from_stage, to_stage, reason, created_at from approvals where application_id=$1 order by created_at`, [a.id]),
      interviews: await s.db.query(`select plan_stage_key, starts_at, status from interviews where application_id=$1`, [a.id]),
      feedback: await s.db.query(`select ratings, status, submitted_at from feedback where application_id=$1 and status='submitted'`, [a.id]),
      ai_outputs: await s.db.query(`select feature, model, prompt_key, prompt_version, output, disposition, created_at from ai_outputs where subject_type='application' and subject_id=$1`, [a.id]),
      self_identification: (await s.db.query(`select data_enc from self_identifications where application_id=$1`, [a.id])).map((r: any) => s.crypto.decryptJson(r.data_enc)),
      accommodation_requests: (await s.db.query(`select details_enc, status, created_at from accommodation_requests where application_id=$1`, [a.id])).map((r: any) => ({ details: s.crypto.decrypt(r.details_enc), status: r.status, created_at: r.created_at })),
    }))),
  };
  await audit(s.db, ctx, { action: 'candidate.exported', entityType: 'candidate', entityId: candidateId, data: { applications: appIds.length } });
  return out;
}

export async function createDsr(s: Services, ctx: Ctx, candidateId: string, type: 'export' | 'delete' | 'correct', via: 'status_page' | 'staff', details?: string) {
  const app = await s.db.maybeOne(`select r.jurisdiction_code from applications a join requisitions r on r.id=a.requisition_id where a.candidate_id=$1 order by a.created_at desc limit 1`, [candidateId]);
  const policy = await getPolicy(s.db, ctx.orgId, app?.jurisdiction_code ?? 'DEFAULT');
  const due = new Date(s.now().getTime() + policy.config.dsr_response_days * 86400000);
  const open = await s.db.maybeOne(`select id from data_subject_requests where candidate_id=$1 and type=$2 and status in ('received','in_progress')`, [candidateId, type]);
  if (open) return open.id as string;
  const row = await s.db.one(`insert into data_subject_requests(org_id, candidate_id, type, requested_via, details, due_at) values ($1,$2,$3,$4,$5,$6) returning id`,
    [ctx.orgId, candidateId, type, via, details ?? null, due]);
  await s.db.query(`insert into tasks(org_id, type, title, due_at, priority, data) values ($1,'dsr',$2,$3,'high',$4::jsonb)`, [ctx.orgId, `Data ${type} request`, due, j({ dsr_id: row.id })]);
  await audit(s.db, ctx, { action: 'dsr.received', entityType: 'data_subject_request', entityId: row.id, data: { type, candidate_id: candidateId } });
  return row.id as string;
}

export async function processDsr(s: Services, ctx: Ctx, dsrId: string, decision: { action: 'complete' | 'reject'; note: string }) {
  const actor = requirePerm(ctx, 'dsr.manage');
  const dsr = await s.db.maybeOne(`select * from data_subject_requests where id=$1 and org_id=$2`, [dsrId, ctx.orgId]);
  if (!dsr) throw new NotFoundError('Request');
  if (!['received', 'in_progress'].includes(dsr.status)) throw new ConflictError(`Request is ${dsr.status}`);
  if (!decision.note || decision.note.trim().length < 5) throw new ValidationError('Add a short note.');
  let result: unknown = { note: decision.note };
  if (decision.action === 'complete') {
    if (dsr.type === 'export') result = { note: decision.note, export: await exportCandidateData(s, ctx, dsr.candidate_id) };
    if (dsr.type === 'delete') result = { note: decision.note, erasure: await eraseCandidate(s, ctx, dsr.candidate_id, `DSR ${dsrId}`) };
  }
  await s.db.query(`update data_subject_requests set status=$2, completed_by=$3, completed_at=now(), result=$4::jsonb where id=$1`,
    [dsrId, decision.action === 'complete' ? 'completed' : 'rejected', actor.id, j(dsr.type === 'export' ? result : { note: decision.note, ...(result as any) })]);
  await s.db.query(`update tasks set status='done', completed_at=now() where org_id=$1 and type='dsr' and data->>'dsr_id'=$2`, [ctx.orgId, dsrId]);
  await audit(s.db, ctx, { action: `dsr.${decision.action}`, entityType: 'data_subject_request', entityId: dsrId, data: { type: dsr.type } });
  return result;
}

/**
 * Retention sweep (daily job). For each closed application past its retention period (by jurisdiction),
 * erase the candidate if they have no other active or in-retention applications and no legal hold.
 * AI output payloads older than their retention period are also cleared.
 */
export async function runRetentionSweep(s: Services, orgId: string) {
  const ctx = systemCtx(orgId, 'retention-sweep');
  const policies = await s.db.query(`select * from retention_policies where org_id=$1`, [orgId]);
  const days = (cat: string, jur: string) =>
    (policies.find((p: any) => p.data_category === cat && p.jurisdiction_code === jur) ?? policies.find((p: any) => p.data_category === cat && !p.jurisdiction_code))?.retention_days as number | undefined;
  const candidates = await s.db.query(
    `select c.id, max(a.final_disposition_at) as last_closed, bool_or(a.stage in ('applied','screening','interviewing','offer')) as active, bool_or(a.legal_hold) as held,
            (array_agg(r.jurisdiction_code order by a.created_at desc))[1] as jurisdiction_code
     from candidates c join applications a on a.candidate_id=c.id join requisitions r on r.id=a.requisition_id
     where c.org_id=$1 and c.erased_at is null group by c.id`, [orgId]);
  let erased = 0;
  for (const c of candidates) {
    if (c.active || c.held || !c.last_closed) continue;
    const d = days('candidate_pii', c.jurisdiction_code);
    if (!d) continue;
    if (new Date(c.last_closed).getTime() + d * 86400000 < s.now().getTime()) {
      await eraseCandidate(s, ctx, c.id, `Retention period (${d} days) expired`);
      erased++;
    }
  }
  const aiDays = days('ai_output', 'DEFAULT') ?? days('ai_output', '');
  let aiCleared = 0;
  if (aiDays) {
    const rows = await s.db.query(`update ai_outputs set output=null, corrected_output=null where org_id=$1 and output is not null and created_at < $2 returning id`, [orgId, new Date(s.now().getTime() - aiDays * 86400000)]);
    aiCleared = rows.length;
  }
  await audit(s.db, ctx, { action: 'retention.sweep', entityType: 'organization', entityId: orgId, data: { erased, ai_outputs_cleared: aiCleared } });
  return { erased, aiCleared };
}
