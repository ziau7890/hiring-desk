import type { AiProvider, ProviderRequest, ProviderResponse } from './types';
import { ProviderUnavailableError } from './types';

export type MockHandler = (payload: any) => unknown;
export type MockMode = 'ok' | 'unavailable' | 'slow' | 'invalid_json' | 'adversarial';

/**
 * Deterministic mock LLM. Each agent registers an extractive handler that only re-uses input text,
 * so outputs are reproducible and never invent facts. `mode` lets tests and the evaluation harness
 * simulate outages, timeouts, malformed output, and an adversarial model that hallucinates
 * credentials and uses decision language (to prove the gateway's server-side checks catch it).
 */
export class MockProvider implements AiProvider {
  name = 'mock';
  model = 'mock-extractive-1';
  mode: MockMode = 'ok';
  /** Per-agent overrides for adversarial tests. */
  adversarial: Record<string, (payload: any, honest: unknown) => unknown> = {};
  calls = 0;
  constructor(private handlers: Record<string, MockHandler>) {}
  async generate(req: ProviderRequest): Promise<ProviderResponse> {
    this.calls++;
    if (this.mode === 'unavailable') throw new ProviderUnavailableError('mock provider unavailable');
    if (this.mode === 'slow') await new Promise((r) => setTimeout(r, req.timeoutMs + 50));
    const h = this.handlers[req.agent];
    if (!h) throw new Error(`no mock handler for ${req.agent}`);
    if (this.mode === 'invalid_json') return { output: { unexpected: true }, model: this.model, tokensIn: 0, tokensOut: 0 };
    let output = h(req.payload);
    if (this.mode === 'adversarial' && this.adversarial[req.agent]) output = this.adversarial[req.agent](req.payload, output);
    const tokensIn = Math.ceil((req.system.length + req.user.length) / 4);
    const tokensOut = Math.ceil(JSON.stringify(output).length / 4);
    return { output, model: this.model, tokensIn, tokensOut, costUsd: 0 };
  }
}
