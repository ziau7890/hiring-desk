import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { OutreachDraftOutput } from '../../shared/aiSchemas';
import { normaliseForMatch } from '../ai/sanitize';
import { scan } from '../ai/guardrails';
import { loadRequisition } from '../domain/access';
import { getOrgSettings, getPolicy } from '../domain/policy';
import { ConflictError, NotFoundError, ValidationError } from '../security/rbac';
import { audit } from '../audit/audit';
import { sendEmail } from '../integrations/email';

/**
 * E. Sourcing Assistant. Searches ONLY approved sources, excludes opt-outs and anyone at the contact
 * limit, and never contacts anyone without a human approval. Matching is keyword-based on the
 * prospect's professional headline and skills; it produces a list, not a ranking of people's worth.
 */
async function eligibility(s: Services, ctx: Ctx) {
  const settings = await getOrgSettings(s.db, ctx.orgId);
  const since = new Date(s.now().getTime() - 90 * 86400000);
  return { max: settings.outreach_max_per_90_days, since };
}

export async function searchTalentPool(s: Services, ctx: Ctx, requisitionId: string) {
  requirePerm(ctx, 'sourcing.search');
  const req = await loadRequisition(s.db, ctx, requisitionId);
  const sc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and status='approved' order by version desc limit 1`, [requisitionId]);
  const keywords: string[] = sc ? (await s.db.query(`select unnest(keywords) k from competencies where scorecard_id=$1`, [sc.id])).map((r: any) => r.k.toLowerCase()) : [];
  const { max, since } = await eligibility(s, ctx);
  const rows = await s.db.query(
    `select p.id, p.headline, p.skills, p.location, p.source_key, p.contact_count, p.last_contacted_at, p.is_demo
     from talent_pool_prospects p join approved_sources src on src.org_id=p.org_id and src.key=p.source_key and src.approved
     where p.org_id=$1 and not p.opted_out
       and not (p.contact_count >= $2 and p.last_contacted_at is not null and p.last_contacted_at > $3)`,
    [ctx.orgId, max, since],
  );
  const excluded = await s.db.one(
    `select count(*) filter (where opted_out)::int as opted_out,
            count(*) filter (where source_key not in (select key from approved_sources where org_id=$1 and approved))::int as unapproved_source,
            count(*) filter (where not opted_out and contact_count >= $2 and last_contacted_at > $3)::int as contact_limit
     from talent_pool_prospects where org_id=$1`,
    [ctx.orgId, max, since],
  );
  const results = rows
    .map((r: any) => {
      const hay = `${r.headline} ${(r.skills ?? []).join(' ')}`.toLowerCase();
      const matched = keywords.filter((k) => hay.includes(k));
      return { ...r, matched_keywords: [...new Set(matched)] };
    })
    .filter((r: any) => r.matched_keywords.length > 0 || keywords.length === 0)
    .sort((a: any, b: any) => b.matched_keywords.length - a.matched_keywords.length);
  await audit(s.db, ctx, { action: 'sourcing.search', entityType: 'requisition', entityId: req.id, data: { results: results.length, excluded } });
  return { results, excluded, keywords };
}

export async function draftOutreach(s: Services, ctx: Ctx, requisitionId: string, prospectId: string) {
  requirePerm(ctx, 'sourcing.search');
  const req = await loadRequisition(s.db, ctx, requisitionId);
  const p = await s.db.maybeOne(
    `select p.* from talent_pool_prospects p join approved_sources src on src.org_id=p.org_id and src.key=p.source_key and src.approved where p.id=$1 and p.org_id=$2`,
    [prospectId, ctx.orgId],
  );
  if (!p) throw new NotFoundError('Prospect');
  if (p.opted_out) throw new ValidationError('This person has opted out of contact.');
  const org = await s.db.one(`select name from organizations where id=$1`, [ctx.orgId]);
  const policy = await getPolicy(s.db, ctx.orgId, req.jurisdiction_code);
  const firstName = (s.crypto.decrypt(p.name_enc) ?? '').split(/\s+/)[0] || 'there';
  const result = await s.ai.run(ctx, {
    useCaseKey: 'sourcing', feature: 'Outreach draft', agent: 'sourcing', purpose: 'Draft honest outreach to approved-source prospects for human approval',
    promptKey: 'outreach_draft', schema: OutreachDraftOutput, policy: { code: policy.code, version: policy.version },
    subject: { type: 'prospect', id: prospectId },
    inputRefs: [{ type: 'prospect', id: prospectId, field: 'headline' }, { type: 'requisition', id: requisitionId }],
    userPrompt: JSON.stringify({ job_title: req.title, location: req.location, prospect_headline: p.headline }),
    payload: { job_title: req.title, location: req.location, org_name: org.name, headline: p.headline, first_name: firstName },
    postCheck: (out) => {
      const errors: string[] = [];
      const hits = scan(`${out.subject} ${out.body}`, 'outreach', ['protected_trait', 'prohibited_inference', 'final_decision']);
      if (hits.length) errors.push('Outreach contains prohibited content');
      if (/\b(act now|last chance|only \d+ spots|urgent|limited time|expires today)\b/i.test(out.body)) errors.push('Outreach uses manipulative urgency');
      const basisOk = out.personalization_basis.every((b) => normaliseForMatch(p.headline).includes(normaliseForMatch(b.quote)));
      if (!basisOk) errors.push('Personalisation cites information not in the prospect headline');
      return { output: out, errors, dropped: [], guardrailHits: hits };
    },
  });
  if (result.status !== 'valid' || !result.output) return { result, draftId: null };
  const optOut = `\n\nTo stop hearing from us, reply "unsubscribe" and we will not contact you again.`;
  const row = await s.db.one(
    `insert into outreach_drafts(org_id, prospect_id, requisition_id, subject, body, ai_output_id, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [ctx.orgId, prospectId, requisitionId, result.output.subject, result.output.body + optOut, result.id, ctx.actor!.id],
  );
  return { result, draftId: row.id as string };
}

