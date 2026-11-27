import type { RoleKey } from '../../shared/domain';

/**
 * Canonical permission catalog and role mapping. Seeded into roles/permissions tables at boot so the
 * admin UI can display it; authorization decisions always use this deterministic table.
 */
export const PERMISSIONS = {
  'req.read': 'View requisitions (hiring managers: own only)',
  'req.write': 'Create and edit requisitions',
  'req.approve_description': 'Approve a job description for publishing',
  'scorecard.write': 'Draft scorecards and competencies',
  'scorecard.approve': 'Approve a scorecard and interview plan',
  'application.read_all': 'View all applications in the organization',
  'application.read_own_reqs': 'View applications for requisitions you manage',
  'application.decide': 'Advance or reject candidates (human decision, requires reason and evidence)',
  'candidate.contact_read': 'View candidate contact details',
  'message.draft': 'Draft candidate messages',
  'message.approve_send': 'Approve and send candidate messages',
  'interview.schedule': 'Schedule interviews',
  'interview.read_assigned': 'View your assigned interviews',
  'feedback.submit': 'Submit interview feedback',
  'feedback.read_all': 'Read all submitted feedback for permitted applications',
  'offer.create': 'Draft offers',
  'offer.approve': 'Approve offers and move candidates to offer stage',
  'ai.run': 'Run AI-assisted drafting and summaries',
  'ai.disposition': 'Accept, edit or reject AI outputs',
  'sourcing.search': 'Search approved talent pools',
  'outreach.approve': 'Approve sourcing outreach',
  'accommodation.manage': 'View and resolve accommodation requests',
  'diversity.aggregate': 'View aggregate, suppressed self-identification reports',
  'analytics.read': 'View hiring analytics',
  'task.manage': 'Manage tasks',
  'admin.users': 'Manage users and roles',
  'admin.integrations': 'Manage integrations',
  'admin.policies': 'Manage jurisdiction, retention and notice settings',
  'admin.ai_register': 'Manage AI use register, model and prompt versions',
  'audit.read': 'Read audit logs',
  'audit.export': 'Export audit packages',
  'incident.manage': 'Report and manage incidents',
  'dsr.manage': 'Process data export and deletion requests',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export const ROLES: Record<RoleKey, { name: string; description: string; permissions: Permission[] }> = {
  org_admin: {
    name: 'Organization admin',
    description: 'Configures the workspace. Does not make hiring decisions by default.',
    permissions: ['req.read', 'application.read_all', 'task.manage', 'admin.users', 'admin.integrations', 'admin.policies',
      'admin.ai_register', 'audit.read', 'audit.export', 'incident.manage', 'dsr.manage', 'analytics.read'],
  },
  recruiter: {
    name: 'Recruiter',
    description: 'Runs the pipeline, coordinates candidates, makes screening decisions with reasons.',
    permissions: ['req.read', 'req.write', 'scorecard.write', 'application.read_all', 'application.decide', 'candidate.contact_read',
      'message.draft', 'message.approve_send', 'interview.schedule', 'feedback.read_all', 'offer.create', 'ai.run', 'ai.disposition',
      'sourcing.search', 'outreach.approve', 'accommodation.manage', 'analytics.read', 'task.manage', 'incident.manage'],
  },
  hiring_manager: {
    name: 'Hiring manager',
    description: 'Owns requisitions: approves descriptions, scorecards, interview plans, decisions and offers for own roles.',
    permissions: ['req.read', 'req.approve_description', 'scorecard.write', 'scorecard.approve', 'application.read_own_reqs',
      'application.decide', 'feedback.read_all', 'offer.approve', 'ai.run', 'ai.disposition', 'task.manage', 'incident.manage'],
  },
  interviewer: {
    name: 'Interviewer',
    description: 'Sees assigned interviews only and submits structured feedback.',
    permissions: ['interview.read_assigned', 'feedback.submit'],
  },
  compliance: {
    name: 'Compliance / audit',
    description: 'Reviews AI use, audits, incidents and data-subject requests.',
    permissions: ['audit.read', 'audit.export', 'admin.ai_register', 'incident.manage', 'dsr.manage', 'diversity.aggregate', 'analytics.read'],
  },
  analyst: {
    name: 'People analyst',
    description: 'Aggregate analytics only, with small-cell suppression.',
    permissions: ['analytics.read', 'diversity.aggregate'],
  },
};

export function permissionsFor(roles: string[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r as RoleKey]?.permissions ?? []) out.add(p);
  return out;
}

export class AuthzError extends Error {
  status = 403;
  constructor(public permission: string) {
    super(`Missing permission: ${permission}`);
  }
}
export class NotFoundError extends Error {
  status = 404;
  constructor(what = 'Resource') {
    super(`${what} not found`);
  }
}
export class ValidationError extends Error {
  status = 400;
  constructor(message: string, public details?: unknown) {
    super(message);
  }
}
export class ConflictError extends Error {
  status = 409;
}
