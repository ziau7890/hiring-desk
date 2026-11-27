import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { CoordinatorReplyOutput } from '../../shared/aiSchemas';
import { CANDIDATE_STATUS, type Stage } from '../../shared/domain';
import { fence, prepareUntrusted } from '../ai/sanitize';
import { scan } from '../ai/guardrails';
import { getOrgSettings, getPolicy } from '../domain/policy';
import { audit } from '../audit/audit';
import { j } from '../db/client';
import { candidateContact, createMessage } from '../domain/messages';
import { templates, type TemplateVars } from './templates';
import { ACCOMMODATION_RE, REVIEW_RE } from './mockHandlers';

/**
 * A. Recruiting Coordinator Agent — bounded to: acknowledgements, approved status updates, FAQ
 * answers, scheduling messages, reminders, and escalation. It cannot change application state.
 */
export async function templateVars(s: Services, orgId: string, applicationId: string, statusToken?: string): Promise<TemplateVars> {
  const row = await s.db.one(
    `select r.title, o.name as org_name from applications a join requisitions r on r.id=a.requisition_id join organizations o on o.id=a.org_id where a.id=$1 and a.org_id=$2`,
    [applicationId, orgId],
  );
  const contact = await candidateContact(s, orgId, applicationId);
  return {
    firstName: contact.firstName, jobTitle: row.title, orgName: row.org_name,
    statusUrl: statusToken ? `${s.config.PUBLIC_BASE_URL}/status/${statusToken}` : `${s.config.PUBLIC_BASE_URL}/status (use the link from your first email)`,
  };
}

export async function sendAcknowledgement(s: Services, ctx: Ctx, applicationId: string, statusToken: string) {
  const t = templates.acknowledgement(await templateVars(s, ctx.orgId, applicationId, statusToken));
  return createMessage(s, ctx, { applicationId, kind: 'acknowledgement', subject: t.subject, body: t.body, requiresApproval: false });
}

/** Status-update drafts after a human decision. Always queued for human approval before sending. */
export async function draftStatusUpdate(s: Services, ctx: Ctx, applicationId: string, stage: Stage) {
  const t = templates.status_update(await templateVars(s, ctx.orgId, applicationId), stage);
  return createMessage(s, ctx, { applicationId, kind: 'status_update', subject: t.subject, body: t.body, requiresApproval: true });
}

export async function escalate(s: Services, ctx: Ctx, applicationId: string, type: string, title: string, data: Record<string, unknown>, priority: 'normal' | 'high' = 'high') {
  const app = await s.db.one(`select a.requisition_id, r.recruiter_id from applications a join requisitions r on r.id=a.requisition_id where a.id=$1 and a.org_id=$2`, [applicationId, ctx.orgId]);
  await s.db.query(
    `insert into tasks(org_id, application_id, requisition_id, assignee_id, type, title, priority, due_at, data) values ($1,$2,$3,$4,$5,$6,$7, now() + interval '2 days', $8::jsonb)`,
    [ctx.orgId, applicationId, app.requisition_id, app.recruiter_id, type, title, priority, j(data)],
  );
  await audit(s.db, ctx, { action: 'coordinator.escalated', entityType: 'application', entityId: applicationId, data: { type } });
}

/** Handle an inbound candidate question from the status page. */
export async function handleInboundMessage(s: Services, ctx: Ctx, applicationId: string, text: string) {
  const inbound = await createMessage(s, ctx, { applicationId, direction: 'inbound', kind: 'general', subject: 'Message from candidate', body: text.slice(0, 4000), requiresApproval: false, status: 'received' });
  const app = await s.db.one(`select a.stage, r.jurisdiction_code from applications a join requisitions r on r.id=a.requisition_id where a.id=$1`, [applicationId]);
  const settings = await getOrgSettings(s.db, ctx.orgId);
  const policy = await getPolicy(s.db, ctx.orgId, app.jurisdiction_code);
  const vars = await templateVars(s, ctx.orgId, applicationId);
  const prepared = prepareUntrusted('candidate_message', text);
  const st = CANDIDATE_STATUS[app.stage as Stage];

  // Deterministic safety net: these always go to a person, whatever the model says.
  const mustEscalate = ACCOMMODATION_RE.test(text) ? 'accommodation' : REVIEW_RE.test(text) ? 'complaint_or_review' : null;

  const result = await s.ai.run(ctx, {
    useCaseKey: 'coordinator', feature: 'Candidate question triage', agent: 'coordinator',
    purpose: 'Classify candidate questions and draft replies from approved FAQ; escalate everything else',
    promptKey: 'coordinator_reply', schema: CoordinatorReplyOutput, policy: { code: policy.code, version: policy.version },
    subject: { type: 'application', id: applicationId },
    inputRefs: [{ type: 'message', id: inbound }],
    redactions: prepared.redactions, injectionFlags: prepared.injection.map((f) => ({ ...f, source: 'candidate_message' })),
    userPrompt: [`APPROVED FAQ: ${JSON.stringify(settings.faq)}`, `STATUS FACTS: ${JSON.stringify({ status: st.label, detail: st.detail, job: vars.jobTitle })}`, fence('candidate_message', prepared.text)].join('\n\n'),
    payload: { message: prepared.text, faq: settings.faq, first_name: vars.firstName, job_title: vars.jobTitle, status_label: st.label, status_detail: st.detail },
    postCheck: (out) => {
      const hits = scan(out.draft_reply, 'draft_reply', ['final_decision', 'protected_trait', 'prohibited_inference']);
      return { output: out, errors: hits.length ? ['Draft reply contains prohibited content'] : [], dropped: [], guardrailHits: hits };
    },
  });

  const out = result.output;
  const intent = mustEscalate ?? out?.intent ?? 'other';
  const shouldEscalate = !out || out.escalate || !!mustEscalate || out.confidence === 'low';
  if (intent === 'accommodation') {
    await s.db.query(`insert into accommodation_requests(org_id, application_id, candidate_id, details_enc) select $1, a.id, a.candidate_id, $3 from applications a where a.id=$2`,
      [ctx.orgId, applicationId, s.crypto.encrypt(text)]);
    await escalate(s, ctx, applicationId, 'accommodation', 'Adjustment request from candidate (restricted)', { message_id: inbound });
    const t = templates.accommodation_ack(vars);
    await createMessage(s, ctx, { applicationId, kind: 'general', subject: t.subject, body: t.body, requiresApproval: false });
    return { intent, escalated: true, aiOutputId: result.id };
  }
  if (shouldEscalate) {
    await escalate(s, ctx, applicationId, intent === 'complaint_or_review' ? 'reconsideration' : 'escalation', `Candidate message needs a person (${intent})`, { message_id: inbound, ai_output_id: result.id });
    const body = out?.draft_reply ?? `Hi ${vars.firstName},\n\nThank you for your message. A member of the recruiting team will reply to you personally.\n\nBest regards,\nRecruiting team`;
    await createMessage(s, ctx, { applicationId, kind: 'general', subject: 'Re: your message', body, requiresApproval: true, aiOutputId: result.status === 'valid' ? result.id : null });
    return { intent, escalated: true, aiOutputId: result.id };
  }
  const autoSend = settings.auto_send_faq && intent === 'faq' && out!.confidence === 'high';
  await createMessage(s, ctx, { applicationId, kind: 'faq', subject: 'Re: your question', body: out!.draft_reply, requiresApproval: !autoSend, aiOutputId: result.id });
  return { intent, escalated: false, aiOutputId: result.id, autoSent: autoSend };
}
