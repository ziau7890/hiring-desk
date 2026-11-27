import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate } from '../lib/api';
import { ActionFeedback, Alert, Async, ConfirmDialog, DemoBadge, Field } from '../components/ui';

/** Candidate status page. Access is by the private token in the URL; no account needed. */
export function StatusPage() {
  const { token } = useParams();
  const base = `/api/candidate/${token}`;
  const st = useApi<any>(base, [token]);
  const act = useAction();
  const [msg, setMsg] = useState('');
  const [adj, setAdj] = useState('');
  const [review, setReview] = useState('');
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const post = (path: string, body: unknown, ok: string) => act.run(async () => { await api(`${base}${path}`, { body }); st.reload(); }, ok);

  return (
    <Async state={st}>
      {(d) => (
        <div className="stack" style={{ maxWidth: 820 }}>
          <header>
            <h1>Your application</h1>
            <p className="muted">{d.job_title} at {d.org.name} · submitted {fmtDate(d.submitted_at, d.timezone)} <DemoBadge show={d.is_demo} /></p>
          </header>
          <ActionFeedback error={act.error} notice={act.notice} />

          <section className="card" aria-labelledby="st-h">
            <h2 id="st-h">Status: {d.status.label}</h2>
            <p>{d.status.detail}</p>
            <p className="small muted">Times on this page are shown in {d.timezone}.</p>
          </section>

          {d.interviews.length > 0 && (
            <section className="card" aria-labelledby="iv-h">
              <h2 id="iv-h">Interviews</h2>
              {d.interviews.map((iv: any) => (
                <div key={iv.id} className="stack-sm" style={{ marginBottom: 12 }}>
                  {iv.status === 'scheduled' ? (
                    <>
                      <p><strong>Booked:</strong> {iv.scheduled_local}</p>
                      <button disabled={act.busy} onClick={() => post(`/interviews/${iv.id}/reschedule`, {}, 'We have offered new times below.')}>I need a different time</button>
                    </>
                  ) : (
                    <fieldset>
                      <legend>Choose a time that works for you</legend>
                      <ul className="list-plain">
                        {iv.options.map((o: any) => (
                          <li key={o.start}>
                            <button className="btn-small" disabled={act.busy} onClick={() => post(`/interviews/${iv.id}/book`, { start: o.start }, 'Interview booked. A confirmation has been sent.')}>
                              {o.label} ({o.minutes} min)
                            </button>
                          </li>
                        ))}
                      </ul>
                      <button className="btn-link" disabled={act.busy} onClick={() => post(`/interviews/${iv.id}/reschedule`, {}, 'New options have been offered.')}>None of these work</button>
                    </fieldset>
                  )}
                </div>
              ))}
            </section>
          )}

          <section className="card" aria-labelledby="msg-h">
            <h2 id="msg-h">Messages</h2>
            {d.messages.length === 0 ? <p className="muted">No messages yet.</p> : (
              <ol className="timeline">
                {d.messages.map((m: any) => (
                  <li key={m.id} className={m.direction === 'inbound' ? 'tl-in' : 'tl-out'}>
                    <div className="small muted">{m.direction === 'inbound' ? 'You' : d.org.name} · {fmtDate(m.sent_at ?? m.created_at, d.timezone)}</div>
                    {m.subject && <strong>{m.subject}</strong>}
                    <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>
                  </li>
                ))}
              </ol>
            )}
            <form onSubmit={(e) => { e.preventDefault(); void post('/messages', { body: msg }, 'Message sent. A person will reply if an answer is needed.').then(() => setMsg('')); }}>
              <Field id="msg" label="Ask a question" hint="Simple questions may get an immediate templated answer. Anything else goes to a person.">
                <textarea id="msg" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} aria-describedby="msg-hint" />
              </Field>
              <button className="btn-primary" disabled={act.busy || msg.trim().length < 2}>Send</button>
            </form>
          </section>

          <section className="card" id="adjustments" aria-labelledby="adj-h">
            <h2 id="adj-h">Adjustments</h2>
            <p className="small">Ask for any change to how you apply or interview. This goes privately to the recruiting coordinator and is never part of your assessment.</p>
            {d.requests.accommodation.length > 0 && <Alert>You have {d.requests.accommodation.length} adjustment request(s). Latest status: {d.requests.accommodation[0].status}.</Alert>}
            <form onSubmit={(e) => { e.preventDefault(); void post('/accommodation', { details: adj }, 'Request sent to the coordinator.').then(() => setAdj('')); }}>
              <Field id="adj" label="What would help?">
                <textarea id="adj" rows={3} value={adj} onChange={(e) => setAdj(e.target.value)} />
              </Field>
              <button disabled={act.busy || adj.trim().length < 3}>Request an adjustment</button>
            </form>
          </section>

          <section className="card" aria-labelledby="ai-h">
            <h2 id="ai-h">How your application is reviewed</h2>
            <p className="small">People make every decision. AI may help organise your information against the published criteria. You can ask that only people review your application.</p>
            <label className="check">
              <input type="checkbox" checked={d.human_review_only} disabled={act.busy}
                onChange={(e) => post('/human-review-only', { enabled: e.target.checked }, e.target.checked ? 'AI summaries are now turned off for your application.' : 'Preference updated.')} />
              Review my application without AI summaries
            </label>
          </section>

          {d.status.stage === 'rejected' && (
            <section className="card" aria-labelledby="rv-h">
              <h2 id="rv-h">Ask for a human review</h2>
              <p className="small">If you think something was missed or wrong, a different person will look at the decision again.</p>
              {d.requests.reconsideration ? <Alert>Review requested on {fmtDate(d.requests.reconsideration.created_at, d.timezone)} ({d.requests.reconsideration.status}).</Alert> : (
                <form onSubmit={(e) => { e.preventDefault(); void post('/reconsideration', { details: review }, 'Your request has been sent to a person.'); }}>
                  <Field id="rv" label="Anything you would like us to know (optional)">
                    <textarea id="rv" rows={3} value={review} onChange={(e) => setReview(e.target.value)} />
                  </Field>
                  <button disabled={act.busy}>Request human review</button>
                </form>
              )}
            </section>
          )}

          <section className="card" aria-labelledby="data-h">
            <h2 id="data-h">Your data</h2>
            <div className="row">
              <button disabled={act.busy} onClick={() => post('/data-request', { type: 'export' }, 'Request received. We will send you a copy of your data.')}>Get a copy of my data</button>
              <button disabled={act.busy} onClick={() => post('/data-request', { type: 'correct' }, 'Request received. Someone will contact you to correct your data.')}>Correct my data</button>
              <button disabled={act.busy} onClick={() => post('/data-request', { type: 'delete' }, 'Deletion request received. A person will process it and confirm.')}>Delete my data</button>
            </div>
            {d.requests.data.length > 0 && (
              <ul className="small">{d.requests.data.map((r: any, i: number) => <li key={i}>{r.type} request · {r.status} · {fmtDate(r.created_at, d.timezone)}</li>)}</ul>
            )}
          </section>

          {!['hired', 'rejected', 'withdrawn'].includes(d.status.stage) && (
            <section className="card">
              <h2>Withdraw</h2>
              <p className="small">You can withdraw at any time. This cannot be undone from this page.</p>
              <button className="btn-danger" onClick={() => setConfirmWithdraw(true)}>Withdraw my application</button>
              <ConfirmDialog open={confirmWithdraw} title="Withdraw your application?" confirmLabel="Withdraw" danger
                onCancel={() => setConfirmWithdraw(false)}
                onConfirm={() => { setConfirmWithdraw(false); void post('/withdraw', {}, 'Your application has been withdrawn.'); }}>
                <p>The recruiting team will stop reviewing your application for {d.job_title}.</p>
              </ConfirmDialog>
            </section>
          )}
        </div>
      )}
    </Async>
  );
}
