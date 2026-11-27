import { z } from 'zod';
import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { AuthzError, ConflictError, NotFoundError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { loadApplication } from './access';

export const OfferInput = z.object({ title: z.string().min(2).max(120), base_salary: z.string().min(1).max(60), start_date: z.string().min(4).max(30), notes: z.string().max(2000).optional() });

export async function createOffer(s: Services, ctx: Ctx, applicationId: string, raw: unknown) {
  const actor = requirePerm(ctx, 'offer.create');
  const input = OfferInput.parse(raw);
  const app = await loadApplication(s.db, ctx, applicationId);
  if (app.stage !== 'offer') throw new ValidationError('The hiring manager must move the application to the Offer stage first.');
  const open = await s.db.maybeOne(`select id from offers where application_id=$1 and status in ('draft','pending_approval','approved','extended')`, [applicationId]);
  if (open) throw new ConflictError('An offer is already in progress.');
  const row = await s.db.one(`insert into offers(org_id, application_id, status, details_enc, created_by) values ($1,$2,'pending_approval',$3,$4) returning id`,
    [ctx.orgId, applicationId, s.crypto.encryptJson(input), actor.id]);
  await s.db.query(`insert into tasks(org_id, application_id, assignee_id, type, title, priority) values ($1,$2,$3,'approve_offer','Approve offer','high')`, [ctx.orgId, applicationId, app.hiring_manager_id]);
  await audit(s.db, ctx, { action: 'offer.created', entityType: 'offer', entityId: row.id, data: { application_id: applicationId } });
  return row.id as string;
}

export async function approveOffer(s: Services, ctx: Ctx, offerId: string, reason: string) {
  const actor = requirePerm(ctx, 'offer.approve');
  const offer = await s.db.maybeOne(`select * from offers where id=$1 and org_id=$2`, [offerId, ctx.orgId]);
  if (!offer) throw new NotFoundError('Offer');
  const app = await loadApplication(s.db, ctx, offer.application_id);
  if (!can(ctx, 'application.read_all') && app.hiring_manager_id !== actor.id) throw new AuthzError('offer.approve (not your requisition)');
  if (offer.status !== 'pending_approval') throw new ConflictError(`Offer is ${offer.status}`);
  if (!reason || reason.trim().length < 10) throw new ValidationError('Give a reason of at least 10 characters.');
  await s.db.tx(async (t) => {
    await t.query(`update offers set status='approved', approved_by=$2, approved_at=now() where id=$1`, [offerId, actor.id]);
    await t.query(`insert into approvals(org_id, application_id, subject_type, subject_id, action, actor_id, actor_roles, reason, evidence) values ($1,$2,'offer',$3,'approve_offer',$4,$5,$6,$7::jsonb)`,
      [ctx.orgId, offer.application_id, offerId, actor.id, actor.roles, reason, j([{ type: 'offer', id: offerId }])]);
    await t.query(`update tasks set status='done', completed_at=now() where application_id=$1 and type='approve_offer' and status='open'`, [offer.application_id]);
  });
  await audit(s.db, ctx, { action: 'offer.approved', entityType: 'offer', entityId: offerId, data: { application_id: offer.application_id } });
}

/** Recruiter records the candidate's response (outside the system, e.g. by phone/e-signature). */
export async function recordOfferResponse(s: Services, ctx: Ctx, offerId: string, status: 'extended' | 'accepted' | 'declined') {
  requirePerm(ctx, 'offer.create');
  const offer = await s.db.maybeOne(`select * from offers where id=$1 and org_id=$2`, [offerId, ctx.orgId]);
  if (!offer) throw new NotFoundError('Offer');
  const allowed: Record<string, string[]> = { approved: ['extended'], extended: ['accepted', 'declined'] };
  if (!allowed[offer.status]?.includes(status)) throw new ConflictError(`Cannot move offer from ${offer.status} to ${status}`);
  await s.db.query(`update offers set status=$2 where id=$1`, [offerId, status]);
  await audit(s.db, ctx, { action: `offer.${status}`, entityType: 'offer', entityId: offerId, data: { application_id: offer.application_id } });
}
