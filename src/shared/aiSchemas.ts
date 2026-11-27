import { z } from 'zod';

/** Shared by every AI output: confidence and explicit uncertainty are mandatory. */
const confidence = z.enum(['low', 'medium', 'high']);

/** A citation must quote candidate- or org-provided source text verbatim; verified server-side. */
export const Citation = z.object({
  source: z.string().min(1).max(64),          // e.g. "resume", "answer:q1", "job_description"
  quote: z.string().min(3).max(400),
});
export type Citation = z.infer<typeof Citation>;

// ---- C. Candidate Summary Agent -------------------------------------------------------------
export const CandidateSummaryOutput = z
  .object({
    competencies: z
      .array(
        z.object({
          competency_id: z.string(),
          competency_name: z.string(),
          evidence: z
            .array(z.object({ claim: z.string().min(3).max(300), citation: Citation }))
            .max(6),
          missing_information: z.array(z.string().max(300)).max(6),
          uncertainty: z.string().max(400),
        }),
      )
      .max(12),
    conflicts: z.array(z.object({ description: z.string().max(400), citations: z.array(Citation).max(4) })).max(6),
    overall_uncertainty: z.string().max(600),
    confidence,
    injection_notice: z.string().max(400).nullable(),
  })
  .strict();
export type CandidateSummaryOutput = z.infer<typeof CandidateSummaryOutput>;

// ---- B. Job Description and Scorecard Agent ------------------------------------------------
export const JobDescriptionOutput = z
  .object({
    description_md: z.string().min(50).max(8000),
    competencies: z
      .array(
        z.object({
          name: z.string().min(2).max(80),
          description: z.string().min(5).max(400),
          job_related_rationale: z.string().min(5).max(400),
          keywords: z.array(z.string().max(40)).max(12),
          rubric: z.object({ '1': z.string(), '2': z.string(), '3': z.string(), '4': z.string() }),
        }),
      )
      .min(2)
      .max(10),
    flags: z
      .array(
        z.object({
          text: z.string().max(200),
          category: z.enum(['vague', 'non_job_related', 'exclusionary', 'proxy_for_protected_trait', 'credential_inflation']),
          explanation: z.string().max(400),
          suggestion: z.string().max(300),
        }),
      )
      .max(30),
    confidence,
  })
  .strict();
export type JobDescriptionOutput = z.infer<typeof JobDescriptionOutput>;

// ---- D. Interview Kit Agent --------------------------------------------------------------------
export const InterviewKitOutput = z
  .object({
    stages: z
      .array(
        z.object({
          stage_key: z.string(),
          questions: z
            .array(
              z.object({
                competency_id: z.string(),
                question: z.string().min(10).max(400),
                follow_ups: z.array(z.string().max(300)).max(4),
                anchors: z.object({ '1': z.string(), '2': z.string(), '3': z.string(), '4': z.string() }),
              }),
            )
            .min(1)
            .max(12),
        }),
      )
      .min(1),
    debrief_template: z.array(z.string().max(300)).min(1).max(12),
    confidence,
  })
  .strict();
export type InterviewKitOutput = z.infer<typeof InterviewKitOutput>;

// ---- A. Recruiting Coordinator Agent ------------------------------------------------------------
export const CoordinatorReplyOutput = z
  .object({
    intent: z.enum(['faq', 'scheduling', 'reschedule', 'status', 'accommodation', 'complaint_or_review', 'withdraw', 'other']),
    escalate: z.boolean(),
    escalation_reason: z.string().max(300).nullable(),
    draft_reply: z.string().max(2000),
    used_faq_ids: z.array(z.string()).max(5),
    confidence,
  })
  .strict();
export type CoordinatorReplyOutput = z.infer<typeof CoordinatorReplyOutput>;

// ---- E. Sourcing Assistant -----------------------------------------------------------------------
export const OutreachDraftOutput = z
  .object({
    subject: z.string().min(3).max(120),
    body: z.string().min(20).max(2000),
    personalization_basis: z.array(Citation).max(4),
    confidence,
  })
  .strict();
export type OutreachDraftOutput = z.infer<typeof OutreachDraftOutput>;

// ---- F. Hiring Analytics Agent -------------------------------------------------------------------
export const AnalyticsExplanationOutput = z
  .object({
    bottlenecks: z
      .array(z.object({ metric: z.string(), observation: z.string().max(400), possible_causes: z.array(z.string().max(200)).max(4) }))
      .max(8),
    suppressed_note: z.string().max(300).nullable(),
    caveats: z.array(z.string().max(300)).max(6),
    confidence,
  })
  .strict();
export type AnalyticsExplanationOutput = z.infer<typeof AnalyticsExplanationOutput>;

// ---- G. Compliance and Audit Agent -------------------------------------------------------------
export const ComplianceReportOutput = z
  .object({
    period: z.string(),
    findings: z.array(z.object({ area: z.string(), finding: z.string().max(500), severity: z.enum(['info', 'low', 'medium', 'high']) })).max(20),
    open_actions: z.array(z.string().max(300)).max(20),
    confidence,
  })
  .strict();
export type ComplianceReportOutput = z.infer<typeof ComplianceReportOutput>;
