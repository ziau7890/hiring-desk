import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/server/config';
import { createServices, type Services } from '../src/server/services';
import { bootstrap } from '../src/server/db/bootstrap';
import { seedDemo } from '../src/server/db/seed';
import { userCtx, type Ctx } from '../src/server/security/context';
import { MockProvider } from '../src/server/ai/providers/mock';
import { MOCK_HANDLERS } from '../src/server/agents/mockHandlers';

export interface TestEnv {
  s: Services;
  mock: MockProvider;
  orgId: string;
  org2Id: string;
  reqIds: Record<string, string>;
  appIds: Record<string, string>;
  as: (nameStartsWith: string) => Promise<Ctx>;
  app: (job: string, email: string) => string;
  close: () => Promise<void>;
}

/** Fresh in-memory PGlite database, migrated and seeded with the fictional demo data. */
export async function setupEnv(env: Record<string, string> = {}): Promise<TestEnv> {
  const config = loadConfig({
    ...process.env, NODE_ENV: 'test', STORAGE_DIR: mkdtempSync(join(tmpdir(), 'hd-test-')), AI_MAX_RETRIES: '1', AI_TIMEOUT_MS: '400',
    ENABLE_JOBS: 'false', DATABASE_URL: undefined, PGLITE_DATA_DIR: undefined, AI_PROVIDER: 'mock', ...env,
  } as any);
  const mock = new MockProvider(MOCK_HANDLERS);
  // Mock by default; the evaluation harness can opt into the real provider with AI_PROVIDER=anthropic.
  const s = await createServices(config, config.AI_PROVIDER === 'mock' ? { aiProvider: mock } : {});
  await bootstrap(s.db);
  const seed: any = await seedDemo(s);
  const as = async (name: string) => {
    const u = await s.db.one(
      `select u.id, u.name, u.email, u.timezone, u.org_id, array_agg(ur.role_key) roles from users u join user_roles ur on ur.user_id=u.id where u.name like $1 group by u.id`, [`${name}%`]);
    return userCtx(u.org_id, { id: u.id, name: u.name, email: u.email, timezone: u.timezone, roles: u.roles }, 'test');
  };
  return {
    s, mock, orgId: seed.orgId, org2Id: seed.org2Id, reqIds: seed.reqIds, appIds: seed.appIds, as,
    app: (job, email) => seed.appIds[`${job}:${email}`],
    close: () => s.db.close(),
  };
}
