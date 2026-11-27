import { AuthzError, permissionsFor, type Permission } from './rbac';

export interface Actor {
  id: string;
  name: string;
  email: string;
  timezone: string;
  roles: string[];
  permissions: Set<Permission>;
}

export interface Ctx {
  orgId: string;
  actor: Actor | null;          // null = system or anonymous candidate
  actorType: 'user' | 'system' | 'candidate';
  requestId: string;
}

export function systemCtx(orgId: string, requestId = 'system'): Ctx {
  return { orgId, actor: null, actorType: 'system', requestId };
}
export function userCtx(orgId: string, user: Omit<Actor, 'permissions'>, requestId = 'local'): Ctx {
  return { orgId, actor: { ...user, permissions: permissionsFor(user.roles) }, actorType: 'user', requestId };
}

export function can(ctx: Ctx, p: Permission) {
  return !!ctx.actor?.permissions.has(p);
}
export function requirePerm(ctx: Ctx, ...anyOf: Permission[]): Actor {
  if (!ctx.actor) throw new AuthzError(anyOf.join(' | '));
  if (!anyOf.some((p) => ctx.actor!.permissions.has(p))) throw new AuthzError(anyOf.join(' | '));
  return ctx.actor;
}
