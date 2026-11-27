import { useState } from 'react';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate, fmtDay } from '../lib/api';
import { ActionFeedback, AiLabel, Alert, Async, DemoBadge, Empty, Field } from '../components/ui';
import { useSession, hasPerm } from '../lib/session';

const TABS = [
  { key: 'users', label: 'Users and roles', perm: ['admin.users'] },
  { key: 'integrations', label: 'Integrations', perm: ['admin.integrations'] },
  { key: 'policies', label: 'Jurisdictions and notices', perm: ['admin.policies', 'audit.read'] },
  { key: 'retention', label: 'Retention', perm: ['admin.policies', 'audit.read'] },
  { key: 'ai', label: 'AI register', perm: ['admin.ai_register', 'audit.read'] },
  { key: 'audit', label: 'Audit log', perm: ['audit.read'] },
  { key: 'incidents', label: 'Incidents', perm: ['incident.manage', 'audit.read'] },
  { key: 'dsr', label: 'Data requests', perm: ['dsr.manage'] },
] as const;

export function AdminPage() {
  const { me } = useSession();
  const tabs = TABS.filter((t) => t.perm.some((p) => hasPerm(me, p)));
  const [tab, setTab] = useState<string>(() => {
    try { const h = window.location.hash.slice(1); if (tabs.some((t) => t.key === h)) return h; } catch {}
    return tabs[0]?.key ?? '';
  });
  if (!tabs.length) return <Alert kind="warn">You do not have access to any admin areas.</Alert>;
  const choose = (k: string) => { setTab(k); try { history.replaceState(null, '', `#${k}`); } catch {} };
  return (
    <div className="stack">
      <h1>Admin and governance</h1>
      <div role="tablist" aria-label="Admin areas" className="tabs">
        {tabs.map((t) => (
          <button key={t.key} role="tab" id={`tab-${t.key}`} aria-selected={tab === t.key} aria-controls={`panel-${t.key}`} className={tab === t.key ? 'tab tab-active' : 'tab'} onClick={() => choose(t.key)}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'users' && <Users />}
        {tab === 'integrations' && <Integrations />}
        {tab === 'policies' && <Policies />}
        {tab === 'retention' && <Retention />}
        {tab === 'ai' && <AiRegister />}
        {tab === 'audit' && <Audit />}
        {tab === 'incidents' && <Incidents />}
        {tab === 'dsr' && <Dsr />}
      </div>
    </div>
  );
}

function Users() {
  const users = useApi<any[]>('/api/admin/users');
  const roles = useApi<any>('/api/admin/roles');
  const act = useAction();
  const [edit, setEdit] = useState<Record<string, string[]>>({});
  const [nu, setNu] = useState({ name: '', email: '', timezone: 'UTC', roles: [] as string[] });
  const roleKeys: any[] = roles.data?.roles ?? [];
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={users}>
        {(list) => (
          <table className="table">
            <thead><tr><th>Name</th><th>Time zone</th><th>Roles</th><th /></tr></thead>
            <tbody>
              {list.map((u) => {
                const current = edit[u.id] ?? u.roles;
                return (
                  <tr key={u.id}>
                    <td>{u.name} <DemoBadge show={u.is_demo} /><div className="small muted">{u.email}</div></td>
                    <td>{u.timezone}</td>
                    <td>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                        {roleKeys.map((r) => (
                          <label key={r.key} className="check small"><input type="checkbox" checked={current.includes(r.key)} onChange={(e) => setEdit({ ...edit, [u.id]: e.target.checked ? [...current, r.key] : current.filter((x: string) => x !== r.key) })} /> {r.name}</label>
                        ))}
                      </div>
                    </td>
                    <td>{edit[u.id] && <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/admin/users/${u.id}/roles`, { method: 'PUT', body: { roles: edit[u.id] } }); const { [u.id]: _, ...rest } = edit; setEdit(rest); users.reload(); }, 'Roles updated. The user must sign in again.')}>Save</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Async>
      <form className="card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/api/admin/users', { body: nu }); setNu({ name: '', email: '', timezone: 'UTC', roles: [] }); users.reload(); }, 'User added.'); }}>
        <h2>Add user</h2>
        <div className="grid grid-3">
          <Field id="nu-name" label="Name"><input id="nu-name" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} /></Field>
          <Field id="nu-email" label="Work email"><input id="nu-email" type="email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} /></Field>
          <Field id="nu-tz" label="Time zone (IANA)"><input id="nu-tz" value={nu.timezone} onChange={(e) => setNu({ ...nu, timezone: e.target.value })} /></Field>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>{roleKeys.map((r) => <label key={r.key} className="check"><input type="checkbox" checked={nu.roles.includes(r.key)} onChange={(e) => setNu({ ...nu, roles: e.target.checked ? [...nu.roles, r.key] : nu.roles.filter((x) => x !== r.key) })} /> {r.name}</label>)}</div>
        <button disabled={act.busy || !nu.roles.length}>Add user</button>
      </form>
      {roles.data && (
        <details className="card"><summary>What each role can do</summary>
          {roleKeys.map((r) => <div key={r.key} className="card-inner"><strong>{r.name}</strong><p className="small">{r.description}</p><p className="small mono">{r.permissions.join(', ')}</p></div>)}
        </details>
      )}
    </div>
  );
}

function Integrations() {
  const st = useApi<any>('/api/admin/integrations');
  return (
    <Async state={st}>
      {(d) => (
        <div className="stack">
          <Alert>Runtime adapters: AI <strong>{d.runtime.ai_provider}</strong> ({d.runtime.ai_model}), email <strong>{d.runtime.email}</strong>, calendar <strong>{d.runtime.calendar}</strong>, job boards <strong>{d.runtime.job_boards}</strong>. Adapters are chosen by environment variables; secrets are never stored in the database.</Alert>
          <table className="table">
            <thead><tr><th>Kind</th><th>Provider</th><th>Status</th><th>Secret env var</th></tr></thead>
            <tbody>{d.integrations.map((i: any) => <tr key={i.kind}><td>{i.kind}</td><td>{i.provider}</td><td>{i.status}</td><td>{i.secret_env_var ? `${i.secret_env_var} (${i.secret_present ? 'set' : 'not set'})` : '—'}</td></tr>)}</tbody>
          </table>
          <h2>Email outbox (last 50)</h2>
          {d.outbox.length === 0 ? <Empty title="No outbound email yet" /> : (
            <table className="table">
              <thead><tr><th>Subject</th><th>Provider</th><th>Status</th><th>Attempts</th><th>Created</th></tr></thead>
              <tbody>{d.outbox.map((o: any) => <tr key={o.id}><td>{o.subject}</td><td>{o.provider}</td><td>{o.status}{o.last_error && <div className="small text-err">{o.last_error}</div>}</td><td>{o.attempts}</td><td>{fmtDate(o.created_at)}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </Async>
  );
}

function Policies() {
  const jur = useApi<any[]>('/api/admin/jurisdictions');
  const notices = useApi<any[]>('/api/admin/notices');
  const { me } = useSession();
  const canEdit = hasPerm(me, 'admin.policies');
  const act = useAction();
  const [editing, setEditing] = useState<any>(null);
  const [nn, setNn] = useState({ kind: 'privacy', jurisdiction_code: 'DEFAULT', title: '', body: '' });
  return (
    <div className="stack">
      <Alert kind="warn">Policy values are configuration, not legal advice. Example policies are labelled and must be reviewed by qualified employment and privacy counsel before use.</Alert>
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={jur}>
        {(list) => (
          <table className="table">
            <thead><tr><th>Code</th><th>Settings</th><th>Version</th><th /></tr></thead>
            <tbody>{list.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.code}</strong><div className="small">{p.name}</div>{p.is_example && <span className="badge badge-warn">Example, needs counsel review</span>}</td>
                <td className="small">AI summaries {p.config.ai_summary_allowed ? 'allowed' : 'off'} · AI disclosure {p.config.ai_disclosure_required ? 'required' : 'optional'} · human-only option {p.config.candidate_can_request_human_only ? 'yes' : 'no'} · bias audit flag {p.config.bias_audit_required ? 'yes' : 'no'} · data requests {p.config.dsr_response_days} days{p.config.notes && <div className="muted">{p.config.notes}</div>}</td>
                <td>v{p.version} · {fmtDay(p.updated_at)}</td>
                <td>{canEdit && <button className="btn-small" onClick={() => setEditing({ code: p.code, name: p.name, config: { ...p.config } })}>Edit</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Async>
      {editing && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api(`/api/admin/jurisdictions/${editing.code}`, { method: 'PUT', body: { name: editing.name, config: editing.config } }); setEditing(null); jur.reload(); }, 'Policy saved as a new version.'); }}>
          <h2>Edit {editing.code}</h2>
          <Field id="jp-name" label="Name"><input id="jp-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
          {(['ai_summary_allowed', 'ai_disclosure_required', 'candidate_can_request_human_only', 'bias_audit_required'] as const).map((k) => (
            <label key={k} className="check"><input type="checkbox" checked={!!editing.config[k]} onChange={(e) => setEditing({ ...editing, config: { ...editing.config, [k]: e.target.checked } })} /> {k.replace(/_/g, ' ')}</label>
          ))}
          <Field id="jp-days" label="Data request response days"><input id="jp-days" type="number" value={editing.config.dsr_response_days} onChange={(e) => setEditing({ ...editing, config: { ...editing.config, dsr_response_days: Number(e.target.value) } })} /></Field>
          <Field id="jp-notes" label="Notes"><textarea id="jp-notes" rows={2} value={editing.config.notes ?? ''} onChange={(e) => setEditing({ ...editing, config: { ...editing.config, notes: e.target.value } })} /></Field>
          <div className="row"><button className="btn-primary" disabled={act.busy}>Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
        </form>
      )}
      <h2>Candidate notices</h2>
      <Async state={notices}>
        {(list) => (
          <div className="stack-sm">{list.map((n) => (
            <details key={n.id} className="card-inner"><summary>{n.kind} · {n.jurisdiction_code} · v{n.version} {n.active ? <span className="badge badge-ok">active</span> : <span className="badge">superseded</span>}: {n.title}</summary><p style={{ whiteSpace: 'pre-wrap' }} className="small">{n.body}</p></details>
          ))}</div>
        )}
      </Async>
      {canEdit && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/api/admin/notices', { body: nn }); setNn({ ...nn, title: '', body: '' }); notices.reload(); }, 'Notice published as a new version. Candidates see it from now on; earlier consents keep their version.'); }}>
          <h3>Publish a new notice version</h3>
          <div className="grid grid-2">
            <Field id="nn-kind" label="Kind"><select id="nn-kind" value={nn.kind} onChange={(e) => setNn({ ...nn, kind: e.target.value })}><option value="privacy">Privacy</option><option value="ai_disclosure">AI disclosure</option><option value="self_id">Self-identification</option><option value="accommodation">Adjustments</option></select></Field>
            <Field id="nn-jur" label="Jurisdiction code"><input id="nn-jur" value={nn.jurisdiction_code} onChange={(e) => setNn({ ...nn, jurisdiction_code: e.target.value })} /></Field>
          </div>
          <Field id="nn-title" label="Title"><input id="nn-title" value={nn.title} onChange={(e) => setNn({ ...nn, title: e.target.value })} /></Field>
          <Field id="nn-body" label="Text"><textarea id="nn-body" rows={6} value={nn.body} onChange={(e) => setNn({ ...nn, body: e.target.value })} /></Field>
          <button disabled={act.busy || nn.body.length < 20}>Publish</button>
        </form>
      )}
    </div>
  );
}

function Retention() {
  const st = useApi<any[]>('/api/admin/retention');
  const { me } = useSession();
  const act = useAction();
  const [edits, setEdits] = useState<Record<string, { retention_days: number; action: string }>>({});
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <p className="small muted">Retention runs daily. Applications on legal hold are skipped. Erasure removes personal data and pseudonymises audit entries while keeping the hash chain verifiable.</p>
      <Async state={st}>
        {(list) => (
          <table className="table">
            <thead><tr><th>Data</th><th>Jurisdiction</th><th>Days</th><th>Action</th><th /></tr></thead>
            <tbody>{list.map((r) => {
              const e = edits[r.id] ?? { retention_days: r.retention_days, action: r.action };
              return (
                <tr key={r.id}>
                  <td>{r.data_category.replace(/_/g, ' ')}</td><td>{r.jurisdiction_code ?? 'All'}</td>
                  <td><input aria-label={`Days for ${r.data_category}`} type="number" style={{ width: 90 }} disabled={!hasPerm(me, 'admin.policies')} value={e.retention_days} onChange={(x) => setEdits({ ...edits, [r.id]: { ...e, retention_days: Number(x.target.value) } })} /></td>
                  <td><select aria-label={`Action for ${r.data_category}`} disabled={!hasPerm(me, 'admin.policies')} value={e.action} onChange={(x) => setEdits({ ...edits, [r.id]: { ...e, action: x.target.value } })}><option value="delete">Delete</option><option value="anonymize">Anonymise</option></select></td>
                  <td>{edits[r.id] && <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/admin/retention/${r.id}`, { method: 'PUT', body: e }); st.reload(); }, 'Saved.')}>Save</button>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </Async>
      {hasPerm(me, 'admin.policies') && <button disabled={act.busy} onClick={() => act.run(async () => { const r = await api<any>('/api/admin/retention/sweep', { body: {} }); act.setNotice(`Sweep finished: ${r.erased} candidate record(s) erased, ${r.aiCleared} AI output(s) cleared.`); })}>Run retention sweep now</button>}
    </div>
  );
}

function AiRegister() {
  const st = useApi<any>('/api/admin/ai-register');
  const outputs = useApi<any[]>('/api/admin/ai-outputs');
  const evals = useApi<any[]>('/api/admin/evaluations');
  const { me } = useSession();
  const act = useAction();
  const [report, setReport] = useState<any>(null);
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={st}>
        {(d) => (
          <>
            <Alert>Secondary use of candidate data (e.g. model training): environment {d.secondary_use.env ? 'allows' : 'blocks'}, organisation setting {d.secondary_use.org ? 'on' : 'off'}. Both must be on for any secondary use.</Alert>
            <h2>Use cases</h2>
            <table className="table">
              <thead><tr><th>Use case</th><th>Purpose and limits</th><th>Status</th><th>Usage</th></tr></thead>
              <tbody>{d.useCases.map((u: any) => {
                const s = d.stats.find((x: any) => x.use_case_key === u.key);
                return (
                  <tr key={u.key}>
                    <td><strong>{u.name}</strong><div className="small mono">{u.key}</div><div className="small">Candidate impact: {u.candidate_impact}</div></td>
                    <td className="small">{u.purpose}{u.prohibited_uses?.length > 0 && <div className="muted">Not used for: {u.prohibited_uses.join('; ')}</div>}{u.human_oversight && <div className="muted">Oversight: {u.human_oversight}</div>}</td>
                    <td><span className="badge">{u.status}</span><div className="small muted">Reviewed {fmtDay(u.last_reviewed_at)}</div>
                      {hasPerm(me, 'admin.ai_register') && (
                        <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/admin/ai-register/${u.key}/review`, { body: { status: u.status === 'active' ? 'paused' : 'active', note: 'Status changed from admin console' } }); st.reload(); }, 'Updated.')}>{u.status === 'active' ? 'Pause' : 'Activate'}</button>
                      )}
                    </td>
                    <td className="small">{s ? `${s.total} calls · ${s.valid} valid · ${s.fallback} fallback · reviewed: ${s.accepted} accepted / ${s.edited} edited / ${s.rejected} rejected · ${s.pending} pending · ${s.injection} with injection flags · ~${s.avg_latency_ms ?? 0} ms` : 'No calls'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            <h2>Model versions</h2>
            <table className="table"><thead><tr><th>Provider</th><th>Model</th><th>Status</th><th>Notes</th></tr></thead>
              <tbody>{d.models.map((m: any) => <tr key={m.id}><td>{m.provider}</td><td className="mono">{m.model}</td><td>{m.status}</td><td className="small">{m.notes}</td></tr>)}</tbody></table>
            <h2>Prompt versions</h2>
            {d.prompts.map((p: any) => <details key={p.key} className="card-inner"><summary><span className="mono">{p.key}</span> v{p.version} · agent {p.agent} · sha256 <span className="mono">{p.sha256.slice(0, 12)}…</span></summary><pre className="json">{p.text}</pre></details>)}
          </>
        )}
      </Async>
      <h2>Recent AI outputs</h2>
      <Async state={outputs}>
        {(rows) => (
          <table className="table">
            <thead><tr><th>When</th><th>Agent</th><th>Status</th><th>Model / prompt / policy</th><th>Review</th><th>Flags</th></tr></thead>
            <tbody>{rows.slice(0, 50).map((o) => (
              <tr key={o.id}>
                <td>{fmtDate(o.created_at)}</td><td>{o.agent}</td><td>{o.status}{o.validation?.errors?.length > 0 && <div className="small text-err">{o.validation.errors.join('; ')}</div>}</td>
                <td className="small">{o.provider}/{o.model} · {o.prompt_key} v{o.prompt_version} · {o.policy_code} v{o.policy_version} · {o.latency_ms} ms</td>
                <td>{o.disposition}</td>
                <td className="small">{o.injection_flags?.length ? `${o.injection_flags.length} injection` : ''}{o.redactions?.length ? ` · ${o.redactions.length} redactions` : ''}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Async>
      <h2>Evaluation runs</h2>
      <Async state={evals}>
        {(rows) => rows.length === 0 ? <Empty title="No evaluation runs recorded"><p className="small">Run <span className="mono">npm run eval</span> and re-seed, or import the report.</p></Empty> : (
          <div className="stack-sm">{rows.map((r) => (
            <details key={r.id} className="card-inner"><summary>{fmtDate(r.finished_at)} · {r.suite} · {r.provider}/{r.model} · <strong>{r.passed}/{r.total} passed</strong>{r.failed ? `, ${r.failed} failed` : ''}</summary>
              <ul className="small">{(r.results ?? []).map((x: any, i: number) => <li key={i}>{x.pass ? '✓' : '✗'} [{x.category}] {x.name}{x.detail ? `: ${x.detail}` : ''}</li>)}</ul>
            </details>
          ))}</div>
        )}
      </Async>
      {hasPerm(me, 'audit.read') && (
        <section className="card">
          <h2>Governance summary <AiLabel /></h2>
          <p className="small muted">A drafted summary of governance facts for a compliance reviewer. It never states that the organisation is legally compliant.</p>
          <button disabled={act.busy} onClick={() => act.run(async () => setReport(await api('/api/admin/compliance-report', { body: {} })))}>Generate summary</button>
          {report && (
            <div className="stack-sm">
              <p className="small">Audit chain: {report.facts.chain.ok ? 'verified' : 'BROKEN'} · open incidents {report.facts.openIncidents} · overdue data requests {report.facts.overdueDsr} · pending AI reviews {report.facts.disp.pending}</p>
              {report.report.output ? (
                <>
                  <ul>{report.report.output.findings.map((f: any, i: number) => <li key={i}><span className="badge">{f.severity}</span> <strong>{f.area}:</strong> {f.finding}</li>)}</ul>
                  {report.report.output.open_actions.length > 0 && <><h3>Open actions</h3><ul>{report.report.output.open_actions.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></>}
                </>
              ) : <Alert kind="warn">The summary was not usable ({report.report.status}). The facts above are computed directly.</Alert>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Audit() {
  const [filter, setFilter] = useState({ action: '', entity: '' });
  const [applied, setApplied] = useState(filter);
  const qs = new URLSearchParams({ ...(applied.action && { action: applied.action }), ...(applied.entity && { entity: applied.entity }), limit: '200' }).toString();
  const st = useApi<any[]>(`/api/admin/audit?${qs}`, [qs]);
  const act = useAction();
  const [verify, setVerify] = useState<any>(null);
  const { me } = useSession();
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <div className="row">
        <button disabled={act.busy} onClick={() => act.run(async () => setVerify(await api('/api/admin/audit/verify')))}>Verify hash chain</button>
        {hasPerm(me, 'audit.export') && <a className="btn" href="/api/admin/audit/export" download>Export audit package (JSON)</a>}
      </div>
      {verify && (verify.ok ? <Alert kind="ok">Chain intact: {verify.count} events verified ({verify.redacted} pseudonymised after erasure).</Alert> : <Alert kind="err">Chain broken at event {verify.firstBrokenSeq}: {verify.problem}</Alert>)}
      <form className="row" onSubmit={(e) => { e.preventDefault(); setApplied(filter); }}>
        <Field id="af-action" label="Action starts with"><input id="af-action" value={filter.action} onChange={(e) => setFilter({ ...filter, action: e.target.value })} placeholder="e.g. decision" /></Field>
        <Field id="af-entity" label="Entity id"><input id="af-entity" value={filter.entity} onChange={(e) => setFilter({ ...filter, entity: e.target.value })} /></Field>
        <button>Filter</button>
      </form>
      <Async state={st}>
        {(rows) => (
          <table className="table">
            <thead><tr><th>#</th><th>When</th><th>Action</th><th>Actor</th><th>Entity</th><th>Data</th></tr></thead>
            <tbody>{rows.map((e) => (
              <tr key={e.seq}><td>{e.seq}</td><td>{fmtDate(e.created_at)}</td><td className="mono">{e.action}</td><td>{e.actor ?? e.actor_type}</td>
                <td className="small">{e.entity_type}<div className="mono">{e.entity_id?.slice(0, 8)}</div></td>
                <td className="small">{e.redacted_at ? <em>pseudonymised</em> : <code>{JSON.stringify(e.data).slice(0, 160)}</code>}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Async>
    </div>
  );
}

function Incidents() {
  const st = useApi<any[]>('/api/admin/incidents');
  const { me } = useSession();
  const act = useAction();
  const [f, setF] = useState({ title: '', severity: 'medium', description: '' });
  const [res, setRes] = useState<Record<string, string>>({});
  const can = hasPerm(me, 'incident.manage');
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={st}>
        {(rows) => rows.length === 0 ? <Empty title="No incidents" /> : (
          <div className="stack-sm">{rows.map((i) => (
            <article key={i.id} className="card-inner">
              <div className="row" style={{ justifyContent: 'space-between' }}><strong>{i.title}</strong><span><span className="badge">{i.severity}</span> <span className="badge">{i.status}</span></span></div>
              <p className="small">{i.description}</p>
              <p className="small muted">Reported by {i.reporter ?? 'system'} · {fmtDate(i.created_at)}{i.ai_output_id ? ` · AI output ${i.ai_output_id.slice(0, 8)}` : ''}</p>
              {i.resolution && <p className="small"><strong>Resolution:</strong> {i.resolution}</p>}
              {can && i.status !== 'resolved' && (
                <div className="row"><input aria-label="Resolution" value={res[i.id] ?? ''} onChange={(e) => setRes({ ...res, [i.id]: e.target.value })} placeholder="Resolution" />
                  <button className="btn-small" disabled={act.busy || (res[i.id] ?? '').length < 10} onClick={() => act.run(async () => { await api(`/api/admin/incidents/${i.id}/resolve`, { body: { resolution: res[i.id] } }); st.reload(); }, 'Resolved.')}>Resolve</button></div>
              )}
            </article>
          ))}</div>
        )}
      </Async>
      {can && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/api/admin/incidents', { body: f }); setF({ title: '', severity: 'medium', description: '' }); st.reload(); }, 'Incident recorded.'); }}>
          <h2>Report an incident</h2>
          <div className="grid grid-2">
            <Field id="in-title" label="Title"><input id="in-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field id="in-sev" label="Severity"><select id="in-sev" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option>low</option><option>medium</option><option>high</option><option>critical</option></select></Field>
          </div>
          <Field id="in-desc" label="What happened"><textarea id="in-desc" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <button disabled={act.busy}>Record incident</button>
        </form>
      )}
    </div>
  );
}

function Dsr() {
  const st = useApi<any[]>('/api/admin/dsr');
  const act = useAction();
  const [notes, setNotes] = useState<Record<string, string>>({});
  return (
    <div className="stack">
      <ActionFeedback error={act.error} notice={act.notice} />
      <p className="small muted">Completing a deletion request erases the candidate’s personal data (unless on legal hold) and pseudonymises audit entries. Completing an export produces a JSON copy for secure delivery.</p>
      <Async state={st}>
        {(rows) => rows.length === 0 ? <Empty title="No requests" /> : (
          <table className="table">
            <thead><tr><th>Candidate</th><th>Type</th><th>Status</th><th>Due</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td>{r.candidate}<div className="small muted">via {r.requested_via} · {fmtDay(r.created_at)}</div>{r.details && <div className="small">{r.details}</div>}</td>
                <td>{r.type}</td>
                <td>{r.status}{r.overdue && <span className="badge badge-err">Overdue</span>}</td>
                <td>{fmtDay(r.due_at)}</td>
                <td>{['received', 'in_progress'].includes(r.status) && (
                  <div className="stack-sm">
                    <input aria-label="Note" placeholder="Note (required)" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                    <div className="row">
                      <button className="btn-small" disabled={act.busy || (notes[r.id] ?? '').length < 5} onClick={() => act.run(async () => { await api(`/api/admin/dsr/${r.id}/process`, { body: { action: 'complete', note: notes[r.id] } }); st.reload(); }, 'Request completed.')}>Complete</button>
                      <button className="btn-small" disabled={act.busy || (notes[r.id] ?? '').length < 5} onClick={() => act.run(async () => { await api(`/api/admin/dsr/${r.id}/process`, { body: { action: 'reject', note: notes[r.id] } }); st.reload(); }, 'Request rejected with note.')}>Reject</button>
                    </div>
                  </div>
                )}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Async>
    </div>
  );
}
