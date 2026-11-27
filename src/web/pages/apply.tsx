import { useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../lib/hooks';
import { api, newKey } from '../lib/api';
import { Alert, Async, Field } from '../components/ui';
import { useOrgSlug } from './careers';

const TIMEZONES: string[] = (Intl as any).supportedValuesOf ? (Intl as any).supportedValuesOf('timeZone') : ['UTC', 'America/New_York', 'Europe/London'];
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = '.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown';

export function ApplyPage() {
  const { slug } = useParams();
  const org = useOrgSlug();
  const job = useApi<any>(org ? `/api/public/orgs/${org}/jobs/${slug}` : null, [org, slug]);
  return <Async state={job}>{(d) => <ApplyForm data={d} org={org!} slug={slug!} />}</Async>;
}

function ApplyForm({ data, org, slug }: { data: any; org: string; slug: string }) {
  const nav = useNavigate();
  const idemKey = useMemo(newKey, []);
  const summaryRef = useRef<HTMLDivElement>(null);
  const [f, setF] = useState({
    full_name: '', email: '', phone: '', location: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    resume_text: '', accommodation: '', human_review_only: false, privacy: false, ai: false,
  });
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [file, setFile] = useState<{ filename: string; mime: string; data_base64: string } | null>(null);
  const [selfId, setSelfId] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fl = e.target.files?.[0];
    if (!fl) return setFile(null);
    if (fl.size > MAX_BYTES) { setErrors({ ...errors, resume: 'File is larger than 5 MB. Please upload a smaller file or paste the text instead.' }); return; }
    const buf = await fl.arrayBuffer();
    let bin = '';
    new Uint8Array(buf).forEach((b) => (bin += String.fromCharCode(b)));
    const mime = fl.type || (fl.name.endsWith('.md') ? 'text/markdown' : fl.name.endsWith('.txt') ? 'text/plain' : 'application/octet-stream');
    setFile({ filename: fl.name, mime, data_base64: btoa(bin) });
    const { resume, ...rest } = errors;
    setErrors(rest);
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (f.full_name.trim().length < 2) e.full_name = 'Enter your name.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) e.email = 'Enter a valid email address, like name@example.com.';
    if (!file && f.resume_text.trim().length < 20) e.resume = 'Upload a resume or paste its text (at least a few lines).';
    for (const q of data.job.questions) if (q.required && !answers[q.id]?.trim()) e[`q_${q.id}`] = 'This question is required.';
    if (!f.privacy) e.privacy = 'Please confirm you have read the privacy notice.';
    if (!f.ai) e.ai = 'Please confirm you have read how AI is used.';
    setErrors(e);
    return e;
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setServerError(null);
    const e = validate();
    if (Object.keys(e).length) { setTimeout(() => summaryRef.current?.focus(), 0); return; }
    setBusy(true);
    try {
      const r = await api<any>(`/api/public/orgs/${org}/jobs/${slug}/apply`, {
        idempotencyKey: idemKey,
        body: {
          full_name: f.full_name, email: f.email, phone: f.phone, location: f.location, timezone: f.timezone, answers,
          resume: file, resume_text: f.resume_text, human_review_only: f.human_review_only, accommodation: f.accommodation,
          consents: { privacy_notice_id: data.notices.privacy.id, ai_notice_id: data.notices.ai_disclosure.id },
          self_id: Object.keys(selfId).length ? selfId : null,
        },
      });
      try { sessionStorage.setItem('lastStatusUrl', r.statusUrl); } catch {}
      nav('/apply/confirmation', { state: { statusUrl: r.statusUrl, jobTitle: data.job.title, org: data.org.name } });
    } catch (err: any) {
      setServerError(err.message);
      setTimeout(() => summaryRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  };

  const errList = Object.entries(errors);
  const inv = (k: string) => (errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `${k}-error` } : {});
  return (
    <form onSubmit={submit} noValidate style={{ maxWidth: 820 }} aria-labelledby="apply-title">
      <p><Link to={`/careers/${slug}?org=${org}`}>← Back to job description</Link></p>
      <h1 id="apply-title">Apply: {data.job.title}</h1>
      <p className="muted">{data.org.name}. Fields marked “required” must be completed. Everything else is optional.</p>

      {(errList.length > 0 || serverError) && (
        <div ref={summaryRef} tabIndex={-1} className="alert alert-err" role="alert" aria-labelledby="err-title">
          <h2 id="err-title" style={{ fontSize: '1rem' }}>Please fix the following</h2>
          {serverError && <p>{serverError}</p>}
          <ul>{errList.map(([k, v]) => <li key={k}><a href={`#${k.startsWith('q_') ? k : k === 'privacy' || k === 'ai' ? k : k === 'resume' ? 'resume_file' : k}`}>{v}</a></li>)}</ul>
        </div>
      )}

      <fieldset>
        <legend>About you</legend>
        <Field id="full_name" label="Full name (required)" error={errors.full_name}><input id="full_name" autoComplete="name" value={f.full_name} onChange={set('full_name')} {...inv('full_name')} /></Field>
        <Field id="email" label="Email (required)" hint="We use this only to contact you about your application." error={errors.email}><input id="email" type="email" autoComplete="email" value={f.email} onChange={set('email')} {...inv('email')} /></Field>
        <Field id="phone" label="Phone"><input id="phone" type="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} /></Field>
        <Field id="location" label="City or region"><input id="location" autoComplete="address-level2" value={f.location} onChange={set('location')} /></Field>
        <Field id="timezone" label="Your time zone" hint="Interview times will be shown in this time zone.">
          <select id="timezone" value={f.timezone} onChange={set('timezone')}>{[...new Set(['UTC', f.timezone, ...TIMEZONES])].sort().map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
      </fieldset>

      <fieldset>
        <legend>Resume (required: upload or paste)</legend>
        <Field id="resume_file" label="Upload resume" hint="PDF, DOCX, TXT or Markdown, up to 5 MB." error={errors.resume}>
          <input id="resume_file" type="file" accept={ACCEPT} onChange={onFile} {...inv('resume')} />
        </Field>
        {file && <p className="small">Selected: {file.filename}</p>}
        <Field id="resume_text" label="Or paste your resume text" hint="If you upload a PDF or DOCX, pasting the text as well helps us read it accurately.">
          <textarea id="resume_text" rows={8} value={f.resume_text} onChange={set('resume_text')} />
        </Field>
      </fieldset>

      {data.job.questions.length > 0 && (
        <fieldset>
          <legend>Questions about the role</legend>
          {data.job.questions.map((q: any) => (
            <Field key={q.id} id={`q_${q.id}`} label={`${q.label}${q.required ? ' (required)' : ''}`} error={errors[`q_${q.id}`]}>
              <textarea id={`q_${q.id}`} rows={4} value={answers[q.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} {...inv(`q_${q.id}`)} />
            </Field>
          ))}
        </fieldset>
      )}

      <fieldset id="adjustments">
        <legend>Adjustments and support</legend>
        <p className="small">If you need any adjustment to apply or interview (for example captions, extra time, a different format, or step-free access), tell us here. This goes only to the recruiting coordinator, is kept separate from your application, and is never used in assessment. You can also ask later from your status page.</p>
        <Field id="accommodation" label="Adjustment request (optional)"><textarea id="accommodation" rows={3} value={f.accommodation} onChange={set('accommodation')} /></Field>
      </fieldset>

      <fieldset>
        <legend>Privacy and AI use (required)</legend>
        <details><summary>{data.notices.privacy.title}</summary><p className="pre small">{data.notices.privacy.body}</p></details>
        <div className="field">
          <label className="check" htmlFor="privacy"><input id="privacy" type="checkbox" checked={f.privacy} onChange={set('privacy')} {...inv('privacy')} /> I have read the privacy notice (version {data.notices.privacy.version}).</label>
          {errors.privacy && <div className="field-error" id="privacy-error">{errors.privacy}</div>}
        </div>
        <details><summary>{data.notices.ai_disclosure.title}</summary><p className="pre small">{data.notices.ai_disclosure.body}</p></details>
        <div className="field">
          <label className="check" htmlFor="ai"><input id="ai" type="checkbox" checked={f.ai} onChange={set('ai')} {...inv('ai')} /> I have read how AI is used in this process (version {data.notices.ai_disclosure.version}).</label>
          {errors.ai && <div className="field-error" id="ai-error">{errors.ai}</div>}
        </div>
        <label className="check" htmlFor="hro"><input id="hro" type="checkbox" checked={f.human_review_only} onChange={set('human_review_only')} /> Please review my application without AI-generated summaries. (This does not affect how your application is assessed.)</label>
      </fieldset>

      <fieldset>
        <legend>Voluntary self-identification (optional)</legend>
        <p className="small">Answering is entirely optional. These answers are stored separately and encrypted, are never visible to recruiters, hiring managers or interviewers, and are never used by AI tools or in any decision. They are used only in aggregate to check our process is fair.</p>
        <div className="grid grid-2">
          <Field id="sid_gender" label="Gender">
            <select id="sid_gender" value={selfId.gender ?? ''} onChange={(e) => setSelfId({ ...selfId, gender: e.target.value })}>
              <option value="">Skip</option><option value="woman">Woman</option><option value="man">Man</option><option value="non_binary">Non-binary</option><option value="self_describe">Prefer to self-describe</option><option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          </Field>
          <Field id="sid_disability" label="Disability">
            <select id="sid_disability" value={selfId.disability ?? ''} onChange={(e) => setSelfId({ ...selfId, disability: e.target.value })}>
              <option value="">Skip</option><option value="yes">Yes</option><option value="no">No</option><option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          </Field>
          <Field id="sid_veteran" label="Veteran status">
            <select id="sid_veteran" value={selfId.veteran ?? ''} onChange={(e) => setSelfId({ ...selfId, veteran: e.target.value })}>
              <option value="">Skip</option><option value="yes">Yes</option><option value="no">No</option><option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          </Field>
        </div>
      </fieldset>

      <div className="row">
        <button className="btn-primary" type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit application'}</button>
        <span className="small muted">You can withdraw or ask us to delete your data at any time.</span>
      </div>
    </form>
  );
}

export function ConfirmationPage() {
  const loc = useLocation() as any;
  let statusUrl = loc.state?.statusUrl as string | undefined;
  try { statusUrl ??= sessionStorage.getItem('lastStatusUrl') ?? undefined; } catch {}
  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <h1>Application received</h1>
      {loc.state?.jobTitle && <p>Thank you for applying for <strong>{loc.state.jobTitle}</strong> at {loc.state.org}.</p>}
      <p>A person on the recruiting team will review your application. We aim to update you within 2 business days.</p>
      {statusUrl ? (
        <Alert kind="info">
          <strong>Save your private status link.</strong> It lets you check progress, choose interview times, ask questions, request adjustments and manage your data. We also emailed it to you.
          <div style={{ marginTop: 8 }}><Link className="btn btn-primary" to={statusUrl}>Open my status page</Link></div>
        </Alert>
      ) : <p>Your status link was sent to your email.</p>}
    </div>
  );
}
