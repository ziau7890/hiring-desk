import type { ZodType } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { Db } from '../db/client';
import { j } from '../db/client';
import type { Ctx } from '../security/context';
import { audit } from '../audit/audit';
import { getPrompt } from './prompts';
import type { AiProvider } from './providers/types';
import type { InjectionFlag, Redaction } from './sanitize';
import type { GuardrailHit } from './guardrails';

export interface PostCheckResult<T> {
  output: T;
  errors: string[];              // fatal: output rejected, will retry then fall back
  dropped: { item: string; reason: string }[];  // non-fatal: items removed from output
  guardrailHits: GuardrailHit[];
}

export interface AiCallSpec<T> {
  useCaseKey: string;
  feature: string;
  agent: string;
  purpose: string;
  promptKey: string;
  schema: ZodType<T>;
  policy: { code: string; version: number };
  subject?: { type: string; id: string };
  inputRefs: { type: string; id: string; field?: string }[];
  redactions?: Redaction[];
  injectionFlags?: InjectionFlag[];
  userPrompt: string;
  payload: unknown;
  /** Deterministic server-side checks: citation verification, guardrails, id cross-checks. */
  postCheck?: (output: T) => PostCheckResult<T>;
}

export interface AiResult<T> {
  id: string;
  status: 'valid' | 'rejected' | 'fallback' | 'error';
  output: T | null;
  validation: { valid: boolean; errors: string[]; dropped: { item: string; reason: string }[]; guardrailHits: GuardrailHit[] };
}

export interface GatewayOptions { timeoutMs: number; maxRetries: number }

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`AI call timed out after ${ms} ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * The only path to a model. Responsibilities:
 * timeouts, retries with backoff, schema validation, deterministic post-checks, fallback to human
 * review, and a complete ai_outputs record for every call (including failures).
 */
export class AiGateway {
  constructor(private db: Db, private provider: AiProvider, private opts: GatewayOptions) {}

  get providerName() { return this.provider.name; }
  get model() { return this.provider.model; }

  async run<T>(ctx: Ctx, spec: AiCallSpec<T>): Promise<AiResult<T>> {
    const prompt = getPrompt(spec.promptKey);
    const jsonSchema = zodToJsonSchema(spec.schema, { target: 'jsonSchema7', $refStrategy: 'none' }) as Record<string, unknown>;
    const started = Date.now();
    let attempts = 0;
    let lastErrors: string[] = [];
    let status: AiResult<T>['status'] = 'error';
    let finalOutput: T | null = null;
    let dropped: PostCheckResult<T>['dropped'] = [];
    let hits: GuardrailHit[] = [];
    let tokensIn = 0, tokensOut = 0, cost = 0;
    let model = this.provider.model;

    while (attempts <= this.opts.maxRetries) {
      attempts++;
      try {
        const res = await withTimeout(
          this.provider.generate({ agent: spec.agent, system: prompt.system, user: spec.userPrompt, jsonSchema, payload: spec.payload, timeoutMs: this.opts.timeoutMs }),
          this.opts.timeoutMs,
        );
        model = res.model;
        tokensIn += res.tokensIn ?? 0; tokensOut += res.tokensOut ?? 0; cost += res.costUsd ?? 0;
        if (res.refusal) { lastErrors = ['model declined the request']; status = 'rejected'; break; }
        const parsed = spec.schema.safeParse(res.output);
        if (!parsed.success) {
          lastErrors = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`);
          status = 'rejected';
          continue; // retry
        }
        const check = spec.postCheck ? spec.postCheck(parsed.data) : { output: parsed.data, errors: [], dropped: [], guardrailHits: [] };
        hits = check.guardrailHits; dropped = check.dropped;
        if (check.errors.length) { lastErrors = check.errors; status = 'rejected'; continue; }
        finalOutput = check.output; status = 'valid'; lastErrors = [];
        break;
      } catch (e: any) {
        lastErrors = [String(e?.message ?? e)];
        status = 'error';
        if (attempts <= this.opts.maxRetries) await new Promise((r) => setTimeout(r, Math.min(2000, 100 * 2 ** attempts)));
      }
    }
    if (status !== 'valid') status = 'fallback';

    const confidence = finalOutput && typeof finalOutput === 'object' && 'confidence' in (finalOutput as any) ? (finalOutput as any).confidence : null;
    const validation = { valid: status === 'valid', errors: lastErrors, dropped, guardrailHits: hits };
    const row = await this.db.one(
      `insert into ai_outputs(org_id, use_case_key, feature, agent, purpose, actor_id, actor_type, provider, model, prompt_key, prompt_version,
         policy_code, policy_version, subject_type, subject_id, input_refs, redactions, injection_flags, output, validation, status, confidence,
         attempts, latency_ms, tokens_in, tokens_out, cost_usd, disposition)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21,$22,$23,$24,$25,$26,$27,$28)
       returning id`,
      [ctx.orgId, spec.useCaseKey, spec.feature, spec.agent, spec.purpose, ctx.actor?.id ?? null, ctx.actorType, this.provider.name, model,
        prompt.key, prompt.version, spec.policy.code, spec.policy.version, spec.subject?.type ?? null, spec.subject?.id ?? null,
        j(spec.inputRefs), j(spec.redactions ?? []), j(spec.injectionFlags ?? []), finalOutput === null ? null : j(finalOutput), j(validation),
        status, confidence, attempts, Date.now() - started, tokensIn || null, tokensOut || null, cost || null, status === 'valid' ? 'pending' : 'not_applicable'],
    );
    await audit(this.db, ctx, {
      action: 'ai.call', entityType: 'ai_output', entityId: row.id,
      data: { agent: spec.agent, feature: spec.feature, status, subject_type: spec.subject?.type, subject_id: spec.subject?.id, injection_flags: (spec.injectionFlags ?? []).length, dropped: dropped.length },
    });
    if (status === 'fallback') {
      // Escalate to a human: the work item still gets done, just without AI assistance.
      await this.db.query(
        `insert into tasks(org_id, type, title, priority, data) values ($1,'escalation',$2,'normal',$3::jsonb)`,
        [ctx.orgId, `AI assistance unavailable for ${spec.feature}; complete manually`, j({ ai_output_id: row.id, subject: spec.subject ?? null, errors: lastErrors })],
      );
    }
    return { id: row.id, status, output: finalOutput, validation };
  }
}
