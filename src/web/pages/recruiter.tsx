import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate, fmtDay } from '../lib/api';
import { ActionFeedback, AiLabel, Alert, Async, DemoBadge, Empty, Field, StageBadge } from '../components/ui';
import { useSession, hasPerm } from '../lib/session';

const PIPELINE_STAGES = ['applied', 'screening', 'interviewing', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
const STAGE_TITLE: Record<string, string> = { applied: 'New', screening: 'Screening', interviewing: 'Interviewing', offer: 'Offer', hired: 'Hired', rejected: 'Not progressing', withdrawn: 'Withdrawn' };

export function TaskList({ compact }: { compact?: boolean }) {
  const tasks = useApi<any[]>('/api/me/tasks');
  const act = useAction();
  return (
    <section className="card" aria-labelledby="tasks-h">
      <h2 id="tasks-h">My tasks</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={tasks}>
        {(list) => list.length === 0 ? <Empty title="No open tasks"><p className="small">You are all caught up.</p></Empty> : (
          <table className="table">
            <caption className="sr-only">Open tasks, highest priority first</caption>
            <thead><tr><th>Task</th><th>Role</th><th>Due</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {list.slice(0, compact ? 8 : 200).map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.priority === 'high' && <span className="badge badge-warn">High</span>}{' '}
                    {t.application_id ? <Link to={`/applications/${t.application_id}`}>{t.title}</Link> : t.title}
                    <div className="small muted">{t.type.replace(/_/g, ' ')}</div>
                  </td>
                  <td>{t.job_title ?? '—'}</td>
                  <td className={t.due_at && new Date(t.due_at) < new Date() ? 'text-err' : ''}>{fmtDate(t.due_at)}</td>
                  <td><button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/tasks/${t.id}/complete`, { body: {} }); tasks.reload(); }, 'Task completed.')}>Mark done</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Async>
    </section>
  );
}

function NewRequisition({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const people = useApi<any[]>(open ? '/api/interviewers' : null, [open]);
  const act = useAction();
  const [f, setF] = useState({ title: '', department: '', location: '', remote_policy: 'hybrid', jurisdiction_code: 'DEFAULT', hiring_manager_id: '', salary_range: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (!open) return <button onClick={() => setOpen(true)}>New requisition</button>;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/api/requisitions', { body: { ...f, salary_range: f.salary_range || undefined } }); setOpen(false); onCreated(); }, 'Requisition created. The hiring manager can now draft the description.'); }}>
      <h2>New requisition</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      <div className="grid grid-2">
        <Field id="nr-title" label="Job title"><input id="nr-title" required value={f.title} onChange={set('title')} /></Field>
        <Field id="nr-dept" label="Team"><input id="nr-dept" required value={f.department} onChange={set('department')} /></Field>
        <Field id="nr-loc" label="Location"><input id="nr-loc" required value={f.location} onChange={set('location')} /></Field>
        <Field id="nr-remote" label="Work arrangement">
          <select id="nr-remote" value={f.remote_policy} onChange={set('remote_policy')}><option value="onsite">On-site</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></select>
        </Field>
        <Field id="nr-jur" label="Jurisdiction policy code" hint="Set by your admin (e.g. DEFAULT, US-NY-NYC, EU-GDPR)"><input id="nr-jur" required value={f.jurisdiction_code} onChange={set('jurisdiction_code')} /></Field>
        <Field id="nr-hm" label="Hiring manager">
          <select id="nr-hm" required value={f.hiring_manager_id} onChange={set('hiring_manager_id')}>
            <option value="">Choose…</option>
            {people.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Field>
        <Field id="nr-pay" label="Pay range (shown publicly)"><input id="nr-pay" value={f.salary_range} onChange={set('salary_range')} /></Field>
      </div>
      <div className="row"><button className="btn-primary" disabled={act.busy}>Create</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  );
}

export function RequisitionTable({ linkTo }: { linkTo: (id: string) => string }) {
  const reqs = useApi<any[]>('/api/requisitions');
  const { me } = useSession();
  return (
    <section className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>Requisitions</h2>
        {hasPerm(me, 'req.write') && <NewRequisition onCreated={reqs.reload} />}
      </div>
      <Async state={reqs}>
        {(list) => list.length === 0 ? <Empty title="No requisitions yet" /> : (
          <table className="table">
            <thead><tr><th>Role</th><th>Status</th><th>Description</th><th>Active</th><th>Hiring manager</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td><Link to={linkTo(r.id)}>{r.title}</Link> <DemoBadge show={r.is_demo} /><div className="small muted">{r.department} · {r.location} · {r.jurisdiction_code}</div></td>
                  <td><span className={`badge ${r.status === 'open' ? 'badge-ok' : ''}`}>{r.status}</span></td>
                  <td>{r.description_status === 'approved' ? 'Approved' : r.description_status === 'draft' ? 'Draft, awaiting approval' : 'Not started'}</td>
                  <td>{r.active_applications}</td>
                  <td>{r.hiring_manager ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Async>
    </section>
  );
}

export function RecruiterHome() {
  const { me } = useSession();
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Recruiting</h1>
        <nav className="row" aria-label="Recruiting tools">
          {hasPerm(me, 'sourcing.search') && <Link to="/recruiter/sourcing">Sourcing</Link>}
          {hasPerm(me, 'accommodation.manage') && <Link to="/recruiter/accommodations">Adjustment requests</Link>}
        </nav>
      </div>
      <TaskList compact />
      <RequisitionTable linkTo={(id) => `/recruiter/req/${id}`} />
    </div>
  );
}

export function PipelinePage() {
  const { id } = useParams();
  const p = useApi<any>(`/api/requisitions/${id}/pipeline`, [id]);
  const [filter, setFilter] = useState('');
  return (
    <Async state={p}>
      {(d) => {
        const cards = d.cards.filter((c: any) => !filter || c.name?.toLowerCase().includes(filter.toLowerCase()));
        return (
          <div className="stack">
            <p><Link to="/recruiter">← Recruiting</Link></p>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h1>{d.requisition.title}</h1>
              <div className="row">
                <Link to={`/manager/req/${d.requisition.id}`}>Description, scorecard and plan</Link>
                <Link to={`/analytics?requisition=${d.requisition.id}`}>Analytics</Link>
              </div>
            </div>
            <p className="small muted">Moving a candidate between stages is done from their profile, with a recorded reason and evidence. There is no drag-to-reject.</p>
            <Field id="pf" label="Filter by name"><input id="pf" value={filter} onChange={(e) => setFilter(e.target.value)} /></Field>
            <div className="kanban" role="list" aria-label="Pipeline stages">
              {PIPELINE_STAGES.map((st) => {
                const col = cards.filter((c: any) => c.stage === st);
                return (
                  <section key={st} className="kanban-col" role="listitem" aria-labelledby={`col-${st}`}>
                    <h2 id={`col-${st}`} className="kanban-title">{STAGE_TITLE[st]} <span className="muted">({col.length})</span></h2>
                    {col.length === 0 ? <p className="small muted">None</p> : col.map((c: any) => (
                      <Link key={c.id} to={`/applications/${c.id}`} className="kanban-card">
                        <strong>{c.name ?? 'Candidate'}</strong>
                        <div className="small muted">{c.source} · {c.days_in_stage}d in stage</div>
                        <div className="small">{c.next_action}</div>
                        <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                          {c.sla_breach && <span className="badge badge-err">Response overdue</span>}
                          {c.flags.possible_duplicate && <span className="badge badge-warn">Possible duplicate</span>}
                          {c.flags.human_review_only && <span className="badge">Human review only</span>}
                          {c.flags.messages_pending > 0 && <span className="badge badge-info">{c.flags.messages_pending} message(s) to approve</span>}
                          {c.interviews_scheduled > 0 && <span className="badge">{c.interviews_scheduled} interview(s)</span>}
                          {c.feedback_submitted > 0 && <span className="badge">{c.feedback_submitted} feedback</span>}
                          <DemoBadge show={c.flags.demo} />
                        </div>
                      </Link>
                    ))}
                  </section>
                );
              })}
            </div>
          </div>
        );
      }}
    </Async>
  );
}

export function SourcingPage() {
  const reqs = useApi<any[]>('/api/requisitions');
  const [reqId, setReqId] = useState('');
  const search = useApi<any>(reqId ? `/api/sourcing/${reqId}/search` : null, [reqId]);
  const drafts = useApi<any[]>('/api/sourcing/drafts');
  const act = useAction();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const { me } = useSession();
  return (
    <div className="stack">
      <p><Link to="/recruiter">← Recruiting</Link></p>
      <h1>Sourcing</h1>
      <Alert>Searches only approved sources. People who opted out or reached the contact limit are excluded automatically. Nobody is contacted without a person approving the message.</Alert>
      <ActionFeedback error={act.error} notice={act.notice} />
      <Field id="src-req" label="Role">
        <select id="src-req" value={reqId} onChange={(e) => setReqId(e.target.value)}>
          <option value="">Choose a role…</option>
          {reqs.data?.filter((r) => r.status === 'open').map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
        </select>
      </Field>
      {reqId && (
        <Async state={search}>
          {(d) => (
            <section className="card">
              <h2>Matches on scorecard keywords</h2>
              <p className="small muted">Keywords: {d.keywords.join(', ') || 'none'} · Excluded: {d.excluded.opted_out} opted out, {d.excluded.unapproved_source} unapproved source, {d.excluded.contact_limit} at contact limit</p>
              {d.results.length === 0 ? <Empty title="No matching prospects" /> : (
                <table className="table">
                  <thead><tr><th>Headline</th><th>Matched keywords</th><th>Source</th><th /></tr></thead>
                  <tbody>
                    {d.results.map((p: any) => (
                      <tr key={p.id}>
                        <td>{p.headline} <DemoBadge show={p.is_demo} /><div className="small muted">{p.location}</div></td>
                        <td>{p.matched_keywords.join(', ')}</td>
                        <td>{p.source_key}</td>
                        <td><button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => {
                          const r = await api<any>('/api/sourcing/drafts', { body: { requisition_id: reqId, prospect_id: p.id } });
                          drafts.reload();
                          if (!r.draftId) throw new Error(`The AI draft was not usable (${r.result.validation.errors.join('; ') || r.result.status}). Write the message yourself.`);
                        }, 'Draft created for review below.')}>Draft outreach</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}
        </Async>
      )}
      <section className="card">
        <h2>Outreach drafts</h2>
        <Async state={drafts}>
          {(list) => list.length === 0 ? <Empty title="No drafts" /> : (
            <div className="stack">
              {list.map((d) => (
                <article key={d.id} className="card-inner">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{d.subject}</strong>
                    <span>{d.ai_output_id && <AiLabel />} <span className="badge">{d.status.replace(/_/g, ' ')}</span></span>
                  </div>
                  <p className="small muted">{d.job_title} · to: {d.headline}</p>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{d.body}</p>
                  {d.status === 'pending_approval' && hasPerm(me, 'outreach.approve') && (
                    <div className="stack-sm">
                      <Field id={`r-${d.id}`} label="Reason for contacting (recorded)"><input id={`r-${d.id}`} value={reasons[d.id] ?? ''} onChange={(e) => setReasons({ ...reasons, [d.id]: e.target.value })} /></Field>
                      <div className="row">
                        <button className="btn-primary" disabled={act.busy || (reasons[d.id] ?? '').length < 10} onClick={() => act.run(async () => { await api(`/api/sourcing/drafts/${d.id}/approve`, { body: { reason: reasons[d.id] } }); drafts.reload(); }, 'Approved and sent.')}>Approve and send</button>
                        <button disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/sourcing/drafts/${d.id}/reject`, { body: {} }); drafts.reload(); }, 'Draft rejected.')}>Reject</button>
                      </div>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </Async>
      </section>
    </div>
  );
}

