import { useEffect, useRef, type ReactNode } from 'react';
import type { ApiError } from '../lib/api';

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" /> <span>{label}</span>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: ApiError | Error | null; onRetry?: () => void }) {
  const status = (error as ApiError | null)?.status;
  if (status === 401) return <PermissionDenied signIn />;
  if (status === 403) return <PermissionDenied />;
  if (status === 404) return <div className="state" role="alert"><h2>Not found</h2><p>This item does not exist or you do not have access to it.</p></div>;
  return (
    <div className="state" role="alert">
      <h2>Something went wrong</h2>
      <p>{error?.message ?? 'Please try again.'}</p>
      {(error as ApiError | null)?.body?.requestId && <p className="small">Reference: <span className="mono">{(error as ApiError).body.requestId}</span></p>}
      {onRetry && <button onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function PermissionDenied({ signIn }: { signIn?: boolean }) {
  return (
    <div className="state" role="alert">
      <h2>{signIn ? 'Please sign in' : 'You do not have access to this'}</h2>
      <p>{signIn ? 'Your session may have expired.' : 'Your role does not include this permission. Ask an administrator if you need it.'}</p>
      {signIn && <a className="btn btn-primary" href="/login">Sign in</a>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

/** Generic data boundary: loading, error with retry, or content. */
export function Async<T>({ state, children, empty }: { state: { data: T | null; error: any; loading: boolean; reload: () => void }; children: (d: T) => ReactNode; empty?: (d: T) => boolean }) {
  if (state.loading && !state.data) return <Loading />;
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Loading />;
  if (empty && empty(state.data)) return <Empty title="Nothing here yet" />;
  return <>{children(state.data)}</>;
}

export function AiLabel({ title = 'AI-assisted' }: { title?: string }) {
  return (
    <span className="ai-label" title="Generated with AI assistance. A person must review it; it is not a decision.">
      <span aria-hidden="true">✦</span> {title}
    </span>
  );
}

export function DemoBadge({ show }: { show?: boolean }) {
  return show ? <span className="badge badge-demo">DEMO DATA</span> : null;
}

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'ok' | 'warn' | 'err'; children: ReactNode }) {
  return <div className={`alert alert-${kind}`} role={kind === 'err' ? 'alert' : 'status'}>{children}</div>;
}

export function ActionFeedback({ error, notice }: { error: string | null; notice: string | null }) {
  return (
    <div aria-live="polite">
      {error && <Alert kind="err">{error}</Alert>}
      {notice && <Alert kind="ok">{notice}</Alert>}
    </div>
  );
}

const STAGE_TONE: Record<string, string> = { applied: 'badge-info', screening: 'badge-info', interviewing: 'badge-info', offer: 'badge-warn', hired: 'badge-ok', rejected: '', withdrawn: '' };
export function StageBadge({ stage, label }: { stage: string; label?: string }) {
  return <span className={`badge ${STAGE_TONE[stage] ?? ''}`}>{label ?? stage}</span>;
}

/** Native <dialog> confirmation (no window.confirm; keyboard and screen-reader friendly). */
export function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onCancel, danger }: { open: boolean; title: string; children: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void; danger?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onCancel(); }} aria-labelledby="dlg-title">
      <h2 id="dlg-title">{title}</h2>
      <div>{children}</div>
      <div className="row" style={{ marginTop: 16 }}>
        <button className={danger ? 'btn-danger' : 'btn-primary'} onClick={onConfirm}>{confirmLabel}</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </dialog>
  );
}

/** Tiny, safe markdown renderer for job descriptions (headings, bullets, bold). No raw HTML. */
export function Markdown({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>));
  return (
    <div className="md">
      {blocks.map((b, i) => {
        const lines = b.split('\n');
        if (b.startsWith('### ')) return <h3 key={i}>{b.slice(4)}</h3>;
        if (b.startsWith('## ')) return <h2 key={i}>{b.slice(3)}</h2>;
        if (lines.every((l) => l.startsWith('- '))) return <ul key={i}>{lines.map((l, k) => <li key={k}>{inline(l.slice(2))}</li>)}</ul>;
        return <p key={i}>{inline(b)}</p>;
      })}
    </div>
  );
}

export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}{hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}</label>
      {children}
      {error && <div className="field-error" id={`${id}-error`}>{error}</div>}
    </div>
  );
}
