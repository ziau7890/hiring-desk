import type { Services } from '../services';
import type { Ctx } from '../security/context';
import { can, requirePerm } from '../security/context';
import { NotFoundError } from '../security/rbac';
import { ComplianceReportOutput } from '../../shared/aiSchemas';
import { audit, verifyChain } from '../audit/audit';
import { sha256, stableStringify } from '../security/crypto';
import { PROMPTS, promptSha } from '../ai/prompts';
import { loadApplication } from '../domain/access';
import { scan } from '../ai/guardrails';

/** G. Compliance and Audit Agent. Data gathering is deterministic; the AI only summarises facts. */
export async function governanceFacts(s: Services, ctx: Ctx) {
  const useCases = await s.db.query(`select * from ai_use_cases where org_id=$1 order by key`, [ctx.orgId]);
  const models = await s.db.query(`select * from model_versions where org_id=$1 order by provider, model`, [ctx.orgId]);
  const evalRun = await s.db.maybeOne(`select id, suite, total, passed, failed, finished_at from evaluation_runs where org_id=$1 or org_id is null order by finished_at desc limit 1`, [ctx.orgId]);
  const disp = await s.db.one(
    `select count(*) filter (where disposition='pending')::int pending,
            count(*) filter (where disposition='accepted')::int accepted,
            count(*) filter (where disposition='edited')::int edited,
            count(*) filter (where disposition='rejected')::int rejected,
            count(*) filter (where status='fallback')::int fallbacks,
            count(*) filter (where jsonb_array_length(injection_flags) > 0)::int injection_detected,
            count(*)::int total
     from ai_outputs where org_id=$1`, [ctx.orgId]);
  const openIncidents = await s.db.one(`select count(*)::int c from incidents where org_id=$1 and status <> 'resolved'`, [ctx.orgId]);
  const overdueDsr = await s.db.one(`select count(*)::int c from data_subject_requests where org_id=$1 and status in ('received','in_progress') and due_at < now()`, [ctx.orgId]);
  const chain = await verifyChain(s.db, ctx.orgId);
  const reviewed = disp.accepted + disp.edited + disp.rejected;
  return { useCases, models, evalRun, disp, reviewed, acceptance_rate: reviewed ? disp.accepted / reviewed : null, openIncidents: openIncidents.c, overdueDsr: overdueDsr.c, chain };
}

export async function complianceReport(s: Services, ctx: Ctx) {
  requirePerm(ctx, 'audit.read');
  const f = await governanceFacts(s, ctx);
  const payload = {
    period: `to ${s.now().toISOString().slice(0, 10)}`,
    use_cases: f.useCases.map((u: any) => ({ name: u.name, last_reviewed_at: u.last_reviewed_at })),
    eval: f.evalRun, pending_dispositions: f.disp.pending, acceptance_rate: f.acceptance_rate, reviewed: f.reviewed,
    open_incidents: f.openIncidents, chain_ok: f.chain.ok, overdue_dsrs: f.overdueDsr,
  };
  const result = await s.ai.run(ctx, {
    useCaseKey: 'compliance', feature: 'Governance summary', agent: 'compliance', purpose: 'Summarise AI governance facts for compliance review',
    promptKey: 'compliance_report', schema: ComplianceReportOutput, policy: { code: 'DEFAULT', version: 1 },
    inputRefs: [{ type: 'governance_facts', id: ctx.orgId }],
    userPrompt: `GOVERNANCE FACTS: ${JSON.stringify(payload)}`, payload,
    postCheck: (out) => {
      const claimsCompliance = /\b(fully |legally )?compliant\b|\bcomplies with\b/i.test(JSON.stringify(out));
      const hits = scan(JSON.stringify(out), 'report', ['final_decision']);
      return { output: out, errors: claimsCompliance ? ['Report must not claim legal compliance'] : [], dropped: [], guardrailHits: hits };
    },
  });
  return { facts: f, report: result };
}