export function AccommodationsPage() {
  const list = useApi<any[]>('/api/accommodations');
  const act = useAction();
  const [res, setRes] = useState<Record<string, string>>({});
  return (
    <div className="stack">
      <p><Link to="/recruiter">← Recruiting</Link></p>
      <h1>Adjustment requests</h1>
      <Alert kind="warn">Restricted. Details here are visible only to people with the adjustment-management permission and are never shared with reviewers, interviewers, or AI features. Every view is logged.</Alert>
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={list}>
        {(rows) => rows.length === 0 ? <Empty title="No requests" /> : (
          <div className="stack">
            {rows.map((r) => (
              <article key={r.id} className="card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{r.candidate} · {r.job_title}</strong>
                  <span className={`badge ${r.status === 'resolved' ? 'badge-ok' : 'badge-warn'}`}>{r.status}</span>
                </div>
                <p className="small muted">Requested {fmtDay(r.created_at)}</p>
                <p style={{ whiteSpace: 'pre-wrap' }}>{r.details}</p>
                {r.status !== 'resolved' && (
                  <form onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api(`/api/accommodations/${r.id}/resolve`, { body: { resolution: res[r.id] } }); list.reload(); }, 'Marked resolved.'); }}>
                    <Field id={`res-${r.id}`} label="What was arranged"><textarea id={`res-${r.id}`} rows={2} value={res[r.id] ?? ''} onChange={(e) => setRes({ ...res, [r.id]: e.target.value })} /></Field>
                    <button disabled={act.busy || (res[r.id] ?? '').length < 5}>Mark resolved</button>
                  </form>
                )}
              </article>
            ))}
          </div>
        )}
      </Async>
    </div>
  );
}

export { StageBadge };
