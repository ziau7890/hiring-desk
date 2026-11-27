import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { ConflictError, NotFoundError } from '../security/rbac';
import { audit } from '../audit/audit';
import { sendEmail } from '../integrations/email';
import { j } from '../db/client';

export async function candidateContact(s: Services, orgId: string, applicationId: string) {
  const row = await s.db.one(
    `select c.full_name_enc, c.email_enc, c.erased_at from applications a join candidates c on c.id=a.candidate_id where a.id=$1 and a.org_id=$2`,
    [applicationId, orgId],
  );
  const full = s.crypto.decrypt(row.full_name_enc) ?? '';
  return { email: s.crypto.decrypt(row.email_enc), fullName: full, firstName: full.split(/\s+/)[0] || 'there', erased: !!row.erased_at };
}

export async function createMessage(
  s: Services, ctx: Ctx,
  m: { applicationId: string; kind: string; subject: string; body: string; requiresApproval: boolean; aiOutputId?: string | null; direction?: 'outbound' | 'inbound'; status?: string },
) {
  const status = m.status ?? (m.requiresApproval ? 'pending_approval' : 'approved');
  const row = await s.db.one(
    `insert into messages(org_id, application_id, direction, kind, subject, body, status, requires_approval, ai_output_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [ctx.orgId, m.applicationId, m.direction ?? 'outbound', m.kind, m.subject, m.body, status, m.requiresApproval, m.aiOutputId ?? null, ctx.actor?.id ?? null],
  );
  if (m.requiresApproval && status === 'pending_approval') {
    await s.db.query(
      `insert into tasks(org_id, application_id, type, title, priority, data) values ($1,$2,'approve_message',$3,'normal',$4::jsonb)`,
      [ctx.orgId, m.applicationId, `Review and send: ${m.subject}`, j({ message_id: row.id })],
    );
  }
  await audit(s.db, ctx, { action: 'message.created', entityType: 'message', entityId: row.id, data: { application_id: m.applicationId, kind: m.kind, status } });
  if (status === 'approved') await deliver(s, ctx, row.id);
  return row.id as string;
}

/** Deliver an approved message through the outbox (idempotent on message id). */
export async function deliver(s: Services, ctx: Ctx, messageId: string) {
  const msg = await s.db.one(`select * from messages where id=$1 and org_id=$2`, [messageId, ctx.orgId]);
  if (msg.status === 'sent') return 'duplicate';
  const contact = await candidateContact(s, ctx.orgId, msg.application_id);
  if (contact.erased || !contact.email) {
    await s.db.query(`update messages set status='failed' where id=$1`, [messageId]);
    return 'failed';
  }
  const res = await sendEmail(s.db, s.crypto, s.email, {
    orgId: ctx.orgId, messageId, to: contact.email, subject: msg.subject, body: msg.body, idempotencyKey: `message:${messageId}`,
  });
  const ok = res.status === 'sent' || res.status === 'duplicate';
  await s.db.query(`update messages set status=$2, sent_at=case when $2='sent' then now() else sent_at end where id=$1`, [messageId, ok ? 'sent' : 'failed']);
  if (ok) {
    await s.db.query(`update applications set first_response_at=coalesce(first_response_at, now()) where id=$1 and $2 <> 'acknowledgement'`, [msg.application_id, msg.kind]);
    await s.db.query(`insert into application_events(org_id, application_id, type, actor_id, data) values ($1,$2,'message_sent',$3,$4::jsonb)`, [ctx.orgId, msg.application_id, ctx.actor?.id ?? null, j({ message_id: messageId, kind: msg.kind })]);
  }
  await audit(s.db, ctx, { action: ok ? 'message.sent' : 'message.failed', entityType: 'message', entityId: messageId, data: { application_id: msg.application_id, outbox_id: res.outboxId } });
  return ok ? 'sent' : 'failed';
}

/** Human approval of a candidate-facing message. Edits are allowed and recorded. */
export async function approveAndSend(s: Services, ctx: Ctx, messageId: string, edits?: { subject?: string; body?: string }) {
  const actor = requirePerm(ctx, 'message.approve_send');
  const msg = await s.db.maybeOne(`select * from messages where id=$1 and org_id=$2`, [messageId, ctx.orgId]);
  if (!msg) throw new NotFoundError('Message');
  if (msg.status !== 'pending_approval' && msg.status !== 'escalated') throw new ConflictError(`Message is ${msg.status}`);
  const edited = !!(edits && ((edits.subject && edits.subject !== msg.subject) || (edits.body && edits.body !== msg.body)));
  await s.db.query(
    `update messages set subject=coalesce($2,subject), body=coalesce($3,body), status='approved', approved_by=$4, approved_at=now() where id=$1`,
    [messageId, edits?.subject ?? null, edits?.body ?? null, actor.id],
  );
  await s.db.query(`update tasks set status='done', completed_at=now() where org_id=$1 and type='approve_message' and data->>'message_id'=$2 and status='open'`, [ctx.orgId, messageId]);
  if (msg.ai_output_id) {
    await s.db.query(`update ai_outputs set disposition=$2, disposition_by=$3, disposition_at=now() where id=$1 and org_id=$4 and disposition='pending'`,
      [msg.ai_output_id, edited ? 'edited' : 'accepted', actor.id, ctx.orgId]);
  }
  await audit(s.db, ctx, { action: 'message.approved', entityType: 'message', entityId: messageId, data: { application_id: msg.application_id, edited } });
  return deliver(s, ctx, messageId);
}

export async function discardMessage(s: Services, ctx: Ctx, messageId: string, reason: string) {
  const actor = requirePerm(ctx, 'message.approve_send');
  const msg = await s.db.maybeOne(`select * from messages where id=$1 and org_id=$2`, [messageId, ctx.orgId]);
  if (!msg) throw new NotFoundError('Message');
  await s.db.query(`update messages set status='failed', body=body || $2 where id=$1`, [messageId, `\n\n[Discarded by reviewer: ${reason}]`]);
  await s.db.query(`update tasks set status='cancelled', completed_at=now() where org_id=$1 and type='approve_message' and data->>'message_id'=$2 and status='open'`, [ctx.orgId, messageId]);
  if (msg.ai_output_id) await s.db.query(`update ai_outputs set disposition='rejected', disposition_by=$2, disposition_at=now(), disposition_note=$3 where id=$1`, [msg.ai_output_id, actor.id, reason]);
  await audit(s.db, ctx, { action: 'message.discarded', entityType: 'message', entityId: messageId, data: { application_id: msg.application_id } });
}
