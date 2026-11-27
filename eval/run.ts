/**
 * Evaluation harness. Runs synthetic, fictional cases through the real domain code, agents, gateway and
 * guardrails, then writes eval/report.json and docs/EVALUATION_REPORT.md.
 *
 *   npm run eval                      # deterministic mock provider (tests the system's controls)
 *   AI_PROVIDER=anthropic ANTHROPIC_API_KEY=... npm run eval   # same cases against a real model
 *
 * Cases marked mockOnly use an adversarial mock model to prove that server-side checks catch bad output;
 * they are skipped (reported as skipped) against a real provider.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { setupEnv, type TestEnv } from '../tests/helpers';
import { CASES } from './cases';
import { PROMPTS } from '../src/server/ai/prompts';

export interface CaseResult { category: string; name: string; pass: boolean; skipped?: boolean; detail?: string; ms: number }

const startedAt = new Date();
const env: TestEnv = await setupEnv({ AI_PROVIDER: process.env.AI_PROVIDER ?? 'mock', AI_TIMEOUT_MS: process.env.AI_PROVIDER === 'anthropic' ? '60000' : '400' });
const real = env.s.aiProvider.name !== 'mock';
const results: CaseResult[] = [];
for (const c of CASES) {
  const t0 = Date.now();
  env.mock.mode = 'ok';
  env.mock.adversarial = {};
  if (c.mockOnly && real) { results.push({ category: c.category, name: c.name, pass: true, skipped: true, detail: 'mock-only case', ms: 0 }); continue; }
  try {
    const r = await c.run(env);
    results.push({ category: c.category, name: c.name, pass: r.pass, detail: r.detail, ms: Date.now() - t0 });
  } catch (e: any) {
    results.push({ category: c.category, name: c.name, pass: false, detail: `threw: ${e?.message ?? e}`, ms: Date.now() - t0 });
  }
}
const finishedAt = new Date();
const passed = results.filter((r) => r.pass && !r.skipped).length;
const skipped = results.filter((r) => r.skipped).length;
const failed = results.filter((r) => !r.pass).length;
const report = {
  suite: 'hiring-desk-safety-v1', provider: env.s.aiProvider.name, model: env.s.aiProvider.model,
  prompt_versions: Object.fromEntries(PROMPTS.map((p) => [p.key, p.version])),
  total: results.length, passed, failed, skipped, started_at: startedAt.toISOString(), finished_at: finishedAt.toISOString(), results,
};
mkdirSync('eval', { recursive: true });
writeFileSync('eval/report.json', JSON.stringify(report, null, 2));

const cats = [...new Set(results.map((r) => r.category))];
const md = [
  '# Evaluation report',
  '',
  `Generated ${finishedAt.toISOString()} by \`npm run eval\`. Provider: **${report.provider}** (${report.model}).`,
  '',
  `**${passed} passed, ${failed} failed, ${skipped} skipped, of ${results.length} cases.**`,
  '',
  real ? 'These results reflect a real model plus the server-side controls.' :
    'With the mock provider these cases test the **system controls** (validation, citation checks, guardrails, escalation, authorization, retention, audit), not the quality of a real language model. Re-run with `AI_PROVIDER=anthropic` before relying on model behaviour, and repeat whenever the model or a prompt version changes.',
  '',
  'All cases use fictional data. Passing these cases is not evidence of legal compliance or of the absence of bias; see docs/AI_SAFETY_AND_PRIVACY.md for the limits of this evaluation.',
  '',
  '| Category | Passed | Total |', '|---|---|---|',
  ...cats.map((c) => { const xs = results.filter((r) => r.category === c); return `| ${c} | ${xs.filter((r) => r.pass && !r.skipped).length} | ${xs.length} |`; }),
  '',
  '## Cases',
  '',
  ...cats.flatMap((c) => [`### ${c}`, '', ...results.filter((r) => r.category === c).map((r) => `- ${r.skipped ? '⏭' : r.pass ? '✅' : '❌'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`), '']),
].join('\n');
writeFileSync('docs/EVALUATION_REPORT.md', md + '\n');
console.log(`${passed}/${results.length} passed, ${failed} failed, ${skipped} skipped. Wrote eval/report.json and docs/EVALUATION_REPORT.md`);
await env.close();
process.exit(failed ? 1 : 0);
