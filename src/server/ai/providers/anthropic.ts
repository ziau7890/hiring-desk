import Anthropic from '@anthropic-ai/sdk';
import type { AiProvider, ProviderRequest, ProviderResponse } from './types';
import { ProviderUnavailableError } from './types';

/**
 * Anthropic Messages API adapter (structured JSON output). Enabled with AI_PROVIDER=anthropic.
 * Not exercised by the automated tests (no credentials in CI); the mock provider is used there.
 * Output is ALWAYS re-validated server-side by the gateway regardless of provider guarantees.
 */
export class AnthropicProvider implements AiProvider {
  name = 'anthropic';
  private client: Anthropic;
  constructor(apiKey: string, public model: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 0 }); // the gateway owns retries
  }
  async generate(req: ProviderRequest): Promise<ProviderResponse> {
    const params: any = {
      model: this.model,
      max_tokens: 16000,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: req.jsonSchema } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    };
    let res: any;
    try {
      res = await this.client.beta.messages.create(params, { timeout: req.timeoutMs });
    } catch (e: any) {
      if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.APIConnectionError || (e?.status ?? 0) >= 500)
        throw new ProviderUnavailableError(String(e?.message ?? e));
      throw e;
    }
    if (res.stop_reason === 'refusal') return { output: null, model: res.model, refusal: true };
    const text = (res.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
    return {
      output: JSON.parse(text),
      model: res.model,
      tokensIn: res.usage?.input_tokens,
      tokensOut: res.usage?.output_tokens,
    };
  }
}
