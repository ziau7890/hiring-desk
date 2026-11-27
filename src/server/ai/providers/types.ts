export interface ProviderRequest {
  agent: string;
  system: string;
  user: string;                      // fenced, redacted content + instructions
  jsonSchema: Record<string, unknown>;
  payload: unknown;                  // structured input; the mock provider uses it instead of parsing text
  timeoutMs: number;
}
export interface ProviderResponse {
  output: unknown;                   // parsed JSON (unvalidated)
  model: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  refusal?: boolean;
}
export interface AiProvider {
  name: string;
  model: string;
  generate(req: ProviderRequest): Promise<ProviderResponse>;
}
export class ProviderUnavailableError extends Error {}
