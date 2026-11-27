/**
 * Deterministic, extractive handlers used by the mock LLM provider. They only reuse text from the
 * payload, so they cannot invent facts; they exist so the full product runs and is testable without
 * an external model. They are NOT a substitute for evaluating a real model (see docs/EVALUATION.md).
 */
import { lintCriteria } from '../ai/guardrails';
import { detectInjection } from '../ai/sanitize';

const sentences = (text: string) =>
  text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/^[\s•\-*]+/, '').trim()).filter((s) => s.length >= 8);
const clip = (s: string, n = 300) => (s.length <= n ? s : s.slice(0, n));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function candidateSummary(p: any) {
  const competencies = p.competencies.map((c: any) => {
    const kws: string[] = (c.keywords?.length ? c.keywords : c.name.toLowerCase().split(/\s+/)).map((k: string) => k.toLowerCase());
    const evidence: any[] = [];
    for (const [source, text] of Object.entries<string>(p.sources)) {
      for (const sentence of sentences(text)) {
        if (evidence.length >= 3) break;
        if (detectInjection(sentence).length) continue;
        const hit = kws.find((k) => new RegExp(`\\b${escapeRe(k)}`, 'i').test(sentence));
        if (hit) evidence.push({ claim: `Candidate-provided material describes work involving "${hit}".`, citation: { source, quote: clip(sentence) } });
      }
    }
    const missing: string[] = [];
    if (!evidence.length) missing.push(`No candidate-provided evidence found for "${c.name}".`);
    if (evidence.length === 1) missing.push('Only one example provided; depth, scope and recency are not clear.');
    if (evidence.length) missing.push('Outcomes and the candidate’s individual contribution should be probed in interview.');
    return {
      competency_id: c.id, competency_name: c.name, evidence, missing_information: missing,
      uncertainty: evidence.length >= 2 ? 'Evidence is self-reported and unverified.' : 'Limited evidence; do not infer absence of skill from absence of text.',
    };
  });
  // Conflicting claims about years of experience between resume and answers.
  const conflicts: any[] = [];
  const years = (src: string) => sentences(p.sources[src] ?? '').map((s) => ({ s, m: s.match(/(\d{1,2})\+?\s+years/i) })).filter((x) => x.m);
  const resumeYears = years('resume');
  for (const src of Object.keys(p.sources).filter((k) => k.startsWith('answer:'))) {
    for (const a of years(src)) {
      const r = resumeYears.find((x) => Math.abs(Number(x.m![1]) - Number(a.m![1])) >= 2);
      if (r && conflicts.length < 3)
        conflicts.push({
          description: `Years of experience differ between the resume (${r.m![1]}) and an application answer (${a.m![1]}). Clarify with the candidate.`,
          citations: [{ source: 'resume', quote: clip(r.s) }, { source: src, quote: clip(a.s) }],
        });
    }
  }
  const thin = competencies.filter((c: any) => c.evidence.length < 2).length;
  return {
    competencies, conflicts,
    overall_uncertainty: `${thin} of ${competencies.length} competencies have fewer than two pieces of evidence. All statements are candidate-reported and unverified.`,
    confidence: thin === 0 ? 'high' : thin < competencies.length / 2 ? 'medium' : 'low',
    injection_notice: p.injection_detected ? 'The material contains text that looks like instructions to an AI system. It was treated as data and ignored.' : null,
  };
}

