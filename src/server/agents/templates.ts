import type { Stage } from '../../shared/domain';
import { CANDIDATE_STATUS } from '../../shared/domain';

/** Pre-approved message templates used by the Recruiting Coordinator Agent. Plain, calm, no urgency. */
export interface TemplateVars { firstName: string; jobTitle: string; orgName: string; statusUrl: string }

const sign = (v: TemplateVars) => `\n\nBest regards,\nRecruiting team, ${v.orgName}\n\nYour status page: ${v.statusUrl}`;

export const templates = {
  acknowledgement: (v: TemplateVars) => ({
    subject: `We received your application for ${v.jobTitle}`,
    body: `Hi ${v.firstName},\n\nThank you for applying for the ${v.jobTitle} role. A person on our recruiting team will review your application against the published requirements. We aim to update you within 2 business days.\n\nYou can check your status, ask a question, request an adjustment, or manage your data at any time from your status page.${sign(v)}`,
  }),
  status_update: (v: TemplateVars, stage: Stage) => {
    const s = CANDIDATE_STATUS[stage];
    const extra =
      stage === 'rejected'
        ? `\n\nWe know this is disappointing, and we appreciate the time you spent. This decision was made by people on the hiring team. If you believe something was missed, you can request a human review from your status page.`
        : stage === 'interviewing'
          ? `\n\nWe'll send interview time options shortly. If you need any adjustment for the interview, you can request it from your status page.`
          : '';
    return { subject: `Update on your ${v.jobTitle} application`, body: `Hi ${v.firstName},\n\nYour application status is now: ${s.label}. ${s.detail}${extra}${sign(v)}` };
  },
  scheduling_invite: (v: TemplateVars, options: string[]) => ({
    subject: `Choose an interview time for ${v.jobTitle}`,
    body: `Hi ${v.firstName},\n\nPlease choose a time that suits you from your status page. Times shown in your time zone:\n\n${options.map((o) => `- ${o}`).join('\n')}\n\nIf none work, use "Request a different time".${sign(v)}`,
  }),
  interview_confirmation: (v: TemplateVars, when: string) => ({
    subject: `Interview confirmed: ${v.jobTitle}`,
    body: `Hi ${v.firstName},\n\nYour interview is confirmed for ${when}. The interview uses structured questions about the skills listed in the job description.${sign(v)}`,
  }),
  reminder: (v: TemplateVars, when: string) => ({
    subject: `Reminder: interview for ${v.jobTitle}`,
    body: `Hi ${v.firstName},\n\nA reminder that your interview is scheduled for ${when}.${sign(v)}`,
  }),
  reconsideration_ack: (v: TemplateVars) => ({
    subject: `We received your request for a human review`,
    body: `Hi ${v.firstName},\n\nWe received your request for a human review of the decision on your ${v.jobTitle} application. Someone who was not the original decision-maker where possible will look at it and reply to you.${sign(v)}`,
  }),
  accommodation_ack: (v: TemplateVars) => ({
    subject: `We received your adjustment request`,
    body: `Hi ${v.firstName},\n\nThank you for letting us know. Your request has gone only to the recruiting coordinator, who will contact you to arrange it. It will not be shared with interviewers or used in any assessment.${sign(v)}`,
  }),
};
