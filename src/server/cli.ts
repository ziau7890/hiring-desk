import { loadConfig } from './config';
import { createServices } from './services';
import { bootstrap } from './db/bootstrap';
import { seedDemo } from './db/seed';
import { runRetentionSweep } from './domain/retention';

const cmd = process.argv[2];
const config = loadConfig();
const s = await createServices(config);
const r = await bootstrap(s.db);
if (cmd === 'migrate') console.log('Migrations applied:', r.migrationsApplied.length ? r.migrationsApplied.join(', ') : 'none (up to date)');
else if (cmd === 'seed') console.log(await seedDemo(s));
else if (cmd === 'retention') for (const o of await s.db.query(`select id from organizations`)) console.log(o.id, await runRetentionSweep(s, o.id));
else console.log('usage: cli.ts migrate|seed|retention');
await s.db.close();
