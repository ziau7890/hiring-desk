import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../lib/hooks';
import { Async, DemoBadge, Empty, Markdown } from '../components/ui';

export function useOrgSlug() {
  const [params] = useSearchParams();
  const cfg = useApi<{ defaultOrg: { slug: string; name: string } | null }>('/api/public/config');
  return params.get('org') ?? cfg.data?.defaultOrg?.slug ?? null;
}

const REMOTE_LABEL: Record<string, string> = { onsite: 'On-site', hybrid: 'Hybrid', remote: 'Remote' };

export function CareersPage() {
  const org = useOrgSlug();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [remote, setRemote] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 250); return () => clearTimeout(t); }, [q]);
  const qs = new URLSearchParams({ ...(debounced && { q: debounced }), ...(dept && { department: dept }), ...(remote && { remote }) }).toString();
  const jobs = useApi<any>(org ? `/api/public/orgs/${org}/jobs${qs ? `?${qs}` : ''}` : null, [org, qs]);
  return (
    <div className="stack">
      <div>
        <h1>Open roles{jobs.data ? ` at ${jobs.data.org.name}` : ''}</h1>
        <p className="muted">Every application is reviewed by a person. You can ask for an adjustment at any stage.</p>
      </div>
      <form className="card grid grid-3" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label htmlFor="q">Search roles</label>
          <input id="q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title or keyword" />
        </div>
        <div className="field">
          <label htmlFor="dept">Team</label>
          <select id="dept" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">All teams</option>
            {jobs.data?.departments?.map((d: string) => <option key={d}>{d}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="remote">Work arrangement</label>
          <select id="remote" value={remote} onChange={(e) => setRemote(e.target.value)}>
            <option value="">Any</option>
            <option value="onsite">On-site</option>
            <option value="hybrid">Hybrid</option>
            <option value="remote">Remote</option>
          </select>
        </div>
      </form>
      <div aria-live="polite">
        <Async state={jobs}>
          {(d) => d.jobs.length === 0 ? (
            <Empty title="No roles match your search"><p>Try a different keyword or clear the filters.</p></Empty>
          ) : (
            <ul className="grid grid-2" style={{ listStyle: 'none', padding: 0 }} aria-label={`${d.jobs.length} open roles`}>
              {d.jobs.map((j: any) => (
                <li key={j.slug}>
                  <Link className="card card-link" to={`/careers/${j.slug}${org ? `?org=${org}` : ''}`}>
                    <h2>{j.title}</h2>
                    <p className="muted">{j.department} · {j.location} · {REMOTE_LABEL[j.remote_policy]}</p>
                    {j.salary_range && <p className="small">Pay range: {j.salary_range}</p>}
                    <DemoBadge show={j.is_demo} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Async>
      </div>
    </div>
  );
}

export function JobPage() {
  const { slug } = useParams();
  const org = useOrgSlug();
  const job = useApi<any>(org ? `/api/public/orgs/${org}/jobs/${slug}` : null, [org, slug]);
  return (
    <Async state={job}>
      {(d) => (
        <article className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr)', maxWidth: 820 }}>
          <p><Link to={`/careers${org ? `?org=${org}` : ''}`}>← All open roles</Link></p>
          <header>
            <h1>{d.job.title}</h1>
            <p className="muted">{d.org.name} · {d.job.department} · {d.job.location} · {REMOTE_LABEL[d.job.remote_policy]}</p>
            {d.job.salary_range && <p>Pay range: <strong>{d.job.salary_range}</strong></p>}
            <DemoBadge show={d.job.is_demo} />
          </header>
          <div className="card"><Markdown text={d.job.description_md} /></div>
          <div className="card">
            <h2>Applying</h2>
            <p>The form takes about 10 minutes. You can upload a resume or paste its text. You will get a private status link to follow your application.</p>
            <p className="small muted">{d.notices.ai_disclosure?.title}: AI helps with administration and organising your information against the published criteria. People make every decision, and you can ask for review without AI summaries.</p>
            <div className="row">
              <Link className="btn btn-primary" to={`/careers/${slug}/apply${org ? `?org=${org}` : ''}`}>Apply for this role</Link>
              <Link to={`/careers/${slug}/apply${org ? `?org=${org}` : ''}#adjustments`}>Need an adjustment to apply?</Link>
            </div>
          </div>
        </article>
      )}
    </Async>
  );
}
