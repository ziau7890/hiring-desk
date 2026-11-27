import type { Db } from '../db/client';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { AuthzError, NotFoundError } from '../security/rbac';

/**
 * Resource-scoped access checks. Every lookup is filtered by org_id first, so a foreign id is
 * indistinguishable from a missing one (404, never 403) and cannot leak existence across tenants.
 */
export async function loadRequisition(db: Db, ctx: Ctx, id: string) {
  requirePerm(ctx, 'req.read', 'application.read_all');
  const req = await db.maybeOne(`select * from requisitions where id=$1 and org_id=$2`, [id, ctx.orgId]);
  if (!req) throw new NotFoundError('Requisition');
  if (!can(ctx, 'application.read_all') && req.hiring_manager_id !== ctx.actor!.id) throw new NotFoundError('Requisition');
  return req;
}

export async function loadApplication(db: Db, ctx: Ctx, id: string) {
  const app = await db.maybeOne(
    `select a.*, r.title as job_title, r.hiring_manager_id, r.recruiter_id, r.jurisdiction_code
     from applications a join requisitions r on r.id=a.requisition_id and r.org_id=a.org_id
     where a.id=$1 and a.org_id=$2`,
    [id, ctx.orgId],
  );
  if (!app) throw new NotFoundError('Application');
  if (can(ctx, 'application.read_all')) return app;
  if (can(ctx, 'application.read_own_reqs') && app.hiring_manager_id === ctx.actor?.id) return app;
  if (can(ctx, 'interview.read_assigned')) {
    const assigned = await db.maybeOne(`select 1 from interviews where application_id=$1 and org_id=$2 and interviewer_id=$3`, [id, ctx.orgId, ctx.actor?.id]);
    if (assigned) return app;
  }
  throw new NotFoundError('Application');
}

export function assertCanDecide(ctx: Ctx, app: { hiring_manager_id: string }) {
  requirePerm(ctx, 'application.decide');
  if (!can(ctx, 'application.read_all') && app.hiring_manager_id !== ctx.actor!.id) throw new AuthzError('application.decide (not your requisition)');
}
