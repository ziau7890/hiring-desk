import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './client';

const here = dirname(fileURLToPath(import.meta.url));
// Works from src/server/db (tsx) and dist/ (bundled): look for db/migrations upward.
function migrationsDir(): string {
  for (const candidate of [join(here, '../../../db/migrations'), join(here, '../db/migrations'), join(process.cwd(), 'db/migrations')]) {
    try {
      readdirSync(candidate);
      return candidate;
    } catch {}
  }
  throw new Error('db/migrations directory not found');
}

export async function migrate(db: Db): Promise<string[]> {
  await db.exec(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await db.query<{ name: string }>('select name from schema_migrations')).map((r) => r.name));
  const dir = migrationsDir();
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.query('insert into schema_migrations(name) values ($1)', [f]);
    });
    applied.push(f);
  }
  return applied;
}
