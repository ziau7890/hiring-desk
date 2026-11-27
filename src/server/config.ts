import { z } from 'zod';

const DEV_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64'); // publicly known; dev only
const DEV_HMAC_KEY = 'dev-only-hmac-key-do-not-use-in-production';
const DEV_SESSION_SECRET = 'dev-only-session-secret-do-not-use-in-production';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().optional(),               // postgres://… ; unset = PGlite
  PGLITE_DATA_DIR: z.string().optional(),            // unset = in-memory
  AUTH_MODE: z.enum(['dev', 'oidc']).default('dev'),
  OIDC_ISSUER: z.string().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  SESSION_SECRET: z.string().default(DEV_SESSION_SECRET),
  DATA_ENCRYPTION_KEY: z.string().default(DEV_ENCRYPTION_KEY),
  LOOKUP_HMAC_KEY: z.string().default(DEV_HMAC_KEY),
  AI_PROVIDER: z.enum(['mock', 'anthropic']).default('mock'),
  AI_MODEL: z.string().default('claude-opus-5-5'),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_TIMEOUT_MS: z.coerce.number().default(30000),
  AI_MAX_RETRIES: z.coerce.number().default(2),
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),
  SMTP_URL: z.string().optional(),
  EMAIL_FROM: z.string().default('recruiting@example.invalid'),
  CALENDAR_PROVIDER: z.enum(['mock', 'google', 'microsoft']).default('mock'),
  JOB_BOARD_PROVIDER: z.enum(['mock']).default('mock'),
  STORAGE_DIR: z.string().default('./storage'),
  MAX_UPLOAD_BYTES: z.coerce.number().default(5 * 1024 * 1024),
  ANALYTICS_MIN_CELL: z.coerce.number().default(5),
  ALLOW_SECONDARY_USE: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_PUBLIC_PER_MIN: z.coerce.number().default(30),
  SEED_DEMO_DATA: z.enum(['true', 'false']).default('true'),
  ENABLE_JOBS: z.enum(['true', 'false']).default('true'),
});
export type Config = z.infer<typeof Env> & { warnings: string[] };

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const env = Env.parse(source);
  const warnings: string[] = [];
  const problems: string[] = [];
  const prod = env.NODE_ENV === 'production';

  if (env.DATA_ENCRYPTION_KEY === DEV_ENCRYPTION_KEY) (prod ? problems : warnings).push('DATA_ENCRYPTION_KEY is the public dev key');
  if (Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64').length !== 32) problems.push('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  if (env.LOOKUP_HMAC_KEY === DEV_HMAC_KEY) (prod ? problems : warnings).push('LOOKUP_HMAC_KEY is the dev key');
  if (env.SESSION_SECRET === DEV_SESSION_SECRET) (prod ? problems : warnings).push('SESSION_SECRET is the dev secret');
  if (env.AUTH_MODE === 'dev') (prod ? problems : warnings).push('AUTH_MODE=dev lets anyone sign in as a demo user');
  if (env.AUTH_MODE === 'oidc' && (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID)) problems.push('AUTH_MODE=oidc requires OIDC_ISSUER and OIDC_CLIENT_ID');
  if (prod && !env.DATABASE_URL) problems.push('DATABASE_URL is required in production');
  if (prod && env.SEED_DEMO_DATA === 'true') problems.push('SEED_DEMO_DATA must be false in production');
  if (env.AI_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) problems.push('AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY');
  if (env.EMAIL_PROVIDER === 'smtp' && !env.SMTP_URL) problems.push('EMAIL_PROVIDER=smtp requires SMTP_URL');
  if (env.CALENDAR_PROVIDER !== 'mock') problems.push(`CALENDAR_PROVIDER=${env.CALENDAR_PROVIDER} adapter is a stub in this build; use mock`);
  if (env.ALLOW_SECONDARY_USE === 'true') warnings.push('ALLOW_SECONDARY_USE=true: confirm notices cover secondary use');

  if (problems.length) throw new Error('Unsafe or incomplete configuration:\n - ' + problems.join('\n - '));
  return { ...env, warnings };
}
