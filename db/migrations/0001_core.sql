-- 0001_core: tenancy, identity, RBAC, requisitions, candidates, applications, interviews.
-- All tenant tables carry org_id. Sensitive personal data is stored in *_enc columns
-- (AES-256-GCM ciphertext produced by the application; see src/server/security/crypto.ts).

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  settings jsonb not null default '{}'::jsonb,
  secondary_use_enabled boolean not null default false,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

-- Global role and permission catalog. Assignment is per organization (user_roles).
create table roles (
  key text primary key,
  name text not null,
  description text not null
);
create table permissions (
  key text primary key,
  description text not null
);
create table role_permissions (
  role_key text not null references roles(key) on delete cascade,
  permission_key text not null references permissions(key) on delete cascade,
  primary key (role_key, permission_key)
);

create table users (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  email text not null,
  name text not null,
  timezone text not null default 'UTC',
  status text not null default 'active' check (status in ('active','suspended')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, email)
);
create table user_roles (
  org_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role_key text not null references roles(key),
  primary key (user_id, role_key)
);
create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table jurisdiction_policies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  code text not null,
  name text not null,
  version int not null default 1,
  config jsonb not null,
  is_example boolean not null default true,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  unique (org_id, code)
);

create table retention_policies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  data_category text not null,           -- candidate_pii | resume | ai_output | audit_event | self_id | accommodation
  jurisdiction_code text,                -- null = applies to all
  retention_days int not null check (retention_days > 0),
  action text not null check (action in ('delete','anonymize')),
  version int not null default 1,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table notices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  kind text not null check (kind in ('privacy','ai_disclosure','self_id','accommodation')),
  jurisdiction_code text not null default 'DEFAULT',
  version int not null,
  title text not null,
  body text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, kind, jurisdiction_code, version)
);

create table requisitions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  title text not null,
  slug text not null,
  department text not null,
  location text not null,
  remote_policy text not null default 'onsite' check (remote_policy in ('onsite','hybrid','remote')),
  employment_type text not null default 'full_time',
  jurisdiction_code text not null default 'DEFAULT',
  status text not null default 'draft' check (status in ('draft','open','paused','closed')),
  hiring_manager_id uuid references users(id),
  recruiter_id uuid references users(id),
  description_md text not null default '',
  description_status text not null default 'draft' check (description_status in ('draft','approved')),
  description_approved_by uuid references users(id),
  description_approved_at timestamptz,
  salary_range text,
  questions jsonb not null default '[]'::jsonb,
  opened_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, slug)
);

create table scorecards (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  version int not null default 1,
  status text not null default 'draft' check (status in ('draft','approved','superseded')),
  approved_by uuid references users(id),
  approved_at timestamptz,
  ai_output_id uuid,
  created_at timestamptz not null default now()
);
create table competencies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  scorecard_id uuid not null references scorecards(id) on delete cascade,
  name text not null,
  description text not null,
  job_related_rationale text not null,
  keywords text[] not null default '{}',
  weight int not null default 1,
  rubric jsonb not null,                 -- {"1": "...", "2": "...", "3": "...", "4": "..."} behavioural anchors
  position int not null default 0
);

create table candidates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  full_name_enc text,
  email_enc text,
  email_hash text,                        -- HMAC-SHA256 for matching without decrypting
  phone_enc text,
  phone_hash text,
  name_hash text,
  location text,
  timezone text not null default 'UTC',
  possible_duplicate_of uuid references candidates(id),
  duplicate_reason text,
  is_demo boolean not null default false,
  erased_at timestamptz,
  created_at timestamptz not null default now()
);
create index candidates_email_hash on candidates(org_id, email_hash);

create table applications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  stage text not null default 'applied'
    check (stage in ('applied','screening','interviewing','offer','hired','rejected','withdrawn')),
  status_token_hash text not null unique,
  answers_enc text,
  source text not null default 'careers_site',
  human_review_only boolean not null default false,   -- candidate asked that no AI summary be used
  stage_entered_at timestamptz not null default now(),
  first_response_at timestamptz,
  final_disposition_at timestamptz,
  legal_hold boolean not null default false,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index applications_req on applications(org_id, requisition_id, stage);

