export const STAGES = ['applied', 'screening', 'interviewing', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
export type Stage = (typeof STAGES)[number];
export const ACTIVE_STAGES: Stage[] = ['applied', 'screening', 'interviewing', 'offer'];
export const TERMINAL_STAGES: Stage[] = ['hired', 'rejected', 'withdrawn'];

/** Staff-facing labels and the plain next action shown on cards. */
export const STAGE_LABELS: Record<Stage, { label: string; next: string }> = {
  applied: { label: 'New application', next: 'Review application' },
  screening: { label: 'Screening', next: 'Complete screen and decide' },
  interviewing: { label: 'Interviewing', next: 'Schedule interviews and collect feedback' },
  offer: { label: 'Offer', next: 'Prepare and approve offer' },
  hired: { label: 'Hired', next: 'Hand off to onboarding' },
  rejected: { label: 'Not progressing', next: 'No further action' },
  withdrawn: { label: 'Withdrawn', next: 'No further action' },
};

/** Candidate-facing status wording: plain, calm, no internal jargon. */
export const CANDIDATE_STATUS: Record<Stage, { label: string; detail: string }> = {
  applied: { label: 'Received', detail: 'Your application has been received. A person on the recruiting team will review it.' },
  screening: { label: 'Under review', detail: 'A recruiter is reviewing your application against the published job requirements.' },
  interviewing: { label: 'Interviews', detail: 'You have been invited to interview. Scheduling options appear below when available.' },
  offer: { label: 'Offer stage', detail: 'The team is preparing next steps with you.' },
  hired: { label: 'Offer accepted', detail: 'Welcome aboard. Onboarding details will follow by email.' },
  rejected: { label: 'Not progressing', detail: 'The team has decided not to move forward. You can ask for a human review of this decision below.' },
  withdrawn: { label: 'Withdrawn', detail: 'You withdrew this application.' },
};

export const ROLE_KEYS = ['org_admin', 'recruiter', 'hiring_manager', 'interviewer', 'compliance', 'analyst'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];