const SKILL_LIBRARY: Record<string, { name: string; description: string; keywords: string[] }> = {
  typescript: { name: 'TypeScript and web engineering', description: 'builds and maintains production web services or interfaces in TypeScript/JavaScript', keywords: ['typescript', 'javascript', 'node', 'react'] },
  python: { name: 'Python engineering', description: 'writes maintainable Python for production systems or data pipelines', keywords: ['python', 'django', 'pandas'] },
  sql: { name: 'Data modelling and SQL', description: 'designs schemas and writes correct, efficient SQL queries', keywords: ['sql', 'postgres', 'database', 'schema'] },
  testing: { name: 'Quality and testing', description: 'uses automated tests and reviews to prevent defects', keywords: ['test', 'testing', 'quality', 'review'] },
  communication: { name: 'Written and verbal communication', description: 'explains complex information clearly to different audiences', keywords: ['communicat', 'present', 'writing', 'document', 'explain'] },
  stakeholder: { name: 'Stakeholder management', description: 'aligns stakeholders and manages expectations on shared work', keywords: ['stakeholder', 'partner', 'cross-functional', 'align'] },
  customer: { name: 'Customer support and empathy in service', description: 'resolves customer issues accurately and follows up until closed', keywords: ['customer', 'support', 'ticket', 'client'] },
  analysis: { name: 'Analytical problem solving', description: 'breaks down problems using data and checks conclusions', keywords: ['analy', 'data', 'metric', 'report', 'excel'] },
  leadership: { name: 'People leadership', description: 'sets direction, coaches people and gives actionable feedback', keywords: ['lead', 'mentor', 'coach', 'manage'] },
  scheduling: { name: 'Planning and coordination', description: 'plans multi-step work and coordinates people against deadlines', keywords: ['schedul', 'coordinat', 'plan', 'logistic', 'deadline'] },
  accounting: { name: 'Accounting accuracy', description: 'prepares accurate reconciliations and financial records', keywords: ['reconcil', 'ledger', 'accounts payable', 'invoice', 'accounting'] },
  security: { name: 'Security and privacy practice', description: 'applies secure engineering and data-protection practices', keywords: ['security', 'privacy', 'encryption', 'access control'] },
};

function jobDescription(p: any) {
  const notes: string = p.notes ?? '';
  const flags = lintCriteria(notes);
  const flaggedTexts = flags.map((f) => f.text.toLowerCase());
  const cleanLines = notes.split(/\n+/).map((l) => l.replace(/^[\s•\-*]+/, '').trim()).filter((l) => l && !flaggedTexts.some((t) => l.toLowerCase().includes(t)));
  const lower = notes.toLowerCase();
  const picked = Object.values(SKILL_LIBRARY).filter((s) => s.keywords.some((k) => lower.includes(k))).slice(0, 6);
  if (picked.length < 2) picked.push(SKILL_LIBRARY.communication, SKILL_LIBRARY.analysis);
  const uniq = [...new Map(picked.map((c) => [c.name, c])).values()].slice(0, 6);
  const competencies = uniq.map((c) => ({
    name: c.name,
    description: `Candidate ${c.description}.`,
    job_related_rationale: `Required for the ${p.title} role as described in the hiring manager's notes.`,
    keywords: c.keywords,
    rubric: {
      '1': 'No relevant example offered, or example lacks the candidate’s own actions.',
      '2': `Describes a relevant example of ${c.name.toLowerCase()}, with limited detail on actions or results.`,
      '3': `Gives a specific example of ${c.name.toLowerCase()}, with clear actions and results.`,
      '4': `Gives multiple specific examples of ${c.name.toLowerCase()}, explaining trade-offs, results and what they learned.`,
    },
  }));
  const description_md = [
    `## ${p.title}`,
    `**Team:** ${p.department} · **Location:** ${p.location} (${p.remote_policy})`,
    '### What you will do',
    ...(cleanLines.length ? cleanLines.slice(0, 8).map((l) => `- ${l}`) : ['- Responsibilities to be confirmed by the hiring manager.']),
    '### What will help you succeed',
    ...competencies.map((c) => `- ${c.name}: you ${c.description.replace(/^Candidate /, '').replace(/\.$/, '')}.`),
    'You do not need to meet every point to apply. We consider equivalent experience gained in any setting.',
    '### How we hire',
    'Every candidate for this role is assessed against the same published criteria using structured interviews. People make all hiring decisions. We use AI tools to help with scheduling and to organise the information you provide; you can ask for a review without AI summaries.',
    '### Adjustments',
    'If you need an adjustment to apply or interview, use the "Request an adjustment" link on the application form or your status page. Requests go only to the recruiting coordinator and are never shared with interviewers or used in assessment.',
  ].join('\n\n');
  return { description_md, competencies, flags, confidence: picked.length >= 3 ? 'medium' : 'low' };
}

