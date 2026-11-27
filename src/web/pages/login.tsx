import { useNavigate } from 'react-router-dom';
import { useApi, useAction } from '../lib/hooks';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { ActionFeedback, Alert, Async } from '../components/ui';

const ROLE_LABEL: Record<string, string> = { org_admin: 'Admin', recruiter: 'Recruiter', hiring_manager: 'Hiring manager', interviewer: 'Interviewer', compliance: 'Compliance', analyst: 'Analyst' };

export function LoginPage() {
  const { me, reload } = useSession();
  const nav = useNavigate();
  const act = useAction();
  const devMode = me?.authMode === 'dev';
  const users = useApi<any[]>(devMode ? '/api/auth/dev-users' : null, [devMode]);

  if (me && !devMode) {
    return (
      <div className="stack" style={{ maxWidth: 560 }}>
        <h1>Staff sign in</h1>
        <p>Sign in with your organisation account.</p>
        <a className="btn btn-primary" href="/api/auth/oidc/start">Continue with single sign-on</a>
        <p className="small muted">Single sign-on must be configured by your administrator (see docs/CONFIGURATION.md).</p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <h1>Staff sign in (demo)</h1>
      <Alert kind="warn">Development sign-in: pick a fictional demo user. This mode is refused when NODE_ENV=production.</Alert>
      <ActionFeedback error={act.error} notice={act.notice} />
      <Async state={users}>
        {(list) => (
          <ul className="grid grid-2 list-plain">
            {list.map((u) => (
              <li key={u.id}>
                <button className="card card-link" style={{ width: '100%', textAlign: 'left' }} disabled={act.busy}
                  onClick={() => act.run(async () => { await api('/api/auth/dev-login', { body: { userId: u.id } }); reload(); nav('/'); })}>
                  <strong>{u.name}</strong>
                  <div className="small muted">{u.org_name} · {u.roles.map((r: string) => ROLE_LABEL[r] ?? r).join(', ')} · {u.timezone}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Async>
    </div>
  );
}
