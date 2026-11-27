-- KnackAgentry schema (from KnackHook Assist build spec v3.1, sections 8 and 10)
-- Isolation: every client-data table has organization_id NOT NULL and row-level security.
-- The API runs each request in a transaction with SET LOCAL ROLE knack_app plus app.user_id / app.role / app.org_id.
-- Nothing is hard-deleted: knack_app has no DELETE grant.

create extension if not exists pgcrypto;

-- UUIDv7 (sortable), portable to PostgreSQL versions without a built-in uuidv7()
create or replace function uuid_v7() returns uuid language plpgsql volatile as $$
declare
  ts bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  b bytea := gen_random_bytes(16);
begin
  b := set_byte(b, 0, ((ts >> 40) & 255)::int);
  b := set_byte(b, 1, ((ts >> 32) & 255)::int);
  b := set_byte(b, 2, ((ts >> 24) & 255)::int);
  b := set_byte(b, 3, ((ts >> 16) & 255)::int);
  b := set_byte(b, 4, ((ts >> 8) & 255)::int);
  b := set_byte(b, 5, (ts & 255)::int);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);
  return encode(b, 'hex')::uuid;
end $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'knack_app') then
    create role knack_app nologin;
  end if;
end $$;
grant knack_app to current_user;

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ───────────── Staff (platform, no RLS) ─────────────
create table staff_users (
  id uuid primary key default uuid_v7(),
  email text not null unique,
  name text not null,
  role text not null check (role in ('admin','reviewer','technician','sales','contracts')),
  cognito_sub text unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ───────────── Library (versioned reference data, no RLS) ─────────────
create table library_versions (
  version text primary key,
  published_at timestamptz not null default now(),
  note text
);
create table standards (
  id text primary key,                 -- e.g. CIS-IG1, CPG2, CSF2, RCW-42.56
  name text not null,
  version text not null,
  always_on boolean not null default false,
  note text
);
create table sector_triggers (
  key text primary key,                -- wa_public_agency, wa_pii, card_payments, ...
  label text not null,
  standard_ids text[] not null,
  note text,
  sort int not null default 0
);
create table remediation_tasks (
  id text primary key,                 -- T-MFA, T-BACKUP ...
  title text not null,
  area text not null,
  effort_hours numeric not null,
  owner_role text not null,
  proof text not null,
  lane int not null default 1 check (lane between 1 and 3),
  needs_client_ok boolean not null default false,
  gap_title text not null
);
create table requirements (
  id text primary key,                 -- CIS-6.3, CPG-2.H ...
  standard_id text not null references standards(id),
  title text not null,
  area text not null,
  question_ids text[] not null default '{}',
  check_ids text[] not null default '{}',
  remediation_task_id text references remediation_tasks(id),
  severity text not null default 'medium' check (severity in ('critical','high','medium','low'))
);
create table applicability_rules (
  id text primary key,
  trigger_key text references sector_triggers(key),
  standard_id text not null references standards(id),
  note text
);
create table price_table (
  sku text primary key,
  name text not null,
  price numeric(12,2),                 -- null = quote / source needed
  unit text not null,
  vendor text not null default 'Microsoft',
  checked_on date not null,
  source text not null
);
create table question_bank (
  id text primary key,                 -- Q01.1
  version text not null,
  section int not null check (section between 1 and 15),
  section_title text not null,
  sort int not null,
  text text not null,
  kind text not null check (kind in ('single','multi','text','number')),
  options jsonb not null default '[]',
  why text,
  rule_ids text[] not null default '{}',
  is_consent boolean not null default false
);
create table prompt_versions (
  id text primary key,                 -- gap-explain@3
  task text not null,
  model text not null,
  created_at timestamptz not null default now(),
  note text
);

-- ───────────── Organizations ─────────────
create table organizations (
  id uuid primary key default uuid_v7(),
  name text not null,
  type text not null,
  state text not null default 'WA',
  staff_count int,
  domain text,
  stage text not null default 'invited' check (stage in ('invited','intake','analysis','proposal','approved','plan','supported','declined','closed_no_response')),
  triggers jsonb not null default '{}',
  is_sample boolean not null default false,
  monthly_hours numeric not null default 0,
  next_recheck_on date,
  last_activity_at timestamptz not null default now(),
  created_by uuid references staff_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create trigger organizations_touch before update on organizations for each row execute function touch_updated_at();

create table staff_assignments (
  staff_user_id uuid not null references staff_users(id),
  organization_id uuid not null references organizations(id),
  created_at timestamptz not null default now(),
  primary key (staff_user_id, organization_id)
);

create table contacts (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  name text not null,
  email text,
  phone text,
  title text,
  role text not null default 'contact' check (role in ('contact','approver','records_officer','staff','lead','other')),
  can_approve boolean not null default false,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

-- Per-client human references: INT-, APR-, SD-, PR-, INC-
create table org_sequences (
  organization_id uuid not null references organizations(id),
  prefix text not null,
  next_value int not null default 1,
  primary key (organization_id, prefix)
);
create or replace function next_ref(org uuid, pfx text) returns text language plpgsql as $$
declare v int;
begin
  insert into org_sequences (organization_id, prefix, next_value) values (org, pfx, 2)
  on conflict (organization_id, prefix) do update set next_value = org_sequences.next_value + 1
  returning next_value - 1 into v;
  return pfx || '-' || lpad(v::text, 2, '0');
end $$;

-- ───────────── Secure links (8.4) ─────────────
create table client_links (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  contact_id uuid references contacts(id),
  purpose text not null check (purpose in ('intake','approve','step_ok','request')),
  token_hash bytea not null unique,
  status text not null default 'sent' check (status in ('sent','opened','in_progress','submitted','awaiting_decision','active','expired','revoked')),
  expires_at timestamptz,
  max_uses int,
  uses int not null default 0,
  settings jsonb not null default '{}',
  ref_id uuid,                         -- proposal id / plan step id the link acts on
  created_by uuid references staff_users(id),
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  last_activity_at timestamptz,
  progress int not null default 0,
  submitted_at timestamptz,
  revoked_at timestamptz,
  replaced_by uuid references client_links(id)
);
create index on client_links (organization_id, status);

create table link_events (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  link_id uuid not null references client_links(id),
  kind text not null check (kind in ('created','emailed','opened','code_sent','code_failed','code_locked','verified','saved','submitted','approved','revoked','resent','expired')),
  ip text,
  user_agent text,
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index on link_events (link_id, at);

create table link_codes (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  link_id uuid not null references client_links(id),
  code_hash bytea not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  locked_until timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table portal_sessions (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  link_id uuid not null references client_links(id),
  session_hash bytea not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- ───────────── Intake ─────────────
create table evidence (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  code text not null,                  -- ev_* id cited by rules and AI
  kind text not null check (kind in ('scan','document','said')),
  label text not null,
  file_key text,
  page int,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (organization_id, code)
);

create table intake_answers (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  question_id text not null references question_bank(id),
  value jsonb,                         -- string | string[] | 'not_sure'
  source text not null default 'said' check (source in ('scan','document','said')),
  evidence_code text,
  status text check (status in ('gap','partial','in_place','noted')),
  proposed boolean not null default false,   -- proposed by AI from a document; needs a person to confirm
  confirmed_by uuid references staff_users(id),
  updated_by text,
  updated_at timestamptz not null default now(),
  unique (organization_id, question_id)
);

create table intake_state (
  organization_id uuid primary key references organizations(id),
  version int not null default 0,      -- optimistic concurrency for autosave (409 on stale)
  current_section int not null default 1,
  question_bank_version text not null,
  confirmed_at timestamptz,
  confirmed_by uuid references staff_users(id)
);

create table intake_submissions (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  question_bank_version text not null,
  reference text not null,
  answers jsonb not null,
  submitted_at timestamptz not null default now()
);

create table scan_consents (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  domain text not null,
  consented_by text not null,
  consented_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (organization_id, domain)
);

create table scan_results (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  domain text not null,
  kind text not null check (kind in ('mail','spf','dmarc','dkim','realm','rdap','tls')),
  normalized jsonb not null,
  raw_s3_key text,
  evidence_code text,
  scanned_at timestamptz not null default now()
);

-- ───────────── Analysis ─────────────
create table analysis_runs (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  library_version text not null references library_versions(version),
  kind text not null default 'initial' check (kind in ('initial','recheck')),
  started_by uuid references staff_users(id),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  coverage numeric(5,2),
  in_scope int,
  standards text[] not null default '{}'
);

create table requirement_results (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  run_id uuid not null references analysis_runs(id),
  requirement_id text not null references requirements(id),
  result text not null check (result in ('covered','partial','missed','not_applicable')),
  evidence_codes text[] not null default '{}'
);

create table gaps (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  run_id uuid not null references analysis_runs(id),
  code text not null,
  title text not null,
  area text not null,
  severity text not null check (severity in ('critical','high','medium','low')),
  priority int not null,
  remediation_task_id text references remediation_tasks(id),
  requirement_ids text[] not null default '{}',
  evidence_codes text[] not null default '{}',
  status text not null default 'open' check (status in ('open','partial','closed')),
  created_at timestamptz not null default now()
);

create table gap_items (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  gap_id uuid not null references gaps(id),
  explanation text not null,
  fix text not null,
  effort text,
  owner text,
  cited_ids text[] not null default '{}',
  confidence numeric(3,2) not null,
  decision text not null default 'pending' check (decision in ('pending','accepted','edited','rejected')),
  edited_text text,
  decided_by uuid references staff_users(id),
  decided_at timestamptz,
  prompt_version text,
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);

-- ───────────── Proposal and approval ─────────────
create table proposals (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  run_id uuid references analysis_runs(id),
  version int not null default 1,
  library_version text references library_versions(version),
  size_tier text not null,
  status text not null default 'draft' check (status in ('draft','signed','sent','approved','board','changes_requested','superseded')),
  selected_option text,
  narrative jsonb not null default '{}',
  signed_by uuid references staff_users(id),
  signed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger proposals_touch before update on proposals for each row execute function touch_updated_at();

create table options (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  proposal_id uuid not null references proposals(id),
  key text not null check (key in ('A','B','C')),
  title text not null,
  summary text,
  gaps_closed int not null,
  coverage_after numeric(5,2) not null,
  ms_monthly numeric(12,2) not null,
  setup numeric(12,2) not null,
  monthly numeric(12,2) not null,
  timeline text not null,
  unique (proposal_id, key)
);

create table option_lines (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  option_id uuid not null references options(id),
  sku text not null references price_table(sku),
  qty numeric not null,
  gaps_closed text[] not null default '{}',
  note text,
  sort int not null default 0
);

create table proposal_checks (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  proposal_id uuid not null references proposals(id),
  code text not null,
  label text not null,
  passed boolean not null,
  detail text,
  checked_at timestamptz not null default now()
);

create table approvals (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('proposal','step','board_quote')),
  ref text not null,
  proposal_id uuid references proposals(id),
  proposal_version int,
  option_key text,
  plan_step_id uuid,
  name text not null,
  title text,
  ip text,
  user_agent text,
  at timestamptz not null default now()
);

-- ───────────── Plan ─────────────
create table plans (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  approval_id uuid references approvals(id),
  started_on date not null default current_date,
  coverage_at_approval numeric(5,2),
  coverage_target numeric(5,2),
  created_at timestamptz not null default now()
);

create table plan_steps (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  plan_id uuid not null references plans(id),
  lane int not null check (lane between 1 and 3),
  seq int not null,
  title text not null,
  task_id text references remediation_tasks(id),
  gap_ids uuid[] not null default '{}',
  rule_ids text[] not null default '{}',
  owner text,
  state text not null default 'todo' check (state in ('todo','in_progress','done','blocked')),
  needs_ok boolean not null default false,
  ok_state text not null default 'none' check (ok_state in ('none','requested','approved')),
  approval_ref text,
  proof jsonb,
  done_at timestamptz
);

create table handoff_checks (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  code text not null check (code in ('mfa_all','accounts_owned','backup_restore','records_steps','it_rules_signed','contacts_verified')),
  passed boolean not null default false,
  detail text,
  updated_at timestamptz not null default now(),
  unique (organization_id, code)
);

-- ───────────── Service desk ─────────────
create table incidents (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  ref text not null,
  title text not null,
  severity text not null check (severity in ('critical','high','medium','low')),
  playbook text not null,
  status text not null default 'open' check (status in ('open','contained','closed')),
  client_lead text,
  breach jsonb not null default '{}',
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);

create table incident_events (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  incident_id uuid not null references incidents(id),
  step text not null,
  note text,
  actor text not null,
  at timestamptz not null default now()
);

create table incident_contacts (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  incident_id uuid not null references incidents(id),
  party text not null,
  outside boolean not null default false,
  status text not null default 'pending' check (status in ('pending','approved','notified','not_needed')),
  approved_by text,
  updated_at timestamptz not null default now()
);

create table records_requests (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  ref text not null,
  requester text not null,
  description text not null,
  received_on date not null,
  five_day_due date not null,
  step int not null default 1 check (step between 1 and 6),
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now()
);

create table requests (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  ref text not null,
  requester_name text not null,
  requester_email text,
  description text not null,
  urgency text not null default 'normal' check (urgency in ('low','normal','high','urgent')),
  category text,
  kind text not null default 'support' check (kind in ('support','records','security')),
  status text not null default 'new' check (status in ('new','needs_review','waiting','escalated','closed')),
  incident_id uuid references incidents(id),
  records_request_id uuid references records_requests(id),
  screenshot_key text,
  received_at timestamptz not null default now()
);

create table drafts (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  request_id uuid not null references requests(id),
  reply text not null,
  steps jsonb not null default '[]',
  guardrails jsonb not null default '[]',
  quality numeric(3,2),
  redaction_note text,
  prompt_version text,
  created_at timestamptz not null default now()
);

create table request_decisions (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  request_id uuid not null references requests(id),
  decision text not null check (decision in ('approve','edit','reject')),
  final_reply text,
  decided_by uuid references staff_users(id),
  at timestamptz not null default now()
);

create table time_entries (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  request_id uuid references requests(id),
  minutes int not null,
  staff_user_id uuid references staff_users(id),
  at timestamptz not null default now()
);

-- ───────────── Operations and posture ─────────────
create table assets (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  kind text not null default 'device',
  name text not null,
  owner text,
  os text,
  compliant boolean,
  exception text,
  detail jsonb not null default '{}',
  synced_at timestamptz
);

create table licenses (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  sku text not null,
  name text not null,
  assigned int not null,
  total int not null,
  monthly_cost numeric(12,2),
  saving_note text
);

create table lifecycle_events (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('joiner','leaver')),
  person text not null,
  items jsonb not null default '[]',   -- [{label, done}]
  state text not null default 'open' check (state in ('open','done')),
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create table recurring_jobs (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  name text not null,
  cadence text not null,
  last_run_on date,
  next_due_on date not null,
  status text not null default 'ok' check (status in ('ok','due','overdue'))
);

create table policy_acks (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  person text not null,
  policy text not null,
  signed_at timestamptz
);

create table backup_targets (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  system text not null,
  method text not null,
  last_copy_at timestamptz,
  retention text,
  status text not null default 'untested' check (status in ('protected','partial','missing','untested'))
);

create table restore_tests (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  target_id uuid not null references backup_targets(id),
  item text not null,
  result text not null check (result in ('pass','fail','in_progress')),
  minutes int,
  notes text,
  by_name text,
  tested_at timestamptz not null default now()
);

-- ───────────── Public records ─────────────
create table holds (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  records_request_id uuid references records_requests(id),
  scope text not null,
  people text[] not null default '{}',
  active boolean not null default true,
  placed_at timestamptz not null default now(),
  released_at timestamptz
);

create table searches (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  records_request_id uuid not null references records_requests(id),
  sources text[] not null,
  date_from date,
  date_to date,
  people text[] not null default '{}',
  query text not null,
  approved boolean not null default false,
  result_count int,
  created_at timestamptz not null default now()
);

create table review_items (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  records_request_id uuid not null references records_requests(id),
  item_ref text not null,
  title text not null,
  source text not null,
  ai_tag text,
  ai_reason text,
  exemption text,
  state text not null default 'to_review' check (state in ('to_review','responsive','not_responsive','redact','withhold')),
  decided_by text,
  decided_at timestamptz
);

create table exemption_log (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  review_item_id uuid not null references review_items(id),
  rcw text not null,
  reason text not null,
  by_name text not null,
  at timestamptz not null default now()
);

create table productions (
  id uuid primary key default uuid_v7(),
  organization_id uuid not null references organizations(id),
  records_request_id uuid not null references records_requests(id),
  installment int not null,
  item_count int not null,
  produced_on date not null default current_date
);

-- ───────────── Posture, AI, audit, outbox (partitioned by month) ─────────────
create table posture_checks (
  id uuid not null default uuid_v7(),
  organization_id uuid not null references organizations(id),
  check_key text not null,
  label text not null,
  status text not null check (status in ('pass','partial','fail','unknown')),
  source text not null,
  requirement_ids text[] not null default '{}',
  action text,
  csf_function text,
  checked_at timestamptz not null default now(),
  primary key (id, checked_at)
) partition by range (checked_at);

create table audit_log (
  id uuid not null default uuid_v7(),
  organization_id uuid,
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  request_id text,
  at timestamptz not null default now(),
  primary key (id, at)
) partition by range (at);

create table outbox_events (
  id uuid not null default uuid_v7(),
  organization_id uuid,
  type text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  published_at timestamptz,
  attempts int not null default 0,
  primary key (id, created_at)
) partition by range (created_at);

create table ai_runs (
  id uuid primary key default uuid_v7(),
  organization_id uuid references organizations(id),
  task text not null,
  model text not null,
  prompt_version text not null,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(10,5),
  blocked boolean not null default false,
  block_reason text,
  at timestamptz not null default now()
);

create table idempotency_keys (
  key text not null,
  actor text not null,
  status int not null,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (key, actor)
);

-- Monthly partitions: a default partition plus helper to create the next months
create table posture_checks_default partition of posture_checks default;
create table audit_log_default partition of audit_log default;
create table outbox_events_default partition of outbox_events default;

create or replace function ensure_month_partitions(months_ahead int default 3) returns void language plpgsql as $$
declare
  t text; m date; nm date; part text;
begin
  foreach t in array array['posture_checks','audit_log','outbox_events'] loop
    for i in 0..months_ahead loop
      m := (date_trunc('month', now()) + make_interval(months => i))::date;
      nm := (m + interval '1 month')::date;
      part := t || '_' || to_char(m, 'YYYYMM');
      if not exists (select 1 from pg_class where relname = part) then
        execute format('create table %I partition of %I for values from (%L) to (%L)', part, t, m, nm);
      end if;
    end loop;
  end loop;
end $$;
select ensure_month_partitions(2);

create index on outbox_events (published_at) where published_at is null;
create index on audit_log (organization_id, at);

-- ───────────── Row-level security ─────────────
create or replace function app_org_visible(org uuid) returns boolean language sql stable as $$
  select case
    when nullif(current_setting('app.org_id', true), '') is not null
      then org = current_setting('app.org_id', true)::uuid
    when current_setting('app.role', true) = 'admin'
      then true
    when nullif(current_setting('app.user_id', true), '') is not null
      then exists (select 1 from staff_assignments sa
                   where sa.organization_id = org
                     and sa.staff_user_id = current_setting('app.user_id', true)::uuid)
    else false
  end
$$;

alter table organizations enable row level security;
alter table organizations force row level security;
create policy org_isolation on organizations using (app_org_visible(id)) with check (true);

do $$
declare r record;
begin
  for r in
    select c.table_name
    from information_schema.columns c
    join pg_class pc on pc.relname = c.table_name and pc.relkind in ('r','p')
    join pg_namespace n on n.oid = pc.relnamespace and n.nspname = 'public'
    where c.table_schema = 'public' and c.column_name = 'organization_id'
      and c.table_name not in ('staff_assignments')
      and c.table_name not like '%\_default' and c.table_name !~ '_[0-9]{6}$'
  loop
    execute format('alter table %I enable row level security', r.table_name);
    execute format('alter table %I force row level security', r.table_name);
    if r.table_name in ('audit_log','outbox_events','ai_runs') then
      execute format('create policy org_isolation on %I using (organization_id is null or app_org_visible(organization_id)) with check (true)', r.table_name);
    else
      execute format('create policy org_isolation on %I using (app_org_visible(organization_id)) with check (app_org_visible(organization_id))', r.table_name);
    end if;
  end loop;
end $$;

-- Grants: read/insert/update only. No deletes, ever (spec 1).
grant usage on schema public to knack_app;
grant select, insert, update on all tables in schema public to knack_app;
revoke delete, truncate on all tables in schema public from knack_app;
grant execute on all functions in schema public to knack_app;
