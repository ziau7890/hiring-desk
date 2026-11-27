import type { Config } from './config';
import { createDb, type Db } from './db/client';
import { FieldCrypto } from './security/crypto';
import { MockEmailProvider, SmtpEmailProvider, type EmailProvider } from './integrations/email';
import { MockCalendarProvider, type CalendarProvider } from './integrations/calendar';
import { MockJobBoardProvider, type JobBoardProvider } from './integrations/jobBoards';
import { EncryptedFileStore } from './integrations/storage';
import { AiGateway } from './ai/gateway';
import { MockProvider } from './ai/providers/mock';
import { AnthropicProvider } from './ai/providers/anthropic';
import type { AiProvider } from './ai/providers/types';
import { MOCK_HANDLERS } from './agents/mockHandlers';

export interface Services {
  config: Config;
  db: Db;
  crypto: FieldCrypto;
  email: EmailProvider;
  calendar: CalendarProvider;
  jobBoards: JobBoardProvider;
  files: EncryptedFileStore;
  ai: AiGateway;
  aiProvider: AiProvider;
  now: () => Date;
}

export async function createServices(config: Config, overrides: Partial<Services> = {}): Promise<Services> {
  const db = overrides.db ?? (await createDb(config));
  const crypto = new FieldCrypto(config.DATA_ENCRYPTION_KEY, config.LOOKUP_HMAC_KEY);
  const aiProvider: AiProvider =
    overrides.aiProvider ??
    (config.AI_PROVIDER === 'anthropic' ? new AnthropicProvider(config.ANTHROPIC_API_KEY!, config.AI_MODEL) : new MockProvider(MOCK_HANDLERS));
  return {
    config,
    db,
    crypto,
    email: overrides.email ?? (config.EMAIL_PROVIDER === 'smtp' ? new SmtpEmailProvider(config.SMTP_URL!, config.EMAIL_FROM) : new MockEmailProvider()),
    calendar: overrides.calendar ?? new MockCalendarProvider(),
    jobBoards: overrides.jobBoards ?? new MockJobBoardProvider(),
    files: overrides.files ?? new EncryptedFileStore(config.STORAGE_DIR, crypto),
    ai: new AiGateway(db, aiProvider, { timeoutMs: config.AI_TIMEOUT_MS, maxRetries: config.AI_MAX_RETRIES }),
    aiProvider,
    now: overrides.now ?? (() => new Date()),
  };
}
