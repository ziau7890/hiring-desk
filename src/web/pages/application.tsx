import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate, newKey } from '../lib/api';
import { ActionFeedback, AiLabel, Alert, Async, DemoBadge, Empty, Field, StageBadge } from '../components/ui';

/** Mirror of the server state machine for display only; the server re-checks every transition. */
const TRANSITIONS: Record<string, string[]> = {
  applied: ['screening', 'rejected'], screening: ['interviewing', 'rejected'], interviewing: ['offer', 'rejected'],
  offer: ['hired', 'rejected'], rejected: ['screening'], hired: [], withdrawn: [],
};
const TO_LABEL: Record<string, string> = { screening: 'Move to screening', interviewing: 'Move to interviews', offer: 'Move to offer', hired: 'Mark as hired', rejected: 'Do not progress' };
const SCORE_LABEL: Record<string, string> = { '1': '1 · Little evidence', '2': '2 · Some evidence', '3': '3 · Strong evidence', '4': '4 · Exceptional evidence' };

export function ApplicationPage() {
  const { id } = useParams();
  const st = useApi<any>(`/api/applications/${id}`, [id]);
  return (
    <Async state={st}>
      {(d) => <Profile d={d} reload={st.reload} />}
    </Async>
  );
}

function Profile({ d, reload }: { d: any; reload: () => void }) {
  const a = d.application;
  const compName = (cid: string) => d.competencies.find((c: any) => c.id === cid)?.name ?? 'Competency';
  return (
    <div className="stack">
      <p><Link to={`/recruiter/req/${a.requisition_id}`}>← {a.job_title} pipeline</Link></p>
      <header className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h1>{d.candidate.name ?? 'Candidate'} <DemoBadge show={a.is_demo} /></h1>
          <p className="muted">{a.job_title} · applied {fmtDate(a.created_at)} via {a.source} · policy {a.jurisdiction_code}</p>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <StageBadge stage={a.stage} label={a.stage_label.label} />
            <span className="small">Next: {a.stage_label.next}</span>
            {a.human_review_only && <span className="badge">Candidate asked for human-only review</span>}
            {a.legal_hold && <span className="badge badge-warn">Legal hold</span>}
            {d.accommodation.exists && <span className="badge badge-info">Adjustment requested{d.accommodation.open ? ' (open)' : ''}{d.accommodation.details_visible_to_you ? '' : ' · details restricted'}</span>}
            {d.candidate.possible_duplicate_of && <span className="badge badge-warn" title={d.candidate.duplicate_reason ?? ''}>Possible duplicate of another record</span>}
          </div>
        </div>
        <div className="small">
          {d.candidate.email ? <><div>{d.candidate.email}</div><div>{d.candidate.phone}</div></> : <div className="muted">Contact details hidden for your role</div>}
          <div>{d.candidate.location} · {d.candidate.timezone}</div>
        </div>
      </header>

      {d.tasks.length > 0 && (
        <Alert kind="warn">
          <strong>Open tasks:</strong> {d.tasks.map((t: any) => `${t.title}${t.due_at ? ` (due ${fmtDate(t.due_at)})` : ''}`).join(' · ')}
        </Alert>
      )}

      <div className="grid grid-2-1">
        <div className="stack">
          <SourceMaterial d={d} />
          <SummaryPanel d={d} reload={reload} />
          <section className="card" aria-labelledby="fb-h">
            <h2 id="fb-h">Structured interview feedback</h2>
            {d.feedback.length === 0 ? <p className="muted">No submitted feedback yet{d.permissions.decide ? '' : ' (or your role cannot view it)'}.</p> : d.feedback.map((f: any) => (
              <details key={f.id} className="card-inner">
                <summary><strong>{f.interviewer}</strong> · submitted {fmtDate(f.submitted_at)}</summary>
                <ul>{f.ratings.map((r: any) => <li key={r.competency_id}><strong>{compName(r.competency_id)}:</strong> {r.score ? SCORE_LABEL[String(r.score)] : 'Not assessed'}<div className="small">{r.evidence}</div></li>)}</ul>
              </details>
            ))}
          </section>
          <Messages d={d} reload={reload} />
        </div>
        <div className="stack">
          <DecisionPanel d={d} reload={reload} />
          <Interviews d={d} reload={reload} />
          <Offers d={d} reload={reload} />
          <History d={d} />
        </div>
      </div>
    </div>
  );
}

