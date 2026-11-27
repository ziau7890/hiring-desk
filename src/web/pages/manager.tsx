import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api, fmtDate } from '../lib/api';
import { ActionFeedback, AiLabel, Alert, Async, DemoBadge, Field, Markdown } from '../components/ui';
import { useSession, hasPerm } from '../lib/session';
import { RequisitionTable, TaskList } from './recruiter';

type Comp = { name: string; description: string; job_related_rationale: string; keywords: string[]; rubric: Record<'1' | '2' | '3' | '4', string> };
type Stage = { key: string; name: string; duration_minutes: number; competency_ids: string[] };

const emptyComp = (): Comp => ({ name: '', description: '', job_related_rationale: '', keywords: [], rubric: { '1': '', '2': '', '3': '', '4': '' } });

export function ManagerHome() {
  return (
    <div className="stack">
      <h1>Hiring manager</h1>
      <TaskList compact />
      <RequisitionTable linkTo={(id) => `/manager/req/${id}`} />
    </div>
  );
}

export function ManagerRequisitionPage() {
  const { id } = useParams();
  const st = useApi<any>(`/api/requisitions/${id}`, [id]);
  return <Async state={st}>{(d) => <Workspace d={d} reload={st.reload} />}</Async>;
}

function Workspace({ d, reload }: { d: any; reload: () => void }) {
  const r = d.requisition;
  const { me } = useSession();
  const act = useAction();
  const isHm = me?.user?.id === r.hiring_manager_id;
  return (
    <div className="stack">
      <p><Link to={hasPerm(me, 'application.read_all') ? '/recruiter' : '/manager'}>← Back</Link></p>
      <header className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>{r.title} <DemoBadge show={r.is_demo} /></h1>
          <p className="muted">{r.department} · {r.location} · policy {r.jurisdiction_code} · status <strong>{r.status}</strong> · description <strong>{r.description_status}</strong></p>
        </div>
        <div className="row">
          <Link to={`/recruiter/req/${r.id}`}>Shortlist and pipeline</Link>
          {hasPerm(me, 'req.write') && r.status !== 'open' && (
            <button className="btn-primary" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/requisitions/${r.id}/publish`, { body: {} }); reload(); }, 'Published to the careers site and job boards.')}>Publish</button>
          )}
        </div>
      </header>
      <ActionFeedback error={act.error} notice={act.notice} />
      <DescriptionEditor d={d} reload={reload} isHm={isHm} />
      <PlanEditor d={d} reload={reload} />
    </div>
  );
}

function DescriptionEditor({ d, reload, isHm }: { d: any; reload: () => void; isHm: boolean }) {
  const r = d.requisition;
  const { me } = useSession();
  const act = useAction();
  const canWrite = hasPerm(me, 'scorecard.write');
  const [notes, setNotes] = useState('');
  const [desc, setDesc] = useState<string>(r.description_md ?? '');
  const [comps, setComps] = useState<Comp[]>(() => d.competencies.map((c: any) => ({ name: c.name, description: c.description, job_related_rationale: c.job_related_rationale, keywords: c.keywords ?? [], rubric: c.rubric })));
  const [aiId, setAiId] = useState<string | null>(null);
  const [aiFlags, setAiFlags] = useState<any[]>([]);
  const [override, setOverride] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { setDesc(r.description_md ?? ''); }, [r.description_md]);

  const setComp = (i: number, patch: Partial<Comp>) => setComps(comps.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  return (
    <section className="card" aria-labelledby="jd-h">
      <h2 id="jd-h">Job description and scorecard</h2>
      <ActionFeedback error={act.error} notice={act.notice} />
      {d.lint.length > 0 && (
        <Alert kind="warn">
          <strong>Criteria to review before approval</strong>
          <ul>{d.lint.map((f: any, i: number) => <li key={i}>“{f.text}”: {f.explanation} <em>Suggestion: {f.suggestion}</em></li>)}</ul>
        </Alert>
      )}
      {!editing ? (
        <>
          {r.description_md ? <div className="card-inner"><Markdown text={r.description_md} /></div> : <p className="muted">No description yet.</p>}
          <h3>Scorecard {d.current_scorecard ? `v${d.current_scorecard.version} (${d.current_scorecard.status})` : ''}</h3>
          {d.competencies.length === 0 ? <p className="muted">No competencies yet.</p> : (
            <table className="table">
              <thead><tr><th>Competency</th><th>Why it is job-related</th><th>Rubric anchors (1 to 4)</th></tr></thead>
              <tbody>{d.competencies.map((c: any) => (
                <tr key={c.id}><td><strong>{c.name}</strong><div className="small">{c.description}</div></td><td className="small">{c.job_related_rationale}</td>
                  <td className="small"><ol>{(['1', '2', '3', '4'] as const).map((k) => <li key={k}>{c.rubric[k]}</li>)}</ol></td></tr>
              ))}</tbody>
            </table>
          )}
          <div className="row">
            {canWrite && <button onClick={() => setEditing(true)}>Edit or draft with AI</button>}
            {isHm && r.description_status === 'draft' && (
              <div className="stack-sm" style={{ flex: 1 }}>
                {d.lint.length > 0 && <Field id="ovr" label="Job-related justification to approve despite flags (at least 20 characters)"><input id="ovr" value={override} onChange={(e) => setOverride(e.target.value)} /></Field>}
                <button className="btn-primary" disabled={act.busy || (d.lint.length > 0 && override.trim().length < 20)} onClick={() => act.run(async () => { await api(`/api/requisitions/${r.id}/approve`, { body: override ? { override_reason: override } : {} }); reload(); }, 'Description and scorecard approved.')}>Approve description and scorecard</button>
              </div>
            )}
          </div>
          {d.requisition.description_approved_at && <p className="small muted">Approved {fmtDate(d.requisition.description_approved_at)}</p>}
        </>
      ) : (
        <div className="stack">
          {hasPerm(me, 'ai.run') && (
            <div className="card-inner stack-sm">
              <h3>Draft with AI <AiLabel /></h3>
              <Field id="notes" label="Your notes about the role" hint="What the person will do, the skills needed, team context. Avoid personal traits; focus on the work.">
                <textarea id="notes" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
              <button disabled={act.busy || notes.trim().length < 10} onClick={() => act.run(async () => {
                const res = await api<any>(`/api/requisitions/${r.id}/jd-draft`, { body: { notes } });
                if (res.status !== 'valid' || !res.output) throw new Error(`The draft could not be used safely (${res.validation?.errors?.join('; ') || res.status}). Write it manually below.`);
                setDesc(res.output.description_md); setComps(res.output.competencies); setAiId(res.id); setAiFlags(res.output.flags ?? []);
              }, 'Draft ready. Review and edit everything before saving.')}>{act.busy ? 'Drafting…' : 'Draft description and scorecard'}</button>
              {aiFlags.length > 0 && <Alert kind="warn"><strong>The assistant flagged:</strong><ul>{aiFlags.map((f, i) => <li key={i}>“{f.text}” ({f.category.replace(/_/g, ' ')}): {f.explanation} <em>{f.suggestion}</em></li>)}</ul></Alert>}
            </div>
          )}
          <Field id="desc" label="Description (Markdown: ## headings, - bullets, **bold**)"><textarea id="desc" rows={14} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
          <h3>Competencies</h3>
          {comps.map((c, i) => (
            <fieldset key={i} className="card-inner">
              <legend>Competency {i + 1}</legend>
              <div className="grid grid-2">
                <Field id={`cn-${i}`} label="Name"><input id={`cn-${i}`} value={c.name} onChange={(e) => setComp(i, { name: e.target.value })} /></Field>
                <Field id={`ck-${i}`} label="Keywords (comma separated, used for sourcing only)"><input id={`ck-${i}`} value={c.keywords.join(', ')} onChange={(e) => setComp(i, { keywords: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
                <Field id={`cd-${i}`} label="Description"><textarea id={`cd-${i}`} rows={2} value={c.description} onChange={(e) => setComp(i, { description: e.target.value })} /></Field>
                <Field id={`cr-${i}`} label="Why it is job-related"><textarea id={`cr-${i}`} rows={2} value={c.job_related_rationale} onChange={(e) => setComp(i, { job_related_rationale: e.target.value })} /></Field>
                {(['1', '2', '3', '4'] as const).map((k) => (
                  <Field key={k} id={`ca-${i}-${k}`} label={`Anchor ${k}`}><input id={`ca-${i}-${k}`} value={c.rubric[k]} onChange={(e) => setComp(i, { rubric: { ...c.rubric, [k]: e.target.value } })} /></Field>
                ))}
              </div>
              <button type="button" className="btn-small" onClick={() => setComps(comps.filter((_, k) => k !== i))}>Remove</button>
            </fieldset>
          ))}
          <div className="row">
            <button type="button" onClick={() => setComps([...comps, emptyComp()])}>Add competency</button>
            <button className="btn-primary" disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/requisitions/${r.id}/draft`, { method: 'PUT', body: { description_md: desc, competencies: comps, ai_output_id: aiId } }); setEditing(false); reload(); }, 'Draft saved. The hiring manager can now approve it.')}>Save draft</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

