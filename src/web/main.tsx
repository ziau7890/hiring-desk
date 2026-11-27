import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import './styles.css';
import { PRODUCT_NAME } from '../shared/brand';
import { SessionProvider, useSession, hasPerm } from './lib/session';
import { api } from './lib/api';
import { CareersPage, JobPage } from './pages/careers';
import { ApplyPage, ConfirmationPage } from './pages/apply';
import { StatusPage } from './pages/status';
import { LoginPage } from './pages/login';
import { RecruiterHome, PipelinePage, SourcingPage, AccommodationsPage } from './pages/recruiter';
import { ApplicationPage } from './pages/application';
import { ManagerHome, ManagerRequisitionPage } from './pages/manager';
import { InterviewerHome, InterviewWorkspacePage } from './pages/interviewer';
import { AdminPage } from './pages/admin';
import { AnalyticsPage } from './pages/analytics';
import { PermissionDenied, Loading } from './components/ui';

function TitleSync() {
  const loc = useLocation();
  useEffect(() => {
    document.title = PRODUCT_NAME;
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [loc.pathname]);
  return null;
}

function StaffNav() {
  const { me, reload } = useSession();
  const nav = useNavigate();
  if (!me?.user) return <div className="userbox"><Link to="/login">Staff sign in</Link></div>;
  const p = (x: string) => hasPerm(me, x);
  return (
    <>
      <nav className="nav" aria-label="Workspaces">
        {p('application.read_all') && p('message.draft') && <NavLink to="/recruiter">Recruiting</NavLink>}
        {p('req.approve_description') && <NavLink to="/manager">Hiring manager</NavLink>}
        {p('feedback.submit') && <NavLink to="/interviewer">My interviews</NavLink>}
        {p('analytics.read') && <NavLink to="/analytics">Analytics</NavLink>}
        {(p('admin.users') || p('audit.read') || p('admin.ai_register')) && <NavLink to="/admin">Admin</NavLink>}
        <NavLink to="/careers">Careers site</NavLink>
      </nav>
      <div className="userbox">
        <span>{me.user.name} · {me.org?.name}</span>
        <button className="btn-small" onClick={async () => { await api('/api/auth/logout', { body: {} }); reload(); nav('/login'); }}>Sign out</button>
      </div>
    </>
  );
}

function Shell() {
  const loc = useLocation();
  const candidateFacing = /^\/($|careers|status|apply)/.test(loc.pathname);
  const { me } = useSession();
  return (
    <>
      <a className="skip-link" href="#main">Skip to main content</a>
      <div className="demo-banner">Demonstration environment. All people and organizations shown are fictional (DEMO DATA).</div>
      <header className="topbar">
        <div className="topbar-inner">
          <Link className="brand" to={candidateFacing ? '/careers' : '/'}>{PRODUCT_NAME}{candidateFacing && me?.org ? '' : ''}</Link>
          {candidateFacing && !me?.user ? <nav className="nav" aria-label="Main"><NavLink to="/careers">Open roles</NavLink></nav> : <StaffNav />}
        </div>
      </header>
      <TitleSync />
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/careers" element={<CareersPage />} />
          <Route path="/careers/:slug" element={<JobPage />} />
          <Route path="/careers/:slug/apply" element={<ApplyPage />} />
          <Route path="/apply/confirmation" element={<ConfirmationPage />} />
          <Route path="/status/:token" element={<StatusPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/recruiter" element={<Staff><RecruiterHome /></Staff>} />
          <Route path="/recruiter/req/:id" element={<Staff><PipelinePage /></Staff>} />
          <Route path="/recruiter/sourcing" element={<Staff><SourcingPage /></Staff>} />
          <Route path="/recruiter/accommodations" element={<Staff><AccommodationsPage /></Staff>} />
          <Route path="/applications/:id" element={<Staff><ApplicationPage /></Staff>} />
          <Route path="/manager" element={<Staff><ManagerHome /></Staff>} />
          <Route path="/manager/req/:id" element={<Staff><ManagerRequisitionPage /></Staff>} />
          <Route path="/interviewer" element={<Staff><InterviewerHome /></Staff>} />
          <Route path="/interviewer/:id" element={<Staff><InterviewWorkspacePage /></Staff>} />
          <Route path="/analytics" element={<Staff><AnalyticsPage /></Staff>} />
          <Route path="/admin" element={<Staff><AdminPage /></Staff>} />
          <Route path="*" element={<div className="state"><h1>Page not found</h1><Link to="/careers">Go to open roles</Link></div>} />
        </Routes>
      </main>
    </>
  );
}

function Staff({ children }: { children: React.ReactNode }) {
  const { me, loading } = useSession();
  if (loading && !me) return <Loading />;
  if (!me?.user) return <PermissionDenied signIn />;
  return <>{children}</>;
}

function Home() {
  const { me, loading } = useSession();
  const nav = useNavigate();
  useEffect(() => {
    if (loading) return;
    const p = (x: string) => hasPerm(me, x);
    if (!me?.user) nav('/careers', { replace: true });
    else if (p('application.read_all') && p('message.draft')) nav('/recruiter', { replace: true });
    else if (p('req.approve_description')) nav('/manager', { replace: true });
    else if (p('feedback.submit')) nav('/interviewer', { replace: true });
    else if (p('admin.users') || p('audit.read')) nav('/admin', { replace: true });
    else if (p('analytics.read')) nav('/analytics', { replace: true });
  }, [me, loading, nav]);
  return <Loading />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <Shell />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