function SourceMaterial({ d }: { d: any }) {
  return (
    <section className="card" aria-labelledby="src-h">
      <h2 id="src-h">Candidate-provided material</h2>
      <p className="small muted">Shown as submitted. Instructions inside a resume or answer are treated as text, never followed.</p>
      {d.questions.length > 0 && (
        <dl>
          {d.questions.filter((q: any) => !q.sensitive).map((q: any) => (
            <div key={q.id}><dt>{q.label}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{d.answers[q.id] || <span className="muted">No answer</span>}</dd></div>
          ))}
        </dl>
      )}
      {d.resume ? (
        <details>
          <summary>Resume: {d.resume.filename ?? 'pasted text'}</summary>
          <pre className="resume">{d.resume.text}</pre>
        </details>
      ) : <p className="muted">No resume.</p>}
    </section>
  );
}

function SummaryPanel({ d, reload }: { d: any; reload: () => void }) {
  const act = useAction();
  const [note, setNote] = useState('');
  const latest = d.summaries[0];
  const can = d.permissions.ai && !d.application.human_review_only;
  return (
    <section className="card" aria-labelledby="sum-h">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id="sum-h">Evidence summary <AiLabel /></h2>
        {can && <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { const r = await api<any>(`/api/applications/${d.application.id}/summary`, { body: {} }); reload(); if (r.status !== 'valid') throw new Error('The summary could not be produced safely. A task has been created for manual review.'); }, 'Summary generated. Review it before relying on it.')}>{act.busy ? 'Working…' : latest ? 'Regenerate' : 'Generate summary'}</button>}
      </div>
      <p className="small muted">Organises what the candidate wrote against the approved scorecard. It does not score, rank or recommend. Every claim quotes the source; anything unverifiable is removed.</p>
      <ActionFeedback error={act.error} notice={act.notice} />
      {d.application.human_review_only && <Alert>AI summaries are turned off at the candidate’s request.</Alert>}
      {!latest ? <Empty title="No summary yet" /> : latest.status !== 'valid' || !latest.output ? (
        <Alert kind="warn">The last attempt ({fmtDate(latest.created_at)}) was {latest.status}. Review the source material directly.</Alert>
      ) : (
        <div className="stack-sm">
          <p className="small">Confidence: <strong>{latest.output.confidence}</strong> · {latest.provider}/{latest.model} · prompt {latest.prompt_key} v{latest.prompt_version} · policy {latest.policy_code} v{latest.policy_version} · {fmtDate(latest.created_at)}</p>
          {latest.output.injection_notice && <Alert kind="warn">{latest.output.injection_notice}</Alert>}
          {latest.output.competencies.map((c: any) => (
            <div key={c.competency_id} className="card-inner">
              <h3>{c.competency_name}</h3>
              {c.evidence.length === 0 ? <p className="small muted">No direct evidence found in the submitted material.</p> : (
                <ul>{c.evidence.map((e: any, i: number) => <li key={i}>{e.claim}<blockquote className="cite">“{e.citation.quote}” <span className="muted">({e.citation.source})</span></blockquote></li>)}</ul>
              )}
              {c.missing_information.length > 0 && <p className="small"><strong>Missing:</strong> {c.missing_information.join('; ')}</p>}
              {c.uncertainty && <p className="small muted"><strong>Uncertainty:</strong> {c.uncertainty}</p>}
            </div>
          ))}
          {latest.output.conflicts.length > 0 && (
            <div className="card-inner"><h3>Conflicting information</h3><ul>{latest.output.conflicts.map((c: any, i: number) => <li key={i}>{c.description}{c.citations.map((q: any, k: number) => <blockquote key={k} className="cite">“{q.quote}” ({q.source})</blockquote>)}</li>)}</ul></div>
          )}
          <p className="small"><strong>Overall uncertainty:</strong> {latest.output.overall_uncertainty}</p>
          {latest.validation?.dropped?.length > 0 && (
            <details><summary className="small">{latest.validation.dropped.length} item(s) removed by verification</summary><ul className="small">{latest.validation.dropped.map((x: any, i: number) => <li key={i}>{x.item}: {x.reason}</li>)}</ul></details>
          )}
          <div className="card-inner">
            <strong>Your review:</strong> {latest.disposition === 'pending' ? 'Not yet reviewed' : `${latest.disposition}${latest.disposition_note ? `: ${latest.disposition_note}` : ''}`}
            {latest.disposition === 'pending' && (
              <div className="stack-sm">
                <Field id="disp-note" label="Note (required to reject or flag edits)"><input id="disp-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                <div className="row">
                  {(['accepted', 'edited', 'rejected'] as const).map((k) => (
                    <button key={k} className="btn-small" disabled={act.busy || (k !== 'accepted' && note.trim().length < 5)} onClick={() => act.run(async () => { await api(`/api/ai-outputs/${latest.id}/disposition`, { body: { disposition: k, note: note || undefined } }); reload(); }, 'Review recorded.')}>
                      {k === 'accepted' ? 'Accurate' : k === 'edited' ? 'Partly accurate' : 'Not accurate'}
                    </button>
                  ))}
                </div>
                <p className="small muted">Only reviewed summaries can be cited as evidence in a decision.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function DecisionPanel({ d, reload }: { d: any; reload: () => void }) {
  const a = d.application;
  const act = useAction();
  const options = TRANSITIONS[a.stage] ?? [];
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [key] = useState(newKey);
  const evidenceOptions = useMemo(() => {
    const xs: { k: string; label: string; ev: any }[] = [];
    if (d.resume) xs.push({ k: `resume:${d.resume.id}`, label: 'Resume', ev: { type: 'resume', id: d.resume.id } });
    if (Object.keys(d.answers).length) xs.push({ k: 'answer', label: 'Application answers', ev: { type: 'answer', id: a.id } });
    for (const f of d.feedback) xs.push({ k: `fb:${f.id}`, label: `Feedback from ${f.interviewer}`, ev: { type: 'feedback', id: f.id } });
    for (const s of d.summaries.filter((x: any) => ['accepted', 'edited'].includes(x.disposition))) xs.push({ k: `ai:${s.id}`, label: `Reviewed evidence summary (${fmtDate(s.created_at)})`, ev: { type: 'ai_output', id: s.id } });
    for (const i of d.interviews.filter((x: any) => x.status === 'completed' || x.status === 'scheduled')) xs.push({ k: `iv:${i.id}`, label: `Interview: ${i.plan_stage_key} with ${i.interviewer}`, ev: { type: 'interview', id: i.id } });
    for (const o of d.offers) xs.push({ k: `of:${o.id}`, label: `Offer (${o.status})`, ev: { type: 'offer', id: o.id } });
    return xs;
  }, [d, a.id]);

  if (!d.permissions.decide) return <section className="card"><h2>Decision</h2><p className="small muted">Your role cannot change this application’s stage.</p></section>;
  if (!options.length) return <section className="card"><h2>Decision</h2><p className="small muted">No further stage changes are possible.</p></section>;
  const evidence = [...evidenceOptions.filter((x) => picked[x.k]).map((x) => x.ev), ...(note.trim() ? [{ type: 'note', note }] : [])];
  return (
    <section className="card" aria-labelledby="dec-h">
      <h2 id="dec-h">Decision</h2>
      <p className="small muted">Recorded with your name, the time, your reason and the evidence. The candidate update is drafted for approval, not sent automatically.</p>
      <ActionFeedback error={act.error} notice={act.notice} />
      <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void act.run(async () => {
        await api(`/api/applications/${a.id}/decisions`, { body: { to_stage: to, expected_stage: a.stage, reason, evidence }, idempotencyKey: `${key}:${to}` });
        setTo(''); setReason(''); setNote(''); setPicked({}); reload();
      }, 'Decision recorded. Review the drafted candidate message below.'); }}>
        <fieldset>
          <legend>Outcome</legend>
          {options.map((o) => <label key={o} className="check"><input type="radio" name="to" value={o} checked={to === o} onChange={() => setTo(o)} /> {a.stage === 'rejected' && o === 'screening' ? 'Reconsider: return to screening' : TO_LABEL[o]}</label>)}
        </fieldset>
        <Field id="dec-reason" label="Reason (job-related, at least 10 characters)">
          <textarea id="dec-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} />
        </Field>
        <fieldset>
          <legend>Evidence relied on</legend>
          {evidenceOptions.length === 0 && <p className="small muted">No linked evidence yet; add a note.</p>}
          {evidenceOptions.map((x) => <label key={x.k} className="check"><input type="checkbox" checked={!!picked[x.k]} onChange={(e) => setPicked({ ...picked, [x.k]: e.target.checked })} /> {x.label}</label>)}
          <Field id="dec-note" label="Additional note (optional)"><input id="dec-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </fieldset>
        <button className={to === 'rejected' ? 'btn-danger' : 'btn-primary'} disabled={act.busy || !to || reason.trim().length < 10 || evidence.length === 0}>Record decision</button>
      </form>
    </section>
  );
}

function Interviews({ d, reload }: { d: any; reload: () => void }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const people = useApi<any[]>(open ? '/api/interviewers' : null, [open]);
  const [stage, setStage] = useState('');
  const [who, setWho] = useState('');
  return (
    <section className="card" aria-labelledby="iv-h">
      <h2 id="iv-h">Interviews</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      {d.interviews.length === 0 ? <p className="muted small">None yet.</p> : (
        <ul className="list-plain">
          {d.interviews.map((i: any) => (
            <li key={i.id} className="card-inner">
              <strong>{i.plan_stage_key}</strong> with {i.interviewer} · <span className="badge">{i.status}</span>
              <div className="small">{i.starts_at ? `${fmtDate(i.starts_at, i.interviewer_timezone)} interviewer time (${i.interviewer_timezone}); ${fmtDate(i.starts_at, i.candidate_timezone)} candidate time (${i.candidate_timezone})` : 'Waiting for candidate to choose a time'}</div>
              {i.feedback_due_at && <div className="small muted">Feedback due {fmtDate(i.feedback_due_at)}</div>}
            </li>
          ))}
        </ul>
      )}
      {d.permissions.schedule && d.application.stage === 'interviewing' && (
        !open ? <button className="btn-small" onClick={() => setOpen(true)}>Propose interview times</button> : (
          <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { const r = await api<any>(`/api/applications/${d.application.id}/interviews/propose`, { body: { stage_key: stage, interviewer_id: who } }); setOpen(false); reload(); return r; }, 'Times offered to the candidate on their status page.'); }}>
            <Field id="iv-stage" label="Interview stage">
              <select id="iv-stage" required value={stage} onChange={(e) => setStage(e.target.value)}><option value="">Choose…</option>{d.plan_stages.map((s: any) => <option key={s.key} value={s.key}>{s.name}</option>)}</select>
            </Field>
            <Field id="iv-who" label="Interviewer">
              <select id="iv-who" required value={who} onChange={(e) => setWho(e.target.value)}><option value="">Choose…</option>{people.data?.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.timezone})</option>)}</select>
            </Field>
            {d.plan_stages.length === 0 && <p className="small text-err">No approved interview plan for this role yet.</p>}
            <div className="row"><button className="btn-primary" disabled={act.busy || !stage || !who}>Offer times</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
          </form>
        )
      )}
    </section>
  );
}

