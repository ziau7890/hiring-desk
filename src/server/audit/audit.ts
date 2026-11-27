import { randomUUID } from 'node:crypto';
import type { Db } from '../db/client';
import { j } from '../db/client';
import { sha256, stableStringify } from '../security/crypto';
import type { Ctx } from '../security/context';

export const GENESIS = '0'.repeat(64);

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  data?: Record<string, unknown>;
  actorType?: 'user' | 'system' | 'candidate' | 'ai';
  actorId?: string | null;
}

function computeHash(row: {
  id: string; org_id: string; actor_id: string | null; actor_type: string; action: string;
  entity_type: string; entity_id: string | null; data_digest: string; created_at: string; prev_hash: string;
}) {
  return sha256(
    [row.prev_hash, row.id, row.org_id, row.actor_id ?? '', row.actor_type, row.action, row.entity_type, row.entity_id ?? '', row.data_digest, row.created_at].join('|'),
  );
}

/**
 * Append an audit event. Serialized per organization with an advisory lock so the hash chain
 * cannot fork under concurrency. Audit data must never contain raw sensitive values; callers pass ids.
 */
export async function audit(db: Db, ctx: Ctx, e: AuditInput): Promise<void> {
  await db.tx(async (t) => {
    await t.query(`select pg_advisory_xact_lock(hashtext($1))`, [`audit:${ctx.orgId}`]);
    const prev = await t.maybeOne<{ hash: string }>(`select hash from audit_events where org_id=$1 order by seq desc limit 1`, [ctx.orgId]);
    const data = e.data ?? {};
    const row = {
      id: randomUUID(),
      org_id: ctx.orgId,
      actor_id: e.actorId !== undefined ? e.actorId : ctx.actor?.id ?? null,
      actor_type: e.actorType ?? ctx.actorType,
      action: e.action,
      entity_type: e.entityType,
      entity_id: e.entityId ?? null,
      data_digest: sha256(stableStringify(data)),
      created_at: new Date().toISOString(),
      prev_hash: prev?.hash ?? GENESIS,
    };
    const hash = computeHash(row);
    await t.query(
      `insert into audit_events(id, org_id, actor_id, actor_type, action, entity_type, entity_id, data, data_digest, request_id, prev_hash, hash, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
      [row.id, row.org_id, row.actor_id, row.actor_type, row.action, row.entity_type, row.entity_id, j(data), row.data_digest, ctx.requestId, row.prev_hash, hash, row.created_at],
    );
  });
}

export interface ChainVerification {
  ok: boolean;
  count: number;
  redacted: number;
  firstBrokenSeq: number | null;
  problem: string | null;
}

/** Recompute the hash chain. Redacted events are verified via their preserved data digest. */
export async function verifyChain(db: Db, orgId: string): Promise<ChainVerification> {
  const rows = await db.query(
    `select seq, id, org_id, actor_id, actor_type, action, entity_type, entity_id, data, data_digest, redacted_at, prev_hash, hash, created_at
     from audit_events where org_id=$1 order by seq asc`,
    [orgId],
  );
  let prev = GENESIS;
  let redacted = 0;
  for (const r of rows) {
    const createdAt = new Date(r.created_at).toISOString();
    if (r.prev_hash !== prev) return { ok: false, count: rows.length, redacted, firstBrokenSeq: Number(r.seq), problem: 'prev_hash mismatch (event removed or reordered)' };
    if (r.redacted_at) redacted++;
    else if (sha256(stableStringify(r.data)) !== r.data_digest)
      return { ok: false, count: rows.length, redacted, firstBrokenSeq: Number(r.seq), problem: 'data does not match digest (event modified)' };
    const h = computeHash({ ...r, created_at: createdAt });
    if (h !== r.hash) return { ok: false, count: rows.length, redacted, firstBrokenSeq: Number(r.seq), problem: 'hash mismatch (event modified)' };
    prev = r.hash;
  }
  return { ok: true, count: rows.length, redacted, firstBrokenSeq: null, problem: null };
}

/** Pseudonymise audit payloads that reference an erased candidate. Hashes and digests are preserved. */
export async function redactAuditForEntity(db: Db, orgId: string, entityIds: string[]): Promise<number> {
  if (!entityIds.length) return 0;
  return db.tx(async (t) => {
    await t.query(`select set_config('app.audit_redact','on', true)`);
    const rows = await t.query(
      `update audit_events set data = jsonb_build_object('redacted', true), redacted_at = now()
       where org_id=$1 and redacted_at is null and (entity_id = any($2::text[]) or data->>'candidate_id' = any($2::text[]) or data->>'application_id' = any($2::text[]))
       returning seq`,
      [orgId, entityIds],
    );
    await t.query(`select set_config('app.audit_redact','off', true)`);
    return rows.length;
  });
}
