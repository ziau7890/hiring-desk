import type { Db } from './client';
import { migrate } from './migrate';
import { PERMISSIONS, ROLES } from '../security/rbac';
import { PROMPTS, promptSha } from '../ai/prompts';

/** Idempotent startup: migrations, RBAC catalog, prompt registry integrity. */
export async function bootstrap(db: Db) {
  const applied = await migrate(db);
  for (const [key, description] of Object.entries(PERMISSIONS))
    await db.query(`insert into permissions(key, description) values ($1,$2) on conflict (key) do update set description=excluded.description`, [key, description]);
  for (const [key, r] of Object.entries(ROLES)) {
    await db.query(`insert into roles(key, name, description) values ($1,$2,$3) on conflict (key) do update set name=excluded.name, description=excluded.description`, [key, r.name, r.description]);
    await db.query(`delete from role_permissions where role_key=$1`, [key]);
    for (const p of r.permissions) await db.query(`insert into role_permissions(role_key, permission_key) values ($1,$2)`, [key, p]);
  }
  for (const p of PROMPTS) {
    const existing = await db.maybeOne(`select sha256 from prompt_templates where key=$1 and version=$2`, [p.key, p.version]);
    if (existing && existing.sha256 !== promptSha(p))
      throw new Error(`Prompt ${p.key} v${p.version} text changed without a version bump. Increment its version in src/server/ai/prompts.`);
    if (!existing) await db.query(`insert into prompt_templates(key, version, agent, sha256, body) values ($1,$2,$3,$4,$5)`, [p.key, p.version, p.agent, promptSha(p), p.system]);
  }
  return { migrationsApplied: applied };
}
