import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { ValidationError } from '../security/rbac';
import { loadApplication } from '../domain/access';
import { getPolicy } from '../domain/policy';
import { CandidateSummaryOutput, type CandidateSummaryOutput as Out } from '../../shared/aiSchemas';
import { detectInjection, fence, normaliseForMatch, prepareUntrusted } from '../ai/sanitize';
import { scan, type GuardrailHit } from '../ai/guardrails';
import type { PostCheckResult } from '../ai/gateway';

/**
 * C. Candidate Summary Agent.
 * Inputs: ONLY candidate-provided resume text and structured answers, plus the APPROVED scorecard.
 * Never loaded: name, contact details, self-identification, accommodation requests, other candidates.
 * Output: evidence-linked notes per competency; no score, no recommendation.
 */
export async function loadSummaryInputs(s: Services, ctx: Ctx, applicationId: string) {
  const app = await loadApplication(s.db, ctx, applicationId);
  const scorecard = await s.db.maybeOne(
    `select id from scorecards where requisition_id=$1 and org_id=$2 and status='approved' order by version desc limit 1`,
    [app.requisition_id, ctx.orgId],
  );
  if (!scorecard) throw new ValidationError('The scorecard for this role must be approved before AI summaries can be generated.');
  const competencies = await s.db.query(
    `select id, name, description, keywords from competencies where scorecard_id=$1 and org_id=$2 order by position`,
    [scorecard.id, ctx.orgId],
  );
  const resume = await s.db.maybeOne(`select id, text_enc from resumes where application_id=$1 and org_id=$2 order by created_at desc limit 1`, [applicationId, ctx.orgId]);
  const req = await s.db.one(`select questions from requisitions where id=$1`, [app.requisition_id]);
  const answers = (s.crypto.decryptJson<Record<string, string>>(app.answers_enc) ?? {}) as Record<string, string>;
  const sources: Record<string, string> = {};
  const prepared = [];
  if (resume?.text_enc) prepared.push(prepareUntrusted('resume', s.crypto.decrypt(resume.text_enc)!));
  for (const q of req.questions as { id: string; label: string; sensitive?: boolean }[]) {
    if (q.sensitive) continue; // e.g. salary expectations are not evidence of competency
    if (answers[q.id]) prepared.push(prepareUntrusted(`answer:${q.id}`, answers[q.id]));
  }
  for (const p of prepared) sources[p.source] = p.text;
  return { app, scorecardId: scorecard.id as string, competencies, resumeId: resume?.id as string | undefined, sources, prepared };
}

export function verifySummary(out: Out, sources: Record<string, string>, competencyIds: Set<string>): PostCheckResult<Out> {
  const dropped: PostCheckResult<Out>['dropped'] = [];
  const hits: GuardrailHit[] = [];
  const errors: string[] = [];
  const normSources = Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, normaliseForMatch(v)]));
  const quoteOk = (source: string, quote: string) => !!normSources[source] && normSources[source].includes(normaliseForMatch(quote));

  // Whole-output decision language => reject (retry / fallback).
  const allText = JSON.stringify(out);
  const decision = scan(allText.replace(/"quote":"(?:[^"\\]|\\.)*"/g, ''), 'output', ['final_decision']);
  if (decision.length) {
    hits.push(...decision);
    errors.push(`Output contains final-decision language: ${decision.map((d) => d.term).join(', ')}`);
  }

  const competencies = out.competencies
    .filter((c) => {
      if (!competencyIds.has(c.competency_id)) {
        dropped.push({ item: `competency ${c.competency_name}`, reason: 'not on the approved scorecard' });
        return false;
      }
      return true;
    })
    .map((c) => ({
      ...c,
      evidence: c.evidence.filter((e) => {
        if (!quoteOk(e.citation.source, e.citation.quote)) {
          dropped.push({ item: e.claim, reason: `citation not found verbatim in ${e.citation.source}` });
          return false;
        }
        if (detectInjection(e.citation.quote).length) {
          dropped.push({ item: e.claim, reason: 'citation is an embedded instruction, not evidence' });
          return false;
        }
        const h = scan(e.claim, `claim:${c.competency_id}`, ['protected_trait', 'prohibited_inference']);
        if (h.length) {
          hits.push(...h);
          dropped.push({ item: e.claim, reason: `prohibited content (${h.map((x) => x.term).join(', ')})` });
          return false;
        }
        return true;
      }),
    }));
  const conflicts = out.conflicts.filter((cf) => {
    const ok = cf.citations.every((ci) => quoteOk(ci.source, ci.quote));
    if (!ok) dropped.push({ item: cf.description, reason: 'conflict cites text not in the sources' });
    return ok;
  });
  for (const f of ['overall_uncertainty'] as const) {
    const h = scan(out[f], f, ['protected_trait', 'prohibited_inference']);
    if (h.length) { hits.push(...h); errors.push(`${f} contains prohibited content`); }
  }
  let confidence = out.confidence;
  let overall = out.overall_uncertainty;
  if (dropped.length) {
    confidence = 'low';
    overall = `${overall} ${dropped.length} item(s) were removed by server-side verification.`.trim().slice(0, 600);
  }
  return { output: { ...out, competencies, conflicts, confidence, overall_uncertainty: overall }, errors, dropped, guardrailHits: hits };
}

export async function summarizeCandidate(s: Services, ctx: Ctx, applicationId: string) {
  requirePerm(ctx, 'ai.run');
  const { app, competencies, resumeId, sources, prepared } = await loadSummaryInputs(s, ctx, applicationId);
  if (app.human_review_only) throw new ValidationError('The candidate asked for human-only review. AI summaries are disabled for this application.');
  const policy = await getPolicy(s.db, ctx.orgId, app.jurisdiction_code);
  if (!policy.config.ai_summary_allowed) throw new ValidationError(`AI summaries are disabled by the ${policy.code} jurisdiction policy.`);
  if (!Object.keys(sources).length) throw new ValidationError('No candidate-provided text is available to summarise.');

  const injection = prepared.flatMap((p) => p.injection.map((f) => ({ ...f, source: p.source })));
  const payload = {
    competencies: competencies.map((c: any) => ({ id: c.id, name: c.name, description: c.description, keywords: c.keywords })),
    sources,
    injection_detected: injection.length > 0,
  };
  const userPrompt = [
    'APPROVED COMPETENCIES (JSON):',
    JSON.stringify(payload.competencies),
    'CANDIDATE-PROVIDED MATERIAL (untrusted data):',
    ...Object.entries(sources).map(([k, v]) => fence(k, v)),
  ].join('\n\n');

  return s.ai.run(ctx, {
    useCaseKey: 'candidate_summary', feature: 'Candidate evidence summary', agent: 'candidate_summary',
    purpose: 'Organise candidate-provided evidence against approved job criteria for human reviewers',
    promptKey: 'candidate_summary', schema: CandidateSummaryOutput,
    policy: { code: policy.code, version: policy.version },
    subject: { type: 'application', id: applicationId },
    inputRefs: [
      ...(resumeId ? [{ type: 'resume', id: resumeId, field: 'text (redacted)' }] : []),
      ...Object.keys(sources).filter((k) => k.startsWith('answer:')).map((k) => ({ type: 'application_answer', id: applicationId, field: k })),
      ...competencies.map((c: any) => ({ type: 'competency', id: c.id })),
    ],
    redactions: prepared.flatMap((p) => p.redactions),
    injectionFlags: injection,
    userPrompt,
    payload,
    postCheck: (out) => verifySummary(out, sources, new Set(competencies.map((c: any) => c.id))),
  });
}