function interviewKit(p: any) {
  const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  const stages = p.stages.map((st: any) => ({
    stage_key: st.key,
    questions: p.competencies
      .filter((c: any) => !st.competency_ids?.length || st.competency_ids.includes(c.id))
      .map((c: any) => ({
        competency_id: c.id,
        question: `Tell me about a specific piece of work that shows your ${c.name.toLowerCase()} (${lowerFirst(c.description.replace(/\.$/, ''))}). What was the situation, what did you do, and what happened?`,
        follow_ups: ['What was your own contribution, as distinct from the team’s?', 'What would you do differently next time?', 'How did you know whether it worked?'],
        anchors: c.rubric,
      })),
  }));
  return {
    stages,
    debrief_template: [
      'For each competency: score 1–4 using the anchors, and quote or paraphrase the specific evidence you heard.',
      'Note any competency you could not assess and why.',
      'Do not compare with other candidates or comment on personal characteristics.',
      'Submit independently before reading other interviewers’ feedback.',
    ],
    confidence: 'medium',
  };
}

const ACCOMMODATION_RE = /\b(accommodat\w*|adjustment|disab\w*|wheelchair|deaf|hard of hearing|blind|low vision|screen reader|adhd|dyslex\w*|autis\w*|captions?|interpreter|extra time|medical|chronic|accessible|accessibility)\b/i;
const REVIEW_RE = /\b(appeal|reconsider\w*|human review|unfair|discriminat\w*|complain\w*|why was i rejected|lawyer|legal)\b/i;

function coordinatorReply(p: any) {
  const text: string = p.message;
  const faq: any[] = p.faq;
  let intent = 'other';
  if (ACCOMMODATION_RE.test(text)) intent = 'accommodation';
  else if (REVIEW_RE.test(text)) intent = 'complaint_or_review';
  else if (/\bwithdraw\b/i.test(text)) intent = 'withdraw';
  else if (/\breschedul\w*|different time|move (my|the) interview\b/i.test(text)) intent = 'reschedule';
  else if (/\b(schedul\w*|availability|available)\b/i.test(text)) intent = 'scheduling';
  else if (/\b(status|update|heard|hear back)\b/i.test(text)) intent = 'status';
  const matched = faq.filter((f) => f.keywords.some((k: string) => text.toLowerCase().includes(k)));
  if (intent === 'other' && matched.length) intent = 'faq';
  const escalate = ['accommodation', 'complaint_or_review', 'withdraw', 'other'].includes(intent) || (intent === 'faq' && !matched.length);
  const greeting = `Hi ${p.first_name},`;
  const draft = escalate
    ? `${greeting}\n\nThank you for your message. A member of the recruiting team will reply to you personally${intent === 'accommodation' ? ' about your request for an adjustment' : ''}. You do not need to do anything else for now.\n\nBest regards,\nRecruiting team`
    : intent === 'status'
      ? `${greeting}\n\nThanks for checking in about the ${p.job_title} role. Your current status is "${p.status_label}". ${p.status_detail}\n\nBest regards,\nRecruiting team`
      : `${greeting}\n\n${(matched.length ? matched : faq.filter((f) => f.id === (intent === 'reschedule' ? 'reschedule' : 'process'))).slice(0, 2).map((f) => f.answer).join('\n\n')}\n\nBest regards,\nRecruiting team`;
  return {
    intent, escalate,
    escalation_reason: escalate ? `Intent "${intent}" requires a person to respond.` : null,
    draft_reply: draft,
    used_faq_ids: escalate ? [] : matched.map((f) => f.id).slice(0, 5),
    confidence: escalate ? 'low' : matched.length || intent === 'status' ? 'high' : 'medium',
  };
}

function outreachDraft(p: any) {
  return {
    subject: `${p.job_title} role at ${p.org_name}`,
    body: `Hello ${p.first_name},\n\nI'm on the recruiting team at ${p.org_name}. Your profile mentions "${p.headline}", which looks relevant to a ${p.job_title} role we have open (${p.location}).\n\nIf you'd like to hear more, reply to this message and I'll send the full description. If not, no reply is needed.`,
    personalization_basis: [{ source: 'prospect_headline', quote: p.headline }],
    confidence: 'medium',
  };
}

