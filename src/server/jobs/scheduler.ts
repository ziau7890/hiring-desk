import type { Services } from '../services';
import { systemCtx } from '../security/context';
import { runReminders } from '../domain/scheduling';
import { runRetentionSweep } from '../domain/retention';

/**
 * Minimal in-process scheduler. Production deployments should run these from a durable job queue or
 * cron (`npm run retention:sweep`) so work survives restarts and runs once across replicas.
 */
export function startJobs(s: Services, log: (msg: string, extra?: unknown) => void) {
  const forEachOrg = async (fn: (orgId: string) => Promise<unknown>, name: string) => {
    try {
      for (const o of await s.db.query(`select id from organizations`)) await fn(o.id);
    } catch (e) {
      log(`job ${name} failed`, e);
    }
  };
  const reminders = setInterval(() => forEachOrg((id) => runReminders(s, systemCtx(id, 'job:reminders')), 'reminders'), 15 * 60 * 1000);
  const retention = setInterval(() => forEachOrg((id) => runRetentionSweep(s, id), 'retention'), 24 * 60 * 60 * 1000);
  return () => { clearInterval(reminders); clearInterval(retention); };
}
