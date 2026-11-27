import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api } from '../lib/api';
import { ActionFeedback, AiLabel, Alert, Async } from '../components/ui';
import { useSession, hasPerm } from '../lib/session';

type Cell = { value: number | null; n: number | null; suppressed: boolean };

function V({ c, unit = '', pct }: { c: Cell; unit?: string; pct?: boolean }) {
  if (c.suppressed) return <span className="muted" title="Hidden because the group is too small to protect privacy">Suppressed</span>;
  if (c.value === null) return <span className="muted">No data</span>;
  return <span>{pct ? `${Math.round(c.value * 100)}%` : `${c.value}${unit}`}</span>;
}

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{children}</div>
      {hint && <div className="small muted">{hint}</div>}
    </div>
  );
}

const STAGE_NAMES: Record<string, string> = { applied: 'New', screening: 'Screening', interviewing: 'Interviewing', offer: 'Offer' };

export function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const req = params.get('requisition') ?? '';
  const { me } = useSession();
  const reqs = useApi<any[]>(hasPerm(me, 'req.read') || hasPerm(me, 'application.read_all') ? '/api/requisitions' : null, [me?.user?.id]);
  const m = useApi<any>(`/api/analytics${req ? `?requisition=${req}` : ''}`, [req]);
  const div = useApi<any>(hasPerm(me, 'diversity.aggregate') ? `/api/analytics/diversity${req ? `?requisition=${req}` : ''}` : null, [req, me?.user?.id]);
  const act = useAction();
  const [expl, setExpl] = useState<any>(null);
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Hiring analytics</h1>
        {reqs.data && (
          <label className="row">Role
            <select value={req} onChange={(e) => { setExpl(null); setParams(e.target.value ? { requisition: e.target.value } : {}); }}>
              <option value="">All roles</option>
              {reqs.data.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          </label>
        )}
      </div>
      <Async state={m}>
        {(d) => (
          <>
            <p className="small muted">Aggregate process metrics only. Groups smaller than {d.min_cell} are suppressed ({d.suppressed_count} value(s) hidden). These are not measures of any candidate’s quality.</p>
            <div className="stats">
              <Stat label="Applications"><V c={d.total_applications} /></Stat>
              <Stat label="Median time to first response" hint="Human reply, excludes the automatic acknowledgement"><V c={d.time_to_first_response_hours} unit=" h" /></Stat>
              <Stat label="Median time to schedule"><V c={d.time_to_schedule_days} unit=" days" /></Stat>
              <Stat label="Feedback on time"><V c={d.feedback_completion} pct /></Stat>
              <Stat label="Feedback overdue now">{d.feedback_overdue}</Stat>
              <Stat label="First-response SLA breaches" hint={`SLA ${d.sla.first_response_business_days} business days`}>{d.sla.first_response_breaches}</Stat>
            </div>
            <section className="card">
              <h2>Time in stage and drop-off</h2>
              <table className="table">
                <thead><tr><th>Stage</th><th>Average days in stage</th><th>Withdrew at this stage</th></tr></thead>
                <tbody>{Object.keys(STAGE_NAMES).map((st) => <tr key={st}><td>{STAGE_NAMES[st]}</td><td><V c={d.time_in_stage_days[st]} /></td><td><V c={d.drop_off_pct[st]} unit="%" /></td></tr>)}</tbody>
              </table>
            </section>
            <section className="card">
              <h2>Source conversion</h2>
              <table className="table">
                <thead><tr><th>Source</th><th>Applications</th><th>Reached interview</th><th>Reached offer</th></tr></thead>
                <tbody>{Object.entries<any>(d.source_conversion).map(([src, c]) => <tr key={src}><td>{src}</td><td><V c={c.applied} /></td><td><V c={c.to_interview_pct} unit="%" /></td><td><V c={c.to_offer_pct} unit="%" /></td></tr>)}</tbody>
              </table>
            </section>
            <section className="card grid grid-2">
              <div><h2>Recruiter workload</h2><ul>{d.workload.recruiters.map((r: any) => <li key={r.name}>{r.name}: {r.open_applications} active applications</li>)}</ul></div>
              <div><h2>Interviewer load (next 14 days)</h2>{d.workload.interviewers.length === 0 ? <p className="muted small">None scheduled.</p> : <ul>{d.workload.interviewers.map((r: any) => <li key={r.name}>{r.name}: {r.upcoming_interviews}</li>)}</ul>}</div>
            </section>
            <section className="card">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2>Possible bottlenecks <AiLabel /></h2>
                <button disabled={act.busy} onClick={() => act.run(async () => setExpl(await api('/api/analytics/explain', { body: req ? { requisition: req } : {} })))}>Explain these numbers</button>
              </div>
              <ActionFeedback error={act.error} notice={act.notice} />
              {expl && (expl.explanation.output ? (
                <div className="stack-sm">
                  <ul>{expl.explanation.output.bottlenecks.map((b: any, i: number) => <li key={i}><strong>{b.metric}:</strong> {b.observation}{b.possible_causes.length > 0 && <div className="small muted">Possible causes: {b.possible_causes.join('; ')}</div>}</li>)}</ul>
                  {expl.explanation.output.suppressed_note && <p className="small">{expl.explanation.output.suppressed_note}</p>}
                  {expl.explanation.output.caveats.length > 0 && <p className="small muted">Caveats: {expl.explanation.output.caveats.join(' ')}</p>}
                  <p className="small">Confidence: {expl.explanation.output.confidence}</p>
                </div>
              ) : <Alert kind="warn">The explanation could not be produced ({expl.explanation.status}). The numbers above are unaffected.</Alert>)}
            </section>
          </>
        )}
      </Async>
      {div.data && (
        <section className="card">
          <h2>Voluntary self-identification (aggregate)</h2>
          <Alert>{div.data.note} Respondents: <V c={div.data.respondents} />. Groups under {div.data.min_cell} are suppressed.</Alert>
          {Object.entries<any>(div.data.breakdown).map(([field, vals]) => (
            <table key={field} className="table">
              <caption>{field.replace(/_/g, ' ')}</caption>
              <thead><tr><th>Response</th><th>Applied</th><th>Reached interview or later</th></tr></thead>
              <tbody>{Object.entries<any>(vals).map(([v, c]) => <tr key={v}><td>{v.replace(/_/g, ' ')}</td><td><V c={c.applied} /></td><td><V c={c.interviewing_or_later} /></td></tr>)}</tbody>
            </table>
          ))}
        </section>
      )}
    </div>
  );
}