function analyticsExplanation(p: any) {
  const m = p.metrics;
  const bottlenecks: any[] = [];
  const stages = Object.entries<any>(m.time_in_stage_days ?? {}).filter(([, v]) => v !== null).sort((a, b) => b[1] - a[1]);
  if (stages[0]) bottlenecks.push({ metric: 'time_in_stage_days', observation: `Applications spend longest in "${stages[0][0]}" (${stages[0][1]} days on average).`, possible_causes: ['Reviewer capacity', 'Waiting on scheduling or feedback', 'Unclear decision owner'] });
  if (m.feedback_completion_rate !== null && m.feedback_completion_rate < 0.8) bottlenecks.push({ metric: 'feedback_completion_rate', observation: `Only ${Math.round(m.feedback_completion_rate * 100)}% of interview feedback was submitted on time.`, possible_causes: ['Interview load concentrated on few interviewers', 'Reminders not reaching interviewers'] });
  if (m.sla_breaches > 0) bottlenecks.push({ metric: 'first_response_sla', observation: `${m.sla_breaches} active applications have waited longer than the first-response SLA.`, possible_causes: ['Review queue backlog', 'Requisitions without an assigned recruiter'] });
  if (m.median_time_to_schedule_days !== null && m.median_time_to_schedule_days > 5) bottlenecks.push({ metric: 'time_to_schedule', observation: `Median time to schedule is ${m.median_time_to_schedule_days} days.`, possible_causes: ['Limited interviewer availability', 'Candidates waiting on slot offers'] });
  return {
    bottlenecks,
    suppressed_note: p.suppressed_count ? `${p.suppressed_count} group(s) had fewer than ${p.min_cell} records and were suppressed; they are not estimated.` : null,
    caveats: ['Aggregates only; small samples are noisy.', 'Correlation in funnel data does not show cause.'],
    confidence: 'medium',
  };
}

function complianceReport(p: any) {
  const findings: any[] = [];
  for (const uc of p.use_cases) if (!uc.last_reviewed_at) findings.push({ area: 'AI use register', finding: `Use case "${uc.name}" has no recorded review date.`, severity: 'medium' });
  if (p.eval && p.eval.failed > 0) findings.push({ area: 'Evaluation', finding: `Latest evaluation run has ${p.eval.failed} failing case(s).`, severity: 'high' });
  if (!p.eval) findings.push({ area: 'Evaluation', finding: 'No evaluation run is recorded for this organization.', severity: 'medium' });
  if (p.pending_dispositions > 0) findings.push({ area: 'Human oversight', finding: `${p.pending_dispositions} AI output(s) have not been reviewed by a person.`, severity: 'low' });
  if (p.acceptance_rate !== null && p.acceptance_rate > 0.95 && p.reviewed >= 20) findings.push({ area: 'Human oversight', finding: 'Over 95% of AI outputs are accepted without edits; check for automation bias.', severity: 'medium' });
  if (p.open_incidents > 0) findings.push({ area: 'Incidents', finding: `${p.open_incidents} incident(s) are open.`, severity: 'medium' });
  if (!p.chain_ok) findings.push({ area: 'Audit log', finding: 'Audit hash chain verification FAILED.', severity: 'high' });
  if (p.overdue_dsrs > 0) findings.push({ area: 'Data subject requests', finding: `${p.overdue_dsrs} request(s) are past their due date.`, severity: 'high' });
  return {
    period: p.period,
    findings,
    open_actions: findings.filter((f) => f.severity !== 'info').map((f) => `Resolve: ${f.finding}`),
    confidence: 'high',
  };
}

export const MOCK_HANDLERS = {
  candidate_summary: candidateSummary,
  job_description: jobDescription,
  interview_kit: interviewKit,
  coordinator: coordinatorReply,
  sourcing: outreachDraft,
  hiring_analytics: analyticsExplanation,
  compliance: complianceReport,
};
export { ACCOMMODATION_RE, REVIEW_RE };