export async function approveOutreach(s: Services, ctx: Ctx, draftId: string, reason: string) {
  const actor = requirePerm(ctx, 'outreach.approve');
  const d = await s.db.maybeOne(`select * from outreach_drafts where id=$1 and org_id=$2`, [draftId, ctx.orgId]);
  if (!d) throw new NotFoundError('Outreach draft');
  if (d.status !== 'pending_approval') throw new ConflictError(`Draft is ${d.status}`);
  const p = await s.db.one(`select * from talent_pool_prospects where id=$1`, [d.prospect_id]);
  const { max, since } = await eligibility(s, ctx);
  // Re-check at send time: opt-outs and limits may have changed since the draft.
  if (p.opted_out) throw new ValidationError('Prospect has opted out.');
  if (p.contact_count >= max && p.last_contacted_at && new Date(p.last_contacted_at) > since) throw new ValidationError('Contact limit reached for this prospect.');
  const email = s.crypto.decrypt(p.email_enc);
  if (!email) throw new ValidationError('No contact address on file.');
  await s.db.query(
    `insert into approvals(org_id, subject_type, subject_id, action, actor_id, actor_roles, reason, evidence, ai_output_ids) values ($1,'prospect',$2,'outreach',$3,$4,$5,$6::jsonb,$7)`,
    [ctx.orgId, p.id, actor.id, actor.roles, reason, JSON.stringify([{ type: 'outreach_draft', id: draftId }]), d.ai_output_id ? [d.ai_output_id] : []],
  );
  const res = await sendEmail(s.db, s.crypto, s.email, { orgId: ctx.orgId, to: email, subject: d.subject, body: d.body, idempotencyKey: `outreach:${draftId}` });
  await s.db.query(`update outreach_drafts set status='sent', approved_by=$2, approved_at=now() where id=$1`, [draftId, actor.id]);
  await s.db.query(`update talent_pool_prospects set contact_count=contact_count+1, last_contacted_at=now() where id=$1`, [p.id]);
  if (d.ai_output_id) await s.db.query(`update ai_outputs set disposition='accepted', disposition_by=$2, disposition_at=now() where id=$1 and disposition='pending'`, [d.ai_output_id, actor.id]);
  await audit(s.db, ctx, { action: 'outreach.sent', entityType: 'prospect', entityId: p.id, data: { draft_id: draftId, outbox_status: res.status } });
  return res.status;
}
