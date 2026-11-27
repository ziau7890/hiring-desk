import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { JobDescriptionOutput, type JobDescriptionOutput as Out } from '../../shared/aiSchemas';
import { fence, prepareUntrusted } from '../ai/sanitize';
import { lintCriteria, scan, type GuardrailHit } from '../ai/guardrails';
import { loadRequisition } from '../domain/access';
import { getPolicy } from '../domain/policy';
import type { PostCheckResult } from '../ai/gateway';

/** B. Job Description and Scorecard Agent. Produces a DRAFT; a hiring manager must approve it. */
export function checkJobDescription(out: Out, notes: string): PostCheckResult<Out> {
  const hits: GuardrailHit[] = [];
  const dropped: PostCheckResult<Out>['dropped'] = [];
  const errors: string[] = [];
  // 1. The draft itself must not contain criteria the lint flags.
  const draftFlags = lintCriteria(out.description_md);
  if (draftFlags.length) errors.push(`Draft contains flagged criteria: ${draftFlags.map((f) => f.text).join(', ')}`);
  // 2. Competencies must be job-related: no protected traits or prohibited inferences.
  const competencies = out.competencies.filter((c) => {
    const h = scan(`${c.name} ${c.description} ${c.keywords.join(' ')}`, `competency:${c.name}`, ['protected_trait', 'prohibited_inference']);
    if (h.length) { hits.push(...h); dropped.push({ item: c.name, reason: 'competency is not job-related or references a protected trait' }); return false; }
    return true;
  });
  if (competencies.length < 2) errors.push('Fewer than two valid competencies');
  // 3. Merge deterministic flags so flagging never depends on the model.
  const seen = new Set(out.flags.map((f) => f.text.toLowerCase()));
  const flags = [...out.flags, ...lintCriteria(notes).filter((f) => !seen.has(f.text.toLowerCase()))];
  return { output: { ...out, competencies, flags }, errors, dropped, guardrailHits: hits };
}

export async function draftJobDescription(s: Services, ctx: Ctx, requisitionId: string, notes: string) {
  requirePerm(ctx, 'scorecard.write');
  requirePerm(ctx, 'ai.run');
  const req = await loadRequisition(s.db, ctx, requisitionId);
  const policy = await getPolicy(s.db, ctx.orgId, req.jurisdiction_code);
  const prepared = prepareUntrusted('hiring_manager_notes', notes);
  const payload = { title: req.title, department: req.department, location: req.location, remote_policy: req.remote_policy, notes: prepared.text };
  return s.ai.run(ctx, {
    useCaseKey: 'job_description', feature: 'Job description and scorecard draft', agent: 'job_description',
    purpose: 'Draft inclusive job descriptions and competency scorecards; flag non-job-related criteria',
    promptKey: 'job_description', schema: JobDescriptionOutput, policy: { code: policy.code, version: policy.version },
    subject: { type: 'requisition', id: requisitionId },
    inputRefs: [{ type: 'requisition', id: requisitionId, field: 'title, department, location' }, { type: 'notes', id: requisitionId, field: 'hiring manager notes' }],
    redactions: prepared.redactions, injectionFlags: prepared.injection,
    userPrompt: [`ROLE: ${JSON.stringify({ title: req.title, department: req.department, location: req.location, remote_policy: req.remote_policy })}`, fence('hiring_manager_notes', prepared.text)].join('\n\n'),
    payload,
    postCheck: (out) => checkJobDescription(out, notes),
  });
}
