import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate } from '../lib/api';
import { ActionFeedback, Alert, Async, Empty, Field } from '../components/ui';
import { useSession } from '../lib/session';

export function InterviewerHome() {
  const list = useApi<any[]>('/api/interviews');
  const { me } = useSession();
  return (
    <div className="stack">
      <h1>My interviews</h1>
      <Async state={list}>
        {(rows) => rows.length === 0 ? <Empty title="No interviews assigned" /> : (
          <table className="table">
            <thead><tr><th>Role and stage</th><th>When ({me?.user?.timezone})</th><th>Feedback</th></tr></thead>
            <tbody>
              {rows.map((i) => {
                const overdue = i.feedback_status !== 'submitted' && i.feedback_due_at && new Date(i.feedback_due_at) < new Date();
                return (
                  <tr key={i.id}>
                    <td><Link to={`/interviewer/${i.id}`}>{i.job_title}: {i.plan_stage_key}</Link></td>
                    <td>{fmtDate(i.starts_at, me?.user?.timezone)}</td>
                    <td>
                      {i.feedback_status === 'submitted' ? <span className="badge badge-ok">Submitted</span>
                        : <span className={`badge ${overdue ? 'badge-err' : 'badge-warn'}`}>{i.feedback_status === 'draft' ? 'Draft' : 'Not started'}{overdue ? ' · overdue' : ''}</span>}
                      {i.feedback_status !== 'submitted' && <div className="small muted">Due {fmtDate(i.feedback_due_at, me?.user?.timezone)}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Async>
    </div>
  );
}

export function InterviewWorkspacePage() {
  const { id } = useParams();
  const st = useApi<any>(`/api/interviews/${id}`, [id]);
  return <Async state={st}>{(d) => <Workspace d={d} reload={st.reload} />}</Async>;
}

type Rating = { competency_id: string; score: number | null; evidence: string };

function Workspace({ d, reload }: { d: any; reload: () => void }) {
  const act = useAction();
  const submitted = d.feedback?.status === 'submitted';
  const [ratings, setRatings] = useState<Record<string, Rating>>(() => Object.fromEntries((d.feedback?.ratings ?? []).map((r: Rating) => [r.competency_id, r])));
  const [touched, setTouched] = useState<Record<string, boolean>>(() => Object.fromEntries((d.feedback?.ratings ?? []).map((r: Rating) => [r.competency_id, true])));
  const [notes, setNotes] = useState<string>(d.feedback?.notes ?? '');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const iv = d.interview;
  const setR = (cid: string, patch: Partial<Rating>) => { setRatings({ ...ratings, [cid]: { ...(ratings[cid] ?? { competency_id: cid, score: null, evidence: '' }), ...patch } }); setTouched({ ...touched, [cid]: true }); };

  const save = (submit: boolean) => act.run(async () => {
    const body = { ratings: Object.values(ratings).filter((r) => touched[r.competency_id]), notes, submit, acknowledge_warnings: ack };
    try {
      const r = await api<any>(`/api/interviews/${iv.id}/feedback`, { method: 'PUT', body });
      setWarnings(r.warnings ?? []);
      if (submit) reload();
    } catch (e: any) {
      if (e?.body?.details?.warnings) setWarnings(e.body.details.warnings);
      throw e;
    }
  }, submit ? 'Feedback submitted. Thank you.' : 'Draft saved.');

  return (
    <div className="stack">
      <p><Link to="/interviewer">← My interviews</Link></p>
      <header>
        <h1>{d.candidate.display_name}: {iv.stage_name}</h1>
        <p className="muted">{d.job_title} · {fmtDate(iv.starts_at, iv.interviewer_timezone)} ({iv.interviewer_timezone}) · feedback due {fmtDate(iv.feedback_due_at, iv.interviewer_timezone)}</p>
      </header>
      <Alert>Assess only the competencies below, using what the candidate said or did. Do not comment on appearance, accent, age, personality, “culture fit”, or anything else not on the scorecard. Notes are visible to the hiring team and may be shared with the candidate on request.</Alert>
      <div className="grid grid-2-1">
        <div className="stack">
          {d.questions.length > 0 && (
            <section className="card" aria-labelledby="q-h">
              <h2 id="q-h">Structured questions</h2>
              <ol>{d.questions.map((q: any, i: number) => (
                <li key={i} style={{ marginBottom: 8 }}><strong>{q.question}</strong>
                  {q.follow_ups?.length > 0 && <ul className="small">{q.follow_ups.map((f: string, k: number) => <li key={k}>{f}</li>)}</ul>}
                </li>
              ))}</ol>
            </section>
          )}
          <section className="card" aria-labelledby="r-h">
            <h2 id="r-h">Scorecard</h2>
            <ActionFeedback error={act.error} notice={act.notice} />
            {submitted && <Alert kind="ok">Submitted {fmtDate(d.feedback.submitted_at)}. Contact the recruiter to amend.</Alert>}
            {d.competencies.map((c: any) => {
              const r = ratings[c.id];
              return (
                <fieldset key={c.id} className="card-inner" disabled={submitted}>
                  <legend><strong>{c.name}</strong></legend>
                  <p className="small">{c.description}</p>
                  <div role="radiogroup" aria-label={`${c.name} rating`} className="rubric">
                    {(['1', '2', '3', '4'] as const).map((k) => (
                      <label key={k} className="rubric-opt">
                        <input type="radio" name={`s-${c.id}`} checked={r?.score === Number(k)} onChange={() => setR(c.id, { score: Number(k) })} />
                        <span><strong>{k}</strong> {c.rubric[k]}</span>
                      </label>
                    ))}
                    <label className="rubric-opt">
                      <input type="radio" name={`s-${c.id}`} checked={!!touched[c.id] && r?.score === null} onChange={() => setR(c.id, { score: null })} />
                      <span>Not assessed in this interview</span>
                    </label>
                  </div>
                  <Field id={`ev-${c.id}`} label="Evidence: what the candidate said or did">
                    <textarea id={`ev-${c.id}`} rows={3} value={r?.evidence ?? ''} onChange={(e) => setR(c.id, { evidence: e.target.value })} />
                  </Field>
                </fieldset>
              );
            })}
            <Field id="notes" label="Other notes (optional)"><textarea id="notes" rows={4} disabled={submitted} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            {warnings.length > 0 && (
              <Alert kind="warn">
                Your notes mention: <strong>{warnings.join(', ')}</strong>. These are usually not job-related. Please revise.
                <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have checked and these references are job-related</label>
              </Alert>
            )}
            {!submitted && (
              <div className="row">
                <button disabled={act.busy} onClick={() => save(false)}>Save draft</button>
                <button className="btn-primary" disabled={act.busy} onClick={() => save(true)}>Submit feedback</button>
              </div>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="card">
            <h2>Other interviewers</h2>
            {d.other_feedback ? (d.other_feedback.length === 0 ? <p className="small muted">None submitted yet.</p> : d.other_feedback.map((f: any, i: number) => (
              <details key={i}><summary>{f.name} · {fmtDate(f.submitted_at)}</summary><ul className="small">{f.ratings.map((r: any) => <li key={r.competency_id}>{d.competencies.find((c: any) => c.id === r.competency_id)?.name ?? 'Other competency'}: {r.score ?? 'n/a'}. {r.evidence}</li>)}</ul></details>
            ))) : <p className="small muted">{d.other_feedback_hidden_reason}</p>}
          </section>
          {d.resume_text && (
            <section className="card">
              <h2>Resume (contact details removed)</h2>
              <pre className="resume">{d.resume_text}</pre>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
