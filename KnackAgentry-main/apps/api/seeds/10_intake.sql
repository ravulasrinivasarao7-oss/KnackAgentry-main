-- Screens 2-4 sample data: secure links in varied states, their events, and one document with
-- two AI-proposed answers awaiting a person's confirmation. Inserts only; org stages are untouched.
-- Tokens are random and never shown: only a SHA-256 hash of random bytes is stored, so these links cannot be opened.

-- ── Secure links ──
insert into client_links (id, organization_id, contact_id, purpose, token_hash, status, expires_at, settings, created_by, created_at, opened_at, last_activity_at, progress, submitted_at)
select v.id::uuid, v.org::uuid,
       (select c.id from contacts c where c.organization_id = v.org::uuid order by c.can_approve desc, c.created_at limit 1),
       v.purpose, digest(gen_random_bytes(32), 'sha256'), v.status,
       case when v.exp_days is null then null else now() + make_interval(days => v.exp_days) end,
       '{"reminders": true, "email_code": true, "copy_account_manager": false}'::jsonb,
       '0190a000-0000-7000-8000-0000000000a2'::uuid,
       now() - make_interval(days => v.age_days),
       case when v.opened_ago is null then null else now() - make_interval(hours => v.opened_ago) end,
       case when v.active_ago is null then null else now() - make_interval(hours => v.active_ago) end,
       v.progress,
       case when v.status = 'submitted' then now() - make_interval(hours => v.active_ago) else null end
from (values
  -- Pine Hollow (proposal stage): intake submitted, proposal approval awaiting a decision
  ('0190a000-0000-7000-8000-00000000c101', '0190a000-0000-7000-8000-000000000006', 'intake',  'submitted',         -1,   40, 140, 130, 100),
  ('0190a000-0000-7000-8000-00000000c102', '0190a000-0000-7000-8000-000000000006', 'approve', 'awaiting_decision', 29,    1,  20,  20,  50),
  -- Lakeview (analysis stage): intake submitted
  ('0190a000-0000-7000-8000-00000000c103', '0190a000-0000-7000-8000-000000000005', 'intake',  'submitted',         -1,   30, 600, 580, 100),
  -- Maple (invited): form in progress, 29 of 47 answered
  ('0190a000-0000-7000-8000-00000000c104', '0190a000-0000-7000-8000-000000000003', 'intake',  'in_progress',       27,    3,  70,   5,  62),
  -- Eastside (invited): sent, not opened
  ('0190a000-0000-7000-8000-00000000c105', '0190a000-0000-7000-8000-000000000004', 'intake',  'sent',              28,    2, null, null, 0),
  -- Cedar Creek (supported): permanent request form link
  ('0190a000-0000-7000-8000-00000000c106', '0190a000-0000-7000-8000-000000000002', 'request', 'active',            null, 90, 2000,  6, 100),
  -- Hilltop (supported): an old intake link that expired before it was finished
  ('0190a000-0000-7000-8000-00000000c107', '0190a000-0000-7000-8000-000000000008', 'intake',  'expired',           -27,  57, 1300, 1300, 20)
) as v(id, org, purpose, status, exp_days, age_days, opened_ago, active_ago, progress)
-- exp_days -1 on submitted links: they expired after use
on conflict do nothing;

-- ── Link events (time, IP and user agent logged per spec 8.4) ──
insert into link_events (organization_id, link_id, kind, ip, user_agent, detail, at)
select l.organization_id, l.id, e.kind, e.ip, e.ua, e.detail::jsonb, l.created_at + make_interval(mins => e.after_min)
from client_links l
join (values
  ('0190a000-0000-7000-8000-00000000c101', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c101', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c101', 'opened',    600,   '203.0.113.20', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c101', 'verified',  602,   '203.0.113.20', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c101', 'saved',     640,   '203.0.113.20', 'Mozilla/5.0 (sample)', '{"questions": ["Q1.1"]}'),
  ('0190a000-0000-7000-8000-00000000c101', 'submitted', 1200,  '203.0.113.20', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c102', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c102', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c102', 'opened',    300,   '203.0.113.21', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c103', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c103', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c103', 'opened',    900,   '198.51.100.7', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c103', 'submitted', 2100,  '198.51.100.7', 'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c104', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c104', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c104', 'opened',    250,   '192.0.2.44',  'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c104', 'code_failed', 251, '192.0.2.44',  'Mozilla/5.0 (sample)', '{"attempts": 1}'),
  ('0190a000-0000-7000-8000-00000000c104', 'verified',  253,   '192.0.2.44',  'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c104', 'saved',     4000,  '192.0.2.44',  'Mozilla/5.0 (sample)', '{"questions": ["Q9.5"]}'),
  ('0190a000-0000-7000-8000-00000000c105', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c105', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c106', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c107', 'created',   0,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c107', 'emailed',   1,     null,          null,                '{}'),
  ('0190a000-0000-7000-8000-00000000c107', 'opened',    2000,  '192.0.2.80',  'Mozilla/5.0 (sample)', '{}'),
  ('0190a000-0000-7000-8000-00000000c107', 'expired',   43200, null,          null,                '{}')
) as e(link_id, kind, after_min, ip, ua, detail) on l.id = e.link_id::uuid;

-- ── Maple Library Friends: staff uploaded a handbook; AI proposed two answers that wait for a person ──
insert into evidence (organization_id, code, kind, label, page, detail)
values ('0190a000-0000-7000-8000-000000000003', 'ev_doc_1', 'document', 'Volunteer handbook 2024 (sample).pdf', 4, '{"uploaded_by": "0190a000-0000-7000-8000-0000000000a2"}')
on conflict do nothing;

insert into intake_answers (organization_id, question_id, value, source, evidence_code, status, proposed, updated_by)
values
  ('0190a000-0000-7000-8000-000000000003', 'Q10.1', '["Yes"]', 'document', 'ev_doc_1', 'in_place', true, 'ai:document'),
  ('0190a000-0000-7000-8000-000000000003', 'Q10.2', '["Over a year ago"]', 'document', 'ev_doc_1', 'partial', true, 'ai:document')
on conflict (organization_id, question_id) do nothing;

insert into ai_runs (organization_id, task, model, prompt_version, input_tokens, output_tokens, cost_usd, blocked)
values ('0190a000-0000-7000-8000-000000000003', 'document_read', 'stub', 'doc-read@1', 0, 0, 0, false);