function PlanEditor({ d, reload }: { d: any; reload: () => void }) {
  const r = d.requisition;
  const { me } = useSession();
  const act = useAction();
  const approved = d.current_scorecard?.status === 'approved';
  const comps = approved ? d.competencies : [];
  const [stages, setStages] = useState<Stage[]>(() => d.plan?.stages ?? [{ key: 'screen', name: 'Recruiter screen', duration_minutes: 30, competency_ids: [] }]);
  const [kit, setKit] = useState<any>(d.plan?.kit ?? null);
  const [kitId, setKitId] = useState<string | null>(null);
  const setStage = (i: number, patch: Partial<Stage>) => setStages(stages.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const compName = (id: string) => comps.find((c: any) => c.id === id)?.name ?? id;
  if (!approved) return <section className="card"><h2>Interview plan</h2><p className="muted">Approve the scorecard first. The plan can only use approved competencies.</p></section>;
  const canEdit = hasPerm(me, 'scorecard.approve');
  return (
    <section className="card" aria-labelledby="plan-h">
      <h2 id="plan-h">Interview plan and kit</h2>
      {d.plan && <p className="small muted">Current plan {d.plan.status}{d.plan.approved_at ? ` ${fmtDate(d.plan.approved_at)}` : ''}.</p>}
      <ActionFeedback error={act.error} notice={act.notice} />
      {stages.map((s, i) => (
        <fieldset key={i} className="card-inner" disabled={!canEdit}>
          <legend>Stage {i + 1}</legend>
          <div className="grid grid-3">
            <Field id={`sk-${i}`} label="Key (lowercase)"><input id={`sk-${i}`} value={s.key} onChange={(e) => setStage(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></Field>
            <Field id={`sn-${i}`} label="Name"><input id={`sn-${i}`} value={s.name} onChange={(e) => setStage(i, { name: e.target.value })} /></Field>
            <Field id={`sd-${i}`} label="Minutes"><input id={`sd-${i}`} type="number" min={15} max={240} value={s.duration_minutes} onChange={(e) => setStage(i, { duration_minutes: Number(e.target.value) })} /></Field>
          </div>
          <div role="group" aria-label="Competencies assessed">
            {comps.map((c: any) => (
              <label key={c.id} className="check"><input type="checkbox" checked={s.competency_ids.includes(c.id)} onChange={(e) => setStage(i, { competency_ids: e.target.checked ? [...s.competency_ids, c.id] : s.competency_ids.filter((x) => x !== c.id) })} /> {c.name}</label>
            ))}
          </div>
          <button type="button" className="btn-small" onClick={() => setStages(stages.filter((_, k) => k !== i))}>Remove stage</button>
        </fieldset>
      ))}
      {canEdit && (
        <div className="row">
          <button type="button" onClick={() => setStages([...stages, { key: `stage_${stages.length + 1}`, name: '', duration_minutes: 45, competency_ids: [] }])}>Add stage</button>
          {hasPerm(me, 'ai.run') && (
            <button disabled={act.busy || stages.some((s) => !s.competency_ids.length)} onClick={() => act.run(async () => {
              const res = await api<any>(`/api/requisitions/${r.id}/kit-draft`, { body: { stages: stages.map(({ key, name, competency_ids }) => ({ key, name, competency_ids })) } });
              if (res.status !== 'valid' || !res.output) throw new Error(`The kit could not be used safely (${res.validation?.errors?.join('; ') || res.status}).`);
              setKit(res.output); setKitId(res.id);
            }, 'Kit drafted. Review the questions below.')}>Draft interview kit <AiLabel /></button>
          )}
        </div>
      )}
      {kit && (
        <div className="stack-sm">
          <h3>Interview kit {kitId && <AiLabel />}</h3>
          {kit.stages.map((ks: any) => (
            <div key={ks.stage_key} className="card-inner">
              <h4>{stages.find((s) => s.key === ks.stage_key)?.name ?? ks.stage_key}</h4>
              <ol>{ks.questions.map((q: any, i: number) => (
                <li key={i}><strong>{q.question}</strong> <span className="small muted">({compName(q.competency_id)})</span>
                  {q.follow_ups.length > 0 && <ul className="small">{q.follow_ups.map((f: string, k: number) => <li key={k}>{f}</li>)}</ul>}
                </li>
              ))}</ol>
            </div>
          ))}
          {kit.debrief_template?.length > 0 && <details><summary>Debrief template</summary><ul>{kit.debrief_template.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></details>}
        </div>
      )}
      {canEdit && (
        <button className="btn-primary" disabled={act.busy || stages.some((s) => !s.competency_ids.length || !s.name)} onClick={() => act.run(async () => {
          await api(`/api/requisitions/${r.id}/plan`, { method: 'PUT', body: { stages, kit: kit ?? {}, ai_output_id: kitId } }); reload();
        }, 'Interview plan approved.')}>Approve interview plan</button>
      )}
    </section>
  );
}
