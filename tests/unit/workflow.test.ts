import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupEnv, type TestEnv } from '../helpers';
import { decide, withdraw } from '../../src/server/domain/workflow';
import { summarizeCandidate } from '../../src/server/agents/candidateSummary';
import { buildApp } from '../../src/server/app';
import { systemCtx } from '../../src/server/security/context';

let t: TestEnv;
beforeAll(async () => { t = await setupEnv(); }, 60_000);
afterAll(async () => { await t.close(); });
const note = (n = 'Reviewed resume and answers in full.') => [{ type: 'note' as const, note: n }];

describe('application state machine', () => {
  it('rejects transitions that skip stages', async () => {
    const riley = await t.as('Riley');
    await expect(decide(t.s, riley, t.app('backend', 'jordan.rivera@demo.invalid'), { to_stage: 'offer', expected_stage: 'applied', reason: 'Skipping ahead for speed', evidence: note() }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('requires a reason and at least one piece of evidence', async () => {
    const riley = await t.as('Riley');
    const id = t.app('backend', 'jordan.rivera@demo.invalid');
    await expect(decide(t.s, riley, id, { to_stage: 'screening', expected_stage: 'applied', reason: 'ok', evidence: note() })).rejects.toThrow();
    await expect(decide(t.s, riley, id, { to_stage: 'screening', expected_stage: 'applied', reason: 'Strong match against criteria', evidence: [] })).rejects.toThrow();
  });

  it('refuses a stale decision (optimistic concurrency)', async () => {
    const riley = await t.as('Riley');
    await expect(decide(t.s, riley, t.app('backend', 'lee.chen@demo.invalid'), { to_stage: 'interviewing', expected_stage: 'applied', reason: 'Screen went well overall', evidence: note() }))
      .rejects.toMatchObject({ status: 409 });
  });

  it('AI output can be cited only after a person reviewed it', async () => {
    const riley = await t.as('Riley');
    const id = t.app('backend', 'jordan.rivera@demo.invalid');
    const r = await summarizeCandidate(t.s, riley, id);
    expect(r.status).toBe('valid');
    await expect(decide(t.s, riley, id, { to_stage: 'screening', expected_stage: 'applied', reason: 'Summary shows relevant experience', evidence: [{ type: 'ai_output', id: r.id }] }))
      .rejects.toThrow(/reviewed/);
  });

  it('an offer needs submitted structured feedback and offer-approval permission', async () => {
    const sam = t.app('backend', 'sam.okafor@demo.invalid');
    await expect(decide(t.s, await t.as('Riley'), sam, { to_stage: 'offer', expected_stage: 'interviewing', reason: 'Great interview performance', evidence: note() }))
      .rejects.toMatchObject({ status: 403 });
    await expect(decide(t.s, await t.as('Morgan'), sam, { to_stage: 'offer', expected_stage: 'interviewing', reason: 'Great interview performance', evidence: note() }))
      .rejects.toThrow(/feedback/);
  });

  it('hired requires an accepted offer', async () => {
    await expect(decide(t.s, await t.as('Morgan'), t.app('backend', 'alex.morgan@demo.invalid'), { to_stage: 'hired', expected_stage: 'offer', reason: 'Candidate verbally accepted', evidence: note() }))
      .rejects.toThrow(/offer/i);
  });

  it('a decision records an approval and audit event and drafts (does not send) the candidate message', async () => {
    const riley = await t.as('Riley');
    const id = t.app('backend', 'jordan.rivera@demo.invalid');
    const sentBefore = (await t.s.db.one(`select count(*)::int c from messages where application_id=$1 and status='sent'`, [id])).c;
    await decide(t.s, riley, id, { to_stage: 'screening', expected_stage: 'applied', reason: 'Resume shows TypeScript services and Postgres design work.', evidence: [{ type: 'resume', id: (await t.s.db.one(`select id from resumes where application_id=$1`, [id])).id }] });
    const ap = await t.s.db.one(`select * from approvals where application_id=$1 order by created_at desc limit 1`, [id]);
    expect(ap).toMatchObject({ actor_id: riley.actor!.id, from_stage: 'applied', to_stage: 'screening', action: 'advance' });
    expect(ap.reason).toMatch(/TypeScript/);
    expect(ap.evidence[0].type).toBe('resume');
    const ev = await t.s.db.one(`select count(*)::int c from audit_events where entity_id=$1 and action='application.advance'`, [id]);
    expect(ev.c).toBeGreaterThan(0);
    const pending = await t.s.db.one(`select count(*)::int c from messages where application_id=$1 and status='pending_approval'`, [id]);
    expect(pending.c).toBe(1);
    expect((await t.s.db.one(`select count(*)::int c from messages where application_id=$1 and status='sent'`, [id])).c).toBe(sentBefore);
  });

  it('rejection can be reconsidered back to screening; withdrawn is terminal', async () => {
    const riley = await t.as('Riley');
    const robin = t.app('support', 'robin.patel@demo.invalid');
    await decide(t.s, riley, robin, { to_stage: 'screening', expected_stage: 'rejected', reason: 'Human review requested; chat support experience was missed.', evidence: note() });
    expect((await t.s.db.one(`select stage from applications where id=$1`, [robin])).stage).toBe('screening');
    const jamie = t.app('support', 'jamie.silva@demo.invalid');
    await expect(decide(t.s, riley, jamie, { to_stage: 'screening', expected_stage: 'withdrawn', reason: 'Trying to reopen this one', evidence: note() })).rejects.toThrow();
    await expect(withdraw(t.s, { ...systemCtx(t.orgId), actorType: 'candidate' }, jamie)).rejects.toThrow();
  });

  it('decisions over HTTP are idempotent per Idempotency-Key', async () => {
    const app = await buildApp(t.s, { logger: false });
    const riley = await t.as('Riley');
    const r = await app.inject({ method: 'POST', url: '/api/auth/dev-login', headers: { 'x-requested-with': 'hiring-desk' }, payload: { userId: riley.actor!.id } });
    const cookie = r.cookies.find((c) => c.name === 'hd_session')!.value;
    const id = t.app('support', 'taylor.brooks@demo.invalid');
    const body = { to_stage: 'screening', expected_stage: 'applied', reason: 'Answers show chat support experience with clear examples.', evidence: note() };
    const headers = { 'x-requested-with': 'hiring-desk', 'idempotency-key': 'test-key-123456' };
    const a = await app.inject({ method: 'POST', url: `/api/applications/${id}/decisions`, headers, cookies: { hd_session: cookie }, payload: body });
    const b = await app.inject({ method: 'POST', url: `/api/applications/${id}/decisions`, headers, cookies: { hd_session: cookie }, payload: body });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    expect((await t.s.db.one(`select count(*)::int c from approvals where application_id=$1`, [id])).c).toBe(1);
    const c = await app.inject({ method: 'POST', url: `/api/applications/${id}/decisions`, headers, cookies: { hd_session: cookie }, payload: { ...body, reason: 'A different reason entirely here' } });
    expect(c.statusCode).toBe(409);
    await app.close();
  });
});
