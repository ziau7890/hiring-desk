import { loadConfig } from './config';
import { createServices } from './services';
import { bootstrap } from './db/bootstrap';
import { seedDemo } from './db/seed';
import { buildApp } from './app';
import { startJobs } from './jobs/scheduler';
import { PRODUCT_NAME } from '../shared/brand';

const config = loadConfig();
for (const w of config.warnings) console.warn(`[config warning] ${w}`);
const s = await createServices(config);
await bootstrap(s.db);
if (config.SEED_DEMO_DATA === 'true') {
  const r = await seedDemo(s);
  if (!r.skipped) console.log('Seeded clearly-labelled DEMO data.');
}
const app = await buildApp(s, { logger: true });
const stop = config.ENABLE_JOBS === 'true' ? startJobs(s, (m, e) => app.log.error({ err: e }, m)) : () => {};
await app.listen({ port: config.PORT, host: '0.0.0.0' });
console.log(`${PRODUCT_NAME} listening on ${config.PUBLIC_BASE_URL} (AI provider: ${s.aiProvider.name})`);
const shutdown = async () => { stop(); await app.close(); await s.db.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
