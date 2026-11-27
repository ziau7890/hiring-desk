import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { requirePerm } from '../security/context';
import { AnalyticsExplanationOutput } from '../../shared/aiSchemas';
import { computeMetrics } from '../domain/analytics';
import { scan } from '../ai/guardrails';

/** F. Hiring Analytics Agent: explains aggregate, already-suppressed metrics. Never sees individuals. */
export async function explainMetrics(s: Services, ctx: Ctx, requisitionId?: string) {
  requirePerm(ctx, 'analytics.read');
  const m = await computeMetrics(s, ctx, { requisitionId });
  const flat = {
    time_in_stage_days: Object.fromEntries(Object.entries(m.time_in_stage_days).map(([k, c]) => [k, c.value])),
    feedback_completion_rate: m.feedback_completion.value,
    sla_breaches: m.sla.first_response_breaches,
    median_time_to_schedule_days: m.time_to_schedule_days.value,
  };
  const result = await s.ai.run(ctx, {
    useCaseKey: 'hiring_analytics', feature: 'Bottleneck explanation', agent: 'hiring_analytics',
    purpose: 'Explain aggregate funnel bottlenecks', promptKey: 'analytics_explanation', schema: AnalyticsExplanationOutput,
    policy: { code: 'DEFAULT', version: 1 }, subject: requisitionId ? { type: 'requisition', id: requisitionId } : undefined,
    inputRefs: [{ type: 'aggregate_metrics', id: requisitionId ?? ctx.orgId }],
    userPrompt: `AGGREGATE METRICS (suppressed cells are null): ${JSON.stringify(flat)}`,
    payload: { metrics: flat, suppressed_count: m.suppressed_count, min_cell: m.min_cell },
    postCheck: (out) => {
      const hits = scan(JSON.stringify(out), 'explanation', ['protected_trait', 'prohibited_inference', 'final_decision']);
      return { output: out, errors: hits.length ? ['Explanation references people or protected traits'] : [], dropped: [], guardrailHits: hits };
    },
  });
  return { metrics: m, explanation: result };
}