create table resumes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  filename text not null,
  mime text not null,
  size_bytes int not null,
  storage_key text,
  text_enc text,
  sha256 text not null,
  created_at timestamptz not null default now()
);

create table application_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  type text not null,              -- created | stage_changed | message_sent | interview_scheduled | feedback_submitted | withdrawn
  from_stage text,
  to_stage text,
  actor_id uuid references users(id),
  data jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index application_events_app on application_events(org_id, application_id, at);

-- Every candidate-impacting human decision.
create table approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  subject_type text not null default 'application',
  subject_id uuid not null,
  action text not null,     -- advance | reject | offer | hire | send_message | outreach | reconsider | approve_offer
  from_stage text,
  to_stage text,
  actor_id uuid not null references users(id),
  actor_roles text[] not null,
  reason text not null check (length(reason) >= 10),
  evidence jsonb not null,  -- [{type, id, note}]
  ai_output_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create table consents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid references candidates(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  notice_id uuid not null references notices(id),
  notice_kind text not null,
  notice_version int not null,
  granted boolean not null,
  created_at timestamptz not null default now()
);

-- Voluntary self-identification. Separate table, encrypted, never joined into selection or AI inputs.
create table self_identifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  data_enc text not null,
  created_at timestamptz not null default now()
);

create table accommodation_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  candidate_id uuid references candidates(id) on delete cascade,
  details_enc text not null,
  status text not null default 'open' check (status in ('open','in_progress','resolved')),
  assigned_to uuid references users(id),
  resolution_enc text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table interview_plans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  scorecard_id uuid not null references scorecards(id),
  stages jsonb not null,          -- [{key,name,duration_minutes,competency_ids,interviewer_ids}]
  kit jsonb not null default '{}'::jsonb,   -- interview kit per stage (questions, follow-ups, anchors)
  status text not null default 'draft' check (status in ('draft','approved')),
  approved_by uuid references users(id),
  approved_at timestamptz,
  ai_output_id uuid,
  created_at timestamptz not null default now()
);

create table interviews (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  plan_stage_key text not null,
  interviewer_id uuid not null references users(id),
  starts_at timestamptz,
  ends_at timestamptz,
  candidate_timezone text not null,
  interviewer_timezone text not null,
  location text not null default 'Video call (link sent on confirmation)',
  status text not null default 'proposed' check (status in ('proposed','scheduled','completed','cancelled')),
  proposed_slots jsonb not null default '[]'::jsonb,
  feedback_due_at timestamptz,
  calendar_event_id text,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table feedback (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  interview_id uuid not null references interviews(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  interviewer_id uuid not null references users(id),
  ratings jsonb not null default '[]'::jsonb,   -- [{competency_id, score (1-4) | null, evidence}]
  notes_enc text,
  status text not null default 'draft' check (status in ('draft','submitted')),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (interview_id, interviewer_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  direction text not null check (direction in ('outbound','inbound')),
  kind text not null default 'general',   -- acknowledgement | status_update | scheduling | reminder | faq | general | reconsideration
  subject text not null,
  body text not null,
  status text not null check (status in ('received','draft','pending_approval','approved','sent','failed','escalated')),
  requires_approval boolean not null default false,
  ai_output_id uuid,
  created_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  message_id uuid references messages(id) on delete set null,
  to_enc text not null,
  subject text not null,
  body text not null,
  provider text not null,
  status text not null default 'queued' check (status in ('queued','sent','failed')),
  attempts int not null default 0,
  last_error text,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create table offers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  status text not null default 'draft'
    check (status in ('draft','pending_approval','approved','extended','accepted','declined','withdrawn')),
  details_enc text not null,
  created_by uuid not null references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  application_id uuid references applications(id) on delete cascade,
  requisition_id uuid references requisitions(id) on delete cascade,
  assignee_id uuid references users(id),
  type text not null,    -- review_application | schedule | feedback_due | accommodation | reconsideration | escalation | dsr | approve_message
  title text not null,
  priority text not null default 'normal' check (priority in ('low','normal','high')),
  due_at timestamptz,
  status text not null default 'open' check (status in ('open','done','cancelled')),
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index tasks_assignee on tasks(org_id, assignee_id, status);