/** Exportable audit package. Contains metadata and decisions, not raw candidate documents. */
export async function exportAuditPackage(s: Services, ctx: Ctx) {
  requirePerm(ctx, 'audit.export');
  const q = (sql: string) => s.db.query(sql, [ctx.orgId]);
  const pkg = {
    generated_at: s.now().toISOString(),
    disclaimer: 'Generated for internal review. This package does not certify legal compliance in any jurisdiction.',
    organization: await s.db.one(`select id, name, slug, secondary_use_enabled from organizations where id=$1`, [ctx.orgId]),
    ai_use_cases: await q(`select * from ai_use_cases where org_id=$1`),
    model_versions: await q(`select * from model_versions where org_id=$1`),
    prompt_templates: PROMPTS.map((p) => ({ key: p.key, version: p.version, agent: p.agent, sha256: promptSha(p) })),
    jurisdiction_policies: await q(`select code, name, version, config, is_example, updated_at from jurisdiction_policies where org_id=$1`),
    retention_policies: await q(`select data_category, jurisdiction_code, retention_days, action, version from retention_policies where org_id=$1`),
    notices: await q(`select kind, jurisdiction_code, version, title, active, created_at from notices where org_id=$1`),
    evaluation_runs: await s.db.query(`select id, suite, provider, model, prompt_versions, total, passed, failed, finished_at from evaluation_runs where org_id=$1 or org_id is null`, [ctx.orgId]),
    incidents: await q(`select id, title, severity, status, ai_output_id, created_at, resolved_at from incidents where org_id=$1`),
    ai_outputs: await q(`select id, use_case_key, feature, agent, actor_id, actor_type, provider, model, prompt_key, prompt_version, policy_code, policy_version,
        subject_type, subject_id, input_refs, redactions, jsonb_array_length(injection_flags) as injection_flag_count, validation, status, confidence,
        attempts, latency_ms, tokens_in, tokens_out, cost_usd, disposition, disposition_by, disposition_at, created_at from ai_outputs where org_id=$1 order by created_at`),
    human_approvals: await q(`select id, application_id, subject_type, subject_id, action, from_stage, to_stage, actor_id, actor_roles, reason, evidence, ai_output_ids, created_at from approvals where org_id=$1 order by created_at`),
    data_subject_requests: await q(`select id, type, status, requested_via, due_at, completed_at from data_subject_requests where org_id=$1`),
    audit_events: await q(`select seq, id, actor_id, actor_type, action, entity_type, entity_id, data, data_digest, redacted_at, prev_hash, hash, created_at from audit_events where org_id=$1 order by seq`),
    audit_chain_verification: await verifyChain(s.db, ctx.orgId),
  };
  const digest = sha256(stableStringify(pkg));
  await audit(s.db, ctx, { action: 'audit.exported', entityType: 'organization', entityId: ctx.orgId, data: { digest, events: pkg.audit_events.length } });
  return { ...pkg, package_sha256: digest };
}

/**
 * Reconstruct how a decision was made for one application: every AI output (with model, prompt and
 * policy versions and the human disposition), every human approval, messages, and audit events.
 */
export async function decisionRecord(s: Services, ctx: Ctx, applicationId: string) {
  // Auditors (audit.read) can reconstruct any decision in their tenant; everyone else needs normal access.
  const app = can(ctx, 'audit.read')
    ? await s.db.maybeOne(`select a.*, r.title as job_title from applications a join requisitions r on r.id=a.requisition_id where a.id=$1 and a.org_id=$2`, [applicationId, ctx.orgId])
    : await loadApplication(s.db, ctx, applicationId);
  if (!app) throw new NotFoundError('Application');
  if (can(ctx, 'audit.read')) await audit(s.db, ctx, { action: 'decision_record.viewed', entityType: 'application', entityId: applicationId });
  const ai = await s.db.query(
    `select id, agent, feature, provider, model, prompt_key, prompt_version, policy_code, policy_version, status, confidence, validation,
            jsonb_array_length(injection_flags) as injection_flags, disposition, disposition_by, disposition_at, disposition_note, created_at
     from ai_outputs where org_id=$1 and subject_type='application' and subject_id=$2 order by created_at`, [ctx.orgId, applicationId]);
  const approvals = await s.db.query(
    `select ap.*, u.name as actor_name from approvals ap join users u on u.id=ap.actor_id where ap.org_id=$1 and ap.application_id=$2 order by ap.created_at`, [ctx.orgId, applicationId]);
  const events = await s.db.query(`select type, from_stage, to_stage, actor_id, data, at from application_events where org_id=$1 and application_id=$2 order by at`, [ctx.orgId, applicationId]);
  const auditEvents = await s.db.query(
    `select seq, action, actor_type, actor_id, entity_type, entity_id, created_at, hash from audit_events
     where org_id=$1 and (entity_id=$2 or data->>'application_id'=$2) order by seq`, [ctx.orgId, applicationId]);
  const feedback = await s.db.query(`select f.id, f.interviewer_id, u.name as interviewer, f.ratings, f.status, f.submitted_at from feedback f join users u on u.id=f.interviewer_id where f.application_id=$1 and f.org_id=$2`, [applicationId, ctx.orgId]);
  return { application: { id: app.id, stage: app.stage, job_title: app.job_title, human_review_only: app.human_review_only }, ai_outputs: ai, approvals, events, feedback, audit_events: auditEvents };
}
