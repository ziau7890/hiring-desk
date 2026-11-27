import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { InterviewKitOutput, type InterviewKitOutput as Out } from '../../shared/aiSchemas';
import { scan, type GuardrailHit } from '../ai/guardrails';
import { loadRequisition } from '../domain/access';
import { getPolicy } from '../domain/policy';
import { ValidationError } from '../security/rbac';
import type { PostCheckResult } from '../ai/gateway';

/** D. Interview Kit Agent. Builds questions only from the APPROVED scorecard. */
export function checkKit(out: Out, competencyIds: Set<string>, stageKeys: Set<string>): PostCheckResult<Out> {
  const hits: GuardrailHit[] = [];
  const dropped: PostCheckResult<Out>['dropped'] = [];
  const errors: string[] = [];
  const stages = out.stages
    .filter((st) => stageKeys.has(st.stage_key) || (dropped.push({ item: st.stage_key, reason: 'unknown stage' }), false))
    .map((st) => ({
      ...st,
      questions: st.questions.filter((q) => {
        if (!competencyIds.has(q.competency_id)) { dropped.push({ item: q.question, reason: 'not linked to an approved competency' }); return false; }
        const h = scan(`${q.question} ${q.follow_ups.join(' ')}`, 'question', ['protected_trait', 'prohibited_inference', 'final_decision']);
        if (h.length) { hits.push(...h); dropped.push({ item: q.question, reason: `prohibited topic (${h.map((x) => x.term).join(', ')})` }); return false; }
        return true;
      }),
    }));
  if (!stages.some((s) => s.questions.length)) errors.push('No valid questions remain after checks');
  return { output: { ...out, stages }, errors, dropped, guardrailHits: hits };
}

export async function draftInterviewKit(s: Services, ctx: Ctx, requisitionId: string, stages: { key: string; name: string; competency_ids: string[] }[]) {
  requirePerm(ctx, 'scorecard.write');
  requirePerm(ctx, 'ai.run');
  const req = await loadRequisition(s.db, ctx, requisitionId);
  const sc = await s.db.maybeOne(`select id from scorecards where requisition_id=$1 and org_id=$2 and status='approved' order by version desc limit 1`, [requisitionId, ctx.orgId]);
  if (!sc) throw new ValidationError('Approve the scorecard before generating an interview kit.');
  const competencies = await s.db.query(`select id, name, description, rubric from competencies where scorecard_id=$1 order by position`, [sc.id]);
  const policy = await getPolicy(s.db, ctx.orgId, req.jurisdiction_code);
  const payload = { competencies, stages };
  return s.ai.run(ctx, {
    useCaseKey: 'interview_kit', feature: 'Structured interview kit', agent: 'interview_kit',
    purpose: 'Generate structured questions, follow-ups and anchored rubrics from the approved scorecard',
    promptKey: 'interview_kit', schema: InterviewKitOutput, policy: { code: policy.code, version: policy.version },
    subject: { type: 'requisition', id: requisitionId },
    inputRefs: [{ type: 'scorecard', id: sc.id }, ...competencies.map((c: any) => ({ type: 'competency', id: c.id }))],
    userPrompt: `APPROVED SCORECARD: ${JSON.stringify(competencies)}\n\nINTERVIEW STAGES: ${JSON.stringify(stages)}`,
    payload,
    postCheck: (out) => checkKit(out, new Set(competencies.map((c: any) => c.id)), new Set(stages.map((x) => x.key))),
  });
}
