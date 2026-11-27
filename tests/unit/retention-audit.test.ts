import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupEnv, type TestEnv } from '../helpers';
import { eraseCandidate, exportCandidateData, createDsr, processDsr, runRetentionSweep } from '../../src/server/domain/retention';
import { audit, verifyChain } from '../../src/server/audit/audit';
import { decisionRecord } from '../../src/server/agents/compliance';
import { systemCtx } from '../../src/server/security/context';

let t: TestEnv;
beforeAll(async () => { t = await setupEnv(); }, 60_000);
afterAll(async () => { await t.close(); });
const candOf = async (appId: string) => (await t.s.db.one(`select candidate_id from applications where id=$1`, [appId])).candidate_id as string;

describe('audit log', () => {
  it('hash chain verifies after seeding', async () => {
    const v = await verifyChain(t.s.db, t.orgId);
    expect(v.ok).toBe(true);
    expect(v.count).toBeGreaterThan(50);
  });

  it('audit rows are append-only', async () => {
    await expect(t.s.db.query(`update audit_events set action='x' where org_id=$1`, [t.orgId])).rejects.toThrow();
    await expect(t.s.db.query(`delete from audit_events where org_id=$1`, [t.orgId])).rejects.toThrow();
  });

  it('tampering (bypassing the trigger) is detected by verification', async () => {
    const orgId = t.org2Id;
    await audit(t.s.db, systemCtx(orgId), { action: 'test.one', entityType: 'test', entityId: 'a', data: { v: 1 } });
    await audit(t.s.db, systemCtx(orgId), { action: 'test.two', entityType: 'test', entityId: 'b', data: { v: 2 } });
    expect((await verifyChain(t.s.db, orgId)).ok).toBe(true);
    await t.s.db.tx(async (tx) => {
      await tx.query(`select set_config('app.audit_redact','on', true)`);
      await tx.query(`update audit_events set data='{"v":999}'::jsonb where org_id=$1 and action='test.one'`, [orgId]);
    });
    const v = await verifyChain(t.s.db, orgId);
    expect(v.ok).toBe(false);
    expect(v.problem).toMatch(/modified/);
  });

  it('a decision can be reconstructed from the record (actor, time, reason, evidence, AI outputs)', async () => {
    const rec: any = await decisionRecord(t.s, await t.as('Casey'), t.app('backend', 'alex.morgan@demo.invalid'));
    const s = JSON.stringify(rec);
    expect(s).toMatch(/Morgan Manager/);
    expect(s).toMatch(/Structured interview evidence meets the bar/);
    expect(s).toMatch(/feedback/);
    expect(s).toMatch(/candidate_summary|ai_output/);
  });
});

describe('retention and data-subject rights', () => {
  it('export returns the candidate’s data and is audited', async () => {
    const cand = await candOf(t.app('backend', 'sam.okafor@demo.invalid'));
    const ex: any = await exportCandidateData(t.s, await t.as('Casey'), cand);
    expect(JSON.stringify(ex)).toMatch(/sam\.okafor@demo\.invalid/);
    expect((await t.s.db.one(`select count(*)::int c from audit_events where action='candidate.exported' and entity_id=$1`, [cand])).c).toBe(1);
  });

  it('erasure removes personal data, keeps decisions, and the audit chain still verifies', async () => {
    const appId = t.app('support', 'jamie.silva@demo.invalid');
    const cand = await candOf(appId);
    const r = await eraseCandidate(t.s, await t.as('Casey'), cand, 'Candidate request');
    expect(r.alreadyErased).toBe(false);
    const c = await t.s.db.one(`select * from candidates where id=$1`, [cand]);
    expect(c.full_name_enc).toBeNull(); expect(c.email_enc).toBeNull(); expect(c.erased_at).not.toBeNull();
    expect((await t.s.db.one(`select count(*)::int c from resumes where candidate_id=$1`, [cand])).c).toBe(0);
    const msgs = await t.s.db.query(`select body from messages where application_id=$1`, [appId]);
    expect(msgs.every((m: any) => m.body === '[erased]')).toBe(true);
    const leaked = await t.s.db.one(`select count(*)::int c from audit_events where data::text ilike '%jamie%'`);
    expect(leaked.c).toBe(0);
    expect((await verifyChain(t.s.db, t.orgId)).ok).toBe(true);
    // Token no longer resolves.
    expect((await t.s.db.one(`select status_token_hash from applications where id=$1`, [appId])).status_token_hash).toMatch(/^erased:/);
  });

  it('legal hold blocks erasure and the retention sweep', async () => {
    const appId = t.app('support', 'robin.patel@demo.invalid');
    const cand = await candOf(appId);
    await t.s.db.query(`update applications set legal_hold=true, final_disposition_at=now() - interval '5000 days' where id=$1`, [appId]);
    await expect(eraseCandidate(t.s, await t.as('Casey'), cand, 'test')).rejects.toMatchObject({ status: 409 });
    await runRetentionSweep(t.s, t.orgId);
    expect((await t.s.db.one(`select erased_at from candidates where id=$1`, [cand])).erased_at).toBeNull();
    await t.s.db.query(`update applications set legal_hold=false where id=$1`, [appId]);
  });

  it('retention sweep erases closed applications past their period and leaves active ones', async () => {
    const closed = t.app('support', 'robin.patel@demo.invalid');
    await t.s.db.query(`update applications set final_disposition_at=now() - interval '5000 days' where id=$1`, [closed]);
    const r = await runRetentionSweep(t.s, t.orgId);
    expect(r.erased).toBeGreaterThanOrEqual(1);
    expect((await t.s.db.one(`select erased_at from candidates where id=$1`, [await candOf(closed)])).erased_at).not.toBeNull();
    expect((await t.s.db.one(`select erased_at from candidates where id=$1`, [await candOf(t.app('backend', 'sam.okafor@demo.invalid'))])).erased_at).toBeNull();
  });

  it('a deletion request is completed by a person and erases the data', async () => {
    const cand = await candOf(t.app('backend', 'jordan.rivera@demo.invalid'));
    const id = await createDsr(t.s, { ...systemCtx(t.orgId), actorType: 'candidate' }, cand, 'delete', 'status_page');
    await processDsr(t.s, await t.as('Casey'), id, { action: 'complete', note: 'Verified identity via status link' });
    expect((await t.s.db.one(`select erased_at from candidates where id=$1`, [cand])).erased_at).not.toBeNull();
    expect((await t.s.db.one(`select status from data_subject_requests where id=$1`, [id])).status).toBe('completed');
  });
});
