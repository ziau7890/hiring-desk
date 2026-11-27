-- 0002_ai_governance: integrations, AI governance, audit, retention operations, sourcing, idempotency.

create table integrations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  kind text not null check (kind in ('email','calendar','job_board','llm','identity','storage')),
  provider text not null,
  status text not null default 'mock' check (status in ('mock','configured','error','disabled')),
  config jsonb not null default '{}'::jsonb,   -- non-secret settings only
  secret_env_var text,                         -- NAME of the env var holding the secret, never the secret
  updated_at timestamptz not null default now(),
  unique (org_id, kind)
);

create table ai_use_cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  key text not null,
  name text not null,
  agent text not null,
  purpose text not null,
  candidate_impact text not null,          -- none | indirect (decision support) | communication
  human_oversight text not null,
  data_categories text[] not null,
  prohibited_uses text[] not null,
  status text not null default 'active' check (status in ('active','paused','retired')),
  owner_id uuid references users(id),
  last_reviewed_at timestamptz,
  unique (org_id, key)
);

create table model_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  provider text not null,
  model text not null,
  status text not null default 'approved' check (status in ('candidate','approved','retired')),
  approved_by uuid references users(id),
  approved_at timestamptz,
  notes text,
  unique (org_id, provider, model)
);

create table prompt_templates (
  key text not null,
  version int not null,
  agent text not null,
  sha256 text not null,
  body text not null,
  created_at timestamptz not null default now(),
  primary key (key, version)
);

create table ai_outputs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  use_case_key text not null,
  feature text not null,
  agent text not null,
  purpose text not null,
  actor_id uuid references users(id),
  actor_type text not null check (actor_type in ('user','system','candidate')),
  provider text not null,
  model text not null,
  prompt_key text not null,
  prompt_version int not null,
  policy_code text not null,
  policy_version int not null,
  subject_type text,
  subject_id uuid,
  input_refs jsonb not null,           -- [{type,id,field}] — references, not raw content
  redactions jsonb not null default '[]'::jsonb,
  injection_flags jsonb not null default '[]'::jsonb,
  output jsonb,
  validation jsonb not null,           -- {valid, errors[], dropped_claims[], guardrail_hits[]}
  status text not null check (status in ('valid','rejected','fallback','error')),
  confidence text,                      -- low | medium | high (model-reported, validated)
  attempts int not null default 1,
  latency_ms int not null,
  tokens_in int,
  tokens_out int,
  cost_usd numeric(10,5),
  disposition text not null default 'pending' check (disposition in ('pending','accepted','edited','rejected','not_applicable')),
  disposition_by uuid references users(id),
  disposition_at timestamptz,
  disposition_note text,
  corrected_output jsonb,
  created_at timestamptz not null default now()
);
create index ai_outputs_subject on ai_outputs(org_id, subject_type, subject_id);

-- Append-only, hash-chained audit log (per organization).
create table audit_events (
  seq bigserial primary key,
  id uuid not null default gen_random_uuid() unique,
  org_id uuid not null references organizations(id) on delete cascade,
  actor_id uuid,
  actor_type text not null,          -- user | system | candidate | ai
  action text not null,
  entity_type text not null,
  entity_id text,
  data jsonb not null default '{}'::jsonb,
  data_digest text not null,         -- sha256 of canonical data; survives pseudonymisation of `data`
  redacted_at timestamptz,
  request_id text,
  prev_hash text not null,
  hash text not null,
  created_at timestamptz not null default now()
);
create index audit_org_seq on audit_events(org_id, seq);
create or replace function audit_events_no_update() returns trigger language plpgsql as $$
begin
  -- Only the pseudonymisation path (setting app.audit_redact) may rewrite data, and never hashes.
  if tg_op = 'DELETE' then raise exception 'audit_events is append-only'; end if;
  if current_setting('app.audit_redact', true) is distinct from 'on' then
    raise exception 'audit_events is append-only';
  end if;
  if new.hash <> old.hash or new.prev_hash <> old.prev_hash or new.data_digest <> old.data_digest then
    raise exception 'audit hash fields are immutable';
  end if;
  return new;
end $$;
create trigger audit_events_append_only before update or delete on audit_events
  for each row execute function audit_events_no_update();

create table evaluation_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations(id) on delete cascade,
  suite text not null,
  provider text not null,
  model text not null,
  prompt_versions jsonb not null,
  total int not null,
  passed int not null,
  failed int not null,
  results jsonb not null,
  started_at timestamptz not null,
  finished_at timestamptz not null
);

create table incidents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  title text not null,
  severity text not null check (severity in ('low','medium','high','critical')),
  status text not null default 'open' check (status in ('open','investigating','resolved')),
  description text not null,
  ai_output_id uuid references ai_outputs(id),
  reported_by uuid references users(id),
  resolution text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table data_subject_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  candidate_id uuid references candidates(id) on delete set null,
  type text not null check (type in ('export','delete','correct')),
  status text not null default 'received' check (status in ('received','in_progress','completed','rejected')),
  requested_via text not null,           -- status_page | staff
  details text,
  due_at timestamptz not null,
  completed_by uuid references users(id),
  completed_at timestamptz,
  result jsonb,
  created_at timestamptz not null default now()
);

create table approved_sources (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  key text not null,
  name text not null,
  approved boolean not null default false,
  lawful_basis text not null,
  approved_by uuid references users(id),
  unique (org_id, key)
);

create table talent_pool_prospects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  source_key text not null,
  name_enc text not null,
  email_enc text,
  email_hash text,
  headline text not null,
  skills text[] not null default '{}',
  location text,
  opted_out boolean not null default false,
  contact_count int not null default 0,
  last_contacted_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table outreach_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  prospect_id uuid not null references talent_pool_prospects(id) on delete cascade,
  requisition_id uuid not null references requisitions(id) on delete cascade,
  subject text not null,
  body text not null,
  status text not null default 'pending_approval' check (status in ('pending_approval','approved','sent','rejected')),
  ai_output_id uuid references ai_outputs(id),
  created_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

create table idempotency_keys (
  scope text not null,         -- org id or 'public'
  key text not null,
  route text not null,
  request_hash text not null,
  status_code int not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (scope, key, route)
);
