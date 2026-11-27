-- 0003_rls: Row-level security as defence in depth for tenant isolation.
-- The application already scopes every query by org_id. These policies apply when the
-- application connects as a NON-OWNER role (see docs/DEPLOYMENT.md). The app sets
-- `app.org_id` per transaction; maintenance jobs set `app.bypass_rls = 'on'`.
do $$
declare t text;
begin
  foreach t in array array[
    'users','user_roles','sessions','jurisdiction_policies','retention_policies','notices','requisitions',
    'scorecards','competencies','candidates','applications','resumes','application_events','approvals',
    'consents','self_identifications','accommodation_requests','interview_plans','interviews','feedback',
    'messages','outbox','offers','tasks','integrations','ai_use_cases','model_versions','ai_outputs',
    'audit_events','incidents','data_subject_requests','approved_sources','talent_pool_prospects','outreach_drafts'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant_isolation on %I using (
        current_setting('app.bypass_rls', true) = 'on'
        or org_id::text = current_setting('app.org_id', true))$p$, t);
  end loop;
end $$;