function Messages({ d, reload }: { d: any; reload: () => void }) {
  const act = useAction();
  const [edits, setEdits] = useState<Record<string, { subject: string; body: string }>>({});
  const [discard, setDiscard] = useState<Record<string, string>>({});
  const [compose, setCompose] = useState({ subject: '', body: '' });
  return (
    <section className="card" aria-labelledby="msgs-h">
      <h2 id="msgs-h">Candidate communications</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      {d.messages.length === 0 ? <p className="muted small">No messages.</p> : (
        <ol className="timeline">
          {d.messages.map((m: any) => {
            const e = edits[m.id] ?? { subject: m.subject ?? '', body: m.body };
            return (
              <li key={m.id} className={m.direction === 'inbound' ? 'tl-in' : 'tl-out'}>
                <div className="small muted">{m.direction === 'inbound' ? 'From candidate' : 'To candidate'} · {m.kind.replace(/_/g, ' ')} · {fmtDate(m.sent_at ?? m.created_at)} · <span className="badge">{m.status.replace(/_/g, ' ')}</span> {m.ai_output_id && <AiLabel title="AI-drafted" />}</div>
                {m.status === 'pending_approval' ? (
                  <div className="stack-sm">
                    <Field id={`ms-${m.id}`} label="Subject"><input id={`ms-${m.id}`} value={e.subject} onChange={(x) => setEdits({ ...edits, [m.id]: { ...e, subject: x.target.value } })} /></Field>
                    <Field id={`mb-${m.id}`} label="Message"><textarea id={`mb-${m.id}`} rows={6} value={e.body} onChange={(x) => setEdits({ ...edits, [m.id]: { ...e, body: x.target.value } })} /></Field>
                    {d.permissions.send && (
                      <div className="row">
                        <button className="btn-primary btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/messages/${m.id}/approve`, { body: e }); reload(); }, 'Approved and sent.')}>Approve and send</button>
                        <input aria-label="Reason for discarding" placeholder="Reason to discard" value={discard[m.id] ?? ''} onChange={(x) => setDiscard({ ...discard, [m.id]: x.target.value })} />
                        <button className="btn-small" disabled={act.busy || (discard[m.id] ?? '').length < 3} onClick={() => act.run(async () => { await api(`/api/messages/${m.id}/discard`, { body: { reason: discard[m.id] } }); reload(); }, 'Discarded.')}>Discard</button>
                      </div>
                    )}
                  </div>
                ) : (
                  <>{m.subject && <strong>{m.subject}</strong>}<p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p></>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <details>
        <summary>Write a message</summary>
        <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api(`/api/applications/${d.application.id}/messages`, { body: compose }); setCompose({ subject: '', body: '' }); reload(); }, 'Draft saved. Approve it above to send.'); }}>
          <Field id="c-subj" label="Subject"><input id="c-subj" value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} /></Field>
          <Field id="c-body" label="Message"><textarea id="c-body" rows={4} value={compose.body} onChange={(e) => setCompose({ ...compose, body: e.target.value })} /></Field>
          <button disabled={act.busy || compose.subject.length < 2 || compose.body.length < 2}>Save draft</button>
        </form>
      </details>
    </section>
  );
}

function Offers({ d, reload }: { d: any; reload: () => void }) {
  const act = useAction();
  const [f, setF] = useState({ title: d.application.job_title, base_salary: '', start_date: '', notes: '' });
  const [reason, setReason] = useState('');
  if (!['offer', 'hired'].includes(d.application.stage) && d.offers.length === 0) return null;
  return (
    <section className="card" aria-labelledby="of-h">
      <h2 id="of-h">Offer</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      {d.offers.map((o: any) => (
        <div key={o.id} className="card-inner">
          <div><span className="badge">{o.status.replace(/_/g, ' ')}</span> {o.details?.title} · {o.details?.base_salary} · start {o.details?.start_date}</div>
          {o.details?.notes && <p className="small">{o.details.notes}</p>}
          {o.status === 'pending_approval' && d.permissions.approve_offer && (
            <div className="stack-sm">
              <Field id={`oa-${o.id}`} label="Approval reason (recorded)"><input id={`oa-${o.id}`} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <button className="btn-primary btn-small" disabled={act.busy || reason.length < 10} onClick={() => act.run(async () => { await api(`/api/offers/${o.id}/approve`, { body: { reason } }); reload(); }, 'Offer approved.')}>Approve offer</button>
            </div>
          )}
          {['approved', 'extended'].includes(o.status) && d.permissions.create_offer && (
            <div className="row">
              {o.status === 'approved' && <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/offers/${o.id}/response`, { body: { status: 'extended' } }); reload(); }, 'Marked as extended.')}>Mark extended</button>}
              <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/offers/${o.id}/response`, { body: { status: 'accepted' } }); reload(); }, 'Recorded: accepted.')}>Candidate accepted</button>
              <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/offers/${o.id}/response`, { body: { status: 'declined' } }); reload(); }, 'Recorded: declined.')}>Candidate declined</button>
            </div>
          )}
        </div>
      ))}
      {d.application.stage === 'offer' && d.permissions.create_offer && !d.offers.some((o: any) => ['pending_approval', 'approved', 'extended', 'accepted'].includes(o.status)) && (
        <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api(`/api/applications/${d.application.id}/offers`, { body: { ...f, notes: f.notes || undefined } }); reload(); }, 'Offer drafted. It needs approval before it is extended.'); }}>
          <Field id="o-title" label="Title"><input id="o-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field id="o-pay" label="Base pay"><input id="o-pay" value={f.base_salary} onChange={(e) => setF({ ...f, base_salary: e.target.value })} /></Field>
          <Field id="o-start" label="Start date"><input id="o-start" type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field id="o-notes" label="Notes"><textarea id="o-notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          <button disabled={act.busy || !f.base_salary || !f.start_date}>Draft offer</button>
        </form>
      )}
    </section>
  );
}

function History({ d }: { d: any }) {
  const [rec, setRec] = useState<any>(null);
  const act = useAction();
  return (
    <section className="card" aria-labelledby="hist-h">
      <h2 id="hist-h">Decisions and history</h2>
      <ActionFeedback error={act.error} notice={null} />
      {d.approvals.length === 0 ? <p className="small muted">No decisions recorded.</p> : (
        <ul className="list-plain">
          {d.approvals.map((ap: any) => (
            <li key={ap.id} className="card-inner">
              <strong>{ap.action}</strong>: {ap.from_stage} → {ap.to_stage} by {ap.actor} · {fmtDate(ap.created_at)}
              <div className="small">{ap.reason}</div>
              <div className="small muted">Evidence: {ap.evidence.map((e: any) => e.type).join(', ')}</div>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="small">Timeline ({d.events.length} events)</summary>
        <ul className="small">{d.events.map((e: any, i: number) => <li key={i}>{fmtDate(e.at)} · {e.type.replace(/_/g, ' ')}{e.to_stage ? `: ${e.from_stage ?? ''} → ${e.to_stage}` : ''}{e.actor ? ` · ${e.actor}` : ''}</li>)}</ul>
      </details>
      <button className="btn-small" disabled={act.busy} onClick={() => act.run(async () => setRec(await api(`/api/applications/${d.application.id}/decision-record`)))}>Show full decision record</button>
      {rec && <pre className="json" tabIndex={0} aria-label="Decision record">{JSON.stringify(rec, null, 2)}</pre>}
    </section>
  );
}
