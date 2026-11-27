import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupEnv, type TestEnv } from '../helpers';
import { loadApplication, loadRequisition } from '../../src/server/domain/access';
import { decide } from '../../src/server/domain/workflow';
import { interviewWorkspace, saveFeedback } from '../../src/server/domain/feedback';
import { computeMetrics, diversityAggregate } from '../../src/server/domain/analytics';
import { buildApp } from '../../src/server/app';
import { permissionsFor } from '../../src/server/security/rbac';

let t: TestEnv;
beforeAll(async () => { t = await setupEnv(); }, 60_000);
afterAll(async () => { await t.close(); });

describe('role-based access', () => {
  it('interviewers and analysts cannot make stage decisions', async () => {
    const appId = t.app('backend', 'jordan.rivera@demo.invalid');
    for (const who of ['Ivan', 'Avery', 'Casey']) {
      const ctx = await t.as(who);
      await expect(decide(t.s, ctx, appId, { to_stage: 'screening', expected_stage: 'applied', reason: 'Looks good on paper overall', evidence: [{ type: 'note', note: 'Reviewed the resume thoroughly.' }] }))
        .rejects.toMatchObject({ status: expect.any(Number) });
    }
    const row = await t.s.db.one(`select stage from applications where id=$1`, [appId]);
    expect(row.stage).toBe('applied');
  });

  it('admins do not get hiring-decision permissions by default', () => {
    const p = permissionsFor(['org_admin']);
    expect(p.has('application.decide' as any)).toBe(false);
    expect(p.has('offer.approve' as any)).toBe(false);
  });

  it('a hiring manager cannot see requisitions they do not own', async () => {
    const sasha = await t.as('Sasha');
    await expect(loadRequisition(t.s.db, sasha, t.reqIds.backend)).rejects.toMatchObject({ status: 404 });
    await expect(loadApplication(t.s.db, sasha, t.app('backend', 'sam.okafor@demo.invalid'))).rejects.toMatchObject({ status: 404 });
  });

  it('interviewers see only their own assigned interviews', async () => {
    const iv = await t.s.db.one(`select i.id from interviews i join users u on u.id=i.interviewer_id where u.name like 'Ivan%' limit 1`);
    const priya = await t.as('Priya');
    await expect(interviewWorkspace(t.s, priya, iv.id)).rejects.toMatchObject({ status: 404 });
    await expect(saveFeedback(t.s, priya, iv.id, { ratings: [], notes: '' })).rejects.toMatchObject({ status: 404 });
  });

  it('interviewer workspace hides contact details and other interviewers’ feedback before submission', async () => {
    const iv = await t.s.db.one(`select i.id from interviews i join users u on u.id=i.interviewer_id where u.name like 'Ivan%' limit 1`);
    const ws = await interviewWorkspace(t.s, await t.as('Ivan'), iv.id);
    expect(JSON.stringify(ws)).not.toMatch(/@demo\.invalid|\+1 646/);
    expect(ws.other_feedback).toBeNull();
  });

  it('diversity aggregates need a separate permission and are suppressed below the minimum cell size', async () => {
    await expect(diversityAggregate(t.s, await t.as('Riley'))).rejects.toMatchObject({ status: 403 });
    const agg = await diversityAggregate(t.s, await t.as('Avery'));
    for (const field of Object.values(agg.breakdown)) for (const v of Object.values(field)) {
      if ((v.applied.n ?? 0) < agg.min_cell) expect(v.applied.suppressed).toBe(true);
      if (v.applied.suppressed) expect(v.applied.value).toBeNull();
    }
    const m = await computeMetrics(t.s, await t.as('Avery'), { requisitionId: t.reqIds.ap });
    for (const c of [m.total_applications, m.time_to_first_response_hours, ...Object.values(m.time_in_stage_days), ...Object.values(m.drop_off_pct)])
      if ((c.n ?? 0) < m.min_cell) { expect(c.suppressed).toBe(true); expect(c.value).toBeNull(); }
  });
});

describe('tenant isolation', () => {
  it('a user from another tenant gets 404 for this tenant’s records', async () => {
    const rowan = await t.as('Rowan');
    expect(rowan.orgId).toBe(t.org2Id);
    await expect(loadApplication(t.s.db, rowan, t.app('backend', 'sam.okafor@demo.invalid'))).rejects.toMatchObject({ status: 404 });
    await expect(loadRequisition(t.s.db, rowan, t.reqIds.backend)).rejects.toMatchObject({ status: 404 });
  });

  it('HTTP API scopes every read to the session’s tenant and requires the CSRF header', async () => {
    const app = await buildApp(t.s, { logger: false });
    const rowan = await t.as('Rowan');
    const login = async (id: string) => {
      const r = await app.inject({ method: 'POST', url: '/api/auth/dev-login', headers: { 'x-requested-with': 'hiring-desk' }, payload: { userId: id } });
      return r.cookies.find((c) => c.name === 'hd_session')!.value;
    };
    const cookie = await login(rowan.actor!.id);
    const appId = t.app('backend', 'sam.okafor@demo.invalid');
    const r1 = await app.inject({ method: 'GET', url: `/api/applications/${appId}`, cookies: { hd_session: cookie } });
    expect(r1.statusCode).toBe(404);
    const list = await app.inject({ method: 'GET', url: '/api/requisitions', cookies: { hd_session: cookie } });
    expect(list.json()).toEqual([]);
    const audit = await app.inject({ method: 'GET', url: '/api/admin/audit?limit=500', cookies: { hd_session: cookie } });
    expect(audit.json().every((e: any) => !JSON.stringify(e).includes(appId))).toBe(true);
    // CSRF: mutation without the custom header is refused.
    const csrf = await app.inject({ method: 'POST', url: `/api/applications/${appId}/summary`, cookies: { hd_session: cookie }, payload: {} });
    expect(csrf.statusCode).toBe(403);
    const anon = await app.inject({ method: 'GET', url: `/api/applications/${appId}` });
    expect(anon.statusCode).toBe(401);
    await app.close();
  });
});
