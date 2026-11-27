-- Screens 9-12 (Supported): posture checks, assets, licenses, lifecycle, recurring checks, policy sign-offs,
-- service desk requests with drafts, a phishing incident, a records request with a hold, time entries,
-- and Cedar Creek's permanent request-form link.
-- Sample organizations only (fictional). Dates are relative to now() so the demo stays current.
-- Dev request form: /p/request/devcedarrequestlinktoken0000000000000000000

do $$
declare
  cedar   constant uuid := '0190a000-0000-7000-8000-000000000002';
  hilltop constant uuid := '0190a000-0000-7000-8000-000000000008';
  valley  constant uuid := '0190a000-0000-7000-8000-000000000009';
  moon    constant uuid := '0190a000-0000-7000-8000-0000000000a2';
  pol text;
  i int;
  v_inc uuid; v_pr uuid; v_req uuid; v_contact uuid;
  v_ref text;
begin
  -- ───────────── Posture checks (latest per check; one older row shows history) ─────────────
  insert into posture_checks (organization_id, check_key, label, status, source, requirement_ids, action, csf_function, checked_at) values
    (cedar, 'mfa_all',           'MFA for all 22 accounts; legacy sign-in blocked', 'partial', 'Microsoft Graph · Entra ID', '{CIS-6.3,CIS-6.5}', 'Finish MFA', 'PR', now() - interval '30 days'),
    (cedar, 'restore_sharepoint','Restore test overdue for SharePoint',              'fail',    'KnackAgentry backup',          '{CIS-11.5}',          'Run test',          'RC', now() - interval '2 hours'),
    (cedar, 'mail_forwarding',   'Mailbox forwarding rule to outside address',       'fail',    'Microsoft Graph · Exchange Online', '{CIS-17.1}',     'Open incident',     'DE', now() - interval '2 hours'),
    (cedar, 'device_stale',      '1 device not checked in for 30+ days',             'partial', 'Microsoft Graph · Intune',     '{CIS-1.1}',           'Contact user',      'ID', now() - interval '2 hours'),
    (cedar, 'sharing_anyone',    '6 links shared with "Anyone"',                     'partial', 'Microsoft Graph · SharePoint', '{CIS-3.3}',           'Review links',      'PR', now() - interval '2 hours'),
    (cedar, 'device_patching',   'Windows updates within 14 days on 24 of 26 devices','partial','Microsoft Graph · Intune',     '{CIS-7.3}',           'Review patching',   'PR', now() - interval '2 hours'),
    (cedar, 'policy_signed',     'IT rules signed by 20 of 22 staff',                'partial', 'KnackAgentry policy sign-offs', '{SAO-POL-01}',       'Chase 2 signatures','GV', now() - interval '2 hours'),
    (cedar, 'breach_steps',      'Breach notice steps reviewed with counsel',        'partial', 'KnackAgentry incidents',       '{RCW-42.56.590}',     'Review with counsel','RS', now() - interval '2 hours'),
    (cedar, 'mfa_all',           'MFA for all 22 accounts; legacy sign-in blocked',  'pass',    'Microsoft Graph · Entra ID',   '{CIS-6.3,CIS-6.5}',   null,                'PR', now() - interval '2 hours'),
    (cedar, 'admin_separate',    'Separate admin accounts',                          'pass',    'Microsoft Graph · Entra roles','{CIS-5.4}',           null,                'PR', now() - interval '2 hours'),
    (cedar, 'device_encryption', 'BitLocker or FileVault on all laptops',            'pass',    'Microsoft Graph · Intune',     '{CIS-3.6}',           null,                'PR', now() - interval '2 hours'),
    (cedar, 'device_inventory',  'Device inventory synced (26 devices)',             'pass',    'Microsoft Graph · Intune',     '{CIS-1.1}',           null,                'ID', now() - interval '2 hours'),
    (cedar, 'providers',         'Service provider list current',                    'pass',    'KnackAgentry intake',          '{CIS-15.1}',          null,                'ID', now() - interval '2 hours'),
    (cedar, 'domain_owner',      'Domain renews in 262 days; district is owner',     'pass',    'RDAP',                         '{KH-ACCT-001}',       null,                'GV', now() - interval '2 hours'),
    (cedar, 'approver_named',    'Named approver for IT changes on file',            'pass',    'KnackAgentry contacts',        '{KH-APR-001,CSF-GV.RR-02}', null,          'GV', now() - interval '2 hours'),
    (cedar, 'defender',          'Defender antivirus active on all devices',         'pass',    'Microsoft Graph · Defender',   '{CIS-10.1}',          null,                'DE', now() - interval '2 hours'),
    (cedar, 'signin_monitor',    'Risky sign-in alerts routed to KnackHook',         'pass',    'Microsoft Graph · Entra ID',   '{CSF-DE.CM-01}',      null,                'DE', now() - interval '2 hours'),
    (cedar, 'incident_plan',     'Incident plan and call list current',              'pass',    'KnackAgentry incidents',       '{CIS-17.1}',          null,                'RS', now() - interval '2 hours'),
    (cedar, 'm365_backup',       'Microsoft 365 Backup running daily',               'pass',    'Microsoft Graph · M365 Backup','{CIS-11.2,CPG-2.R}',  null,                'RC', now() - interval '2 hours'),

    (hilltop, 'mfa_all',         'MFA for all 4 accounts',                           'pass',    'Microsoft Graph · Entra ID',   '{CIS-6.3}',           null,                'PR', now() - interval '3 hours'),
    (hilltop, 'device_inventory','Device inventory synced (5 devices)',              'pass',    'Microsoft Graph · Intune',     '{CIS-1.1}',           null,                'ID', now() - interval '3 hours'),
    (hilltop, 'approver_named',  'Named approver for IT changes on file',            'pass',    'KnackAgentry contacts',        '{KH-APR-001}',        null,                'GV', now() - interval '3 hours'),
    (hilltop, 'printer_firmware','Front desk printer firmware out of date',          'partial', 'Microsoft Graph · Intune',     '{CIS-7.3}',           'Update firmware',   'PR', now() - interval '3 hours'),
    (hilltop, 'defender',        'Defender antivirus active on all devices',         'pass',    'Microsoft Graph · Defender',   '{CIS-10.1}',          null,                'DE', now() - interval '3 hours'),
    (hilltop, 'incident_plan',   'Incident call list not yet confirmed',             'fail',    'KnackAgentry incidents',       '{CIS-17.1}',          'Confirm call list', 'RS', now() - interval '3 hours'),
    (hilltop, 'm365_backup',     'Microsoft 365 Backup running daily',               'pass',    'Microsoft Graph · M365 Backup','{CIS-11.2}',          null,                'RC', now() - interval '3 hours'),

    (valley, 'mfa_all',          'MFA for 8 of 9 accounts',                          'partial', 'Microsoft Graph · Entra ID',   '{CIS-6.3}',           'Enroll last user',  'PR', now() - interval '4 hours'),
    (valley, 'admin_separate',   'Separate admin accounts',                          'pass',    'Microsoft Graph · Entra roles','{CIS-5.4}',           null,                'PR', now() - interval '4 hours'),
    (valley, 'approver_named',   'Named approver for IT changes on file',            'pass',    'KnackAgentry contacts',        '{KH-APR-001}',        null,                'GV', now() - interval '4 hours'),
    (valley, 'signin_monitor',   'Risky sign-in alerts routed to KnackHook',         'pass',    'Microsoft Graph · Entra ID',   '{CSF-DE.CM-01}',      null,                'DE', now() - interval '4 hours'),
    (valley, 'm365_backup',      'Microsoft 365 Backup running daily',               'pass',    'Microsoft Graph · M365 Backup','{CIS-11.2}',          null,                'RC', now() - interval '4 hours');

  -- ───────────── Assets (devices) ─────────────
  insert into assets (organization_id, kind, name, owner, os, compliant, exception, detail, synced_at) values
    (cedar, 'device', 'Field tablet 2',        'Water operator',        'iPadOS',     true,  'Not checked in for 34 days', '{"encrypted":true,"patch_age_days":34}', now() - interval '34 days'),
    (cedar, 'device', 'Billing laptop 3',      'Seasonal billing clerk (sample)', 'Windows 11', false, 'Updates 16 days behind', '{"encrypted":true,"patch_age_days":16}', now() - interval '1 day'),
    (cedar, 'device', 'Front office printer',  'Shared',                'Firmware',   null,  'Firmware 7 months old',      '{"encrypted":null,"patch_age_days":210}', now() - interval '1 day'),
    (cedar, 'device', 'GM laptop',             'General manager',       'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":3}', now() - interval '3 hours'),
    (cedar, 'device', 'Office manager laptop', 'Office manager',        'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":3}', now() - interval '3 hours'),
    (cedar, 'device', 'Board tablet',          'Board chair',           'iPadOS',     true,  null, '{"encrypted":true,"patch_age_days":5}', now() - interval '5 hours'),
    (cedar, 'device', 'Shop PC',               'Shared · F3',           'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":2}', now() - interval '2 hours'),
    (cedar, 'device', 'Clerk laptop',          'District clerk',        'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":2}', now() - interval '2 hours'),
    (cedar, 'device', 'Billing laptop 1',      'Billing clerk',         'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":4}', now() - interval '4 hours'),
    (cedar, 'device', 'Field tablet 1',        'Water operator',        'iPadOS',     true,  null, '{"encrypted":true,"patch_age_days":6}', now() - interval '6 hours'),
    (hilltop, 'device', 'Office PC',           'Sexton',                'Windows 11', true,  null, '{"encrypted":true,"patch_age_days":3}', now() - interval '3 hours'),
    (hilltop, 'device', 'Front desk printer',  'Shared',                'Firmware',   null,  'Firmware 5 months old', '{"encrypted":null,"patch_age_days":150}', now() - interval '1 day'),
    (valley, 'device', 'Director laptop',      'Executive director',    'macOS',      true,  null, '{"encrypted":true,"patch_age_days":8}', now() - interval '8 hours'),
    (valley, 'device', 'Gallery iPad',         'Shared',                'iPadOS',     true,  null, '{"encrypted":true,"patch_age_days":12}', now() - interval '12 hours');

  -- ───────────── Licenses (prices come from price_table by SKU) ─────────────
  insert into licenses (organization_id, sku, name, assigned, total, saving_note) values
    (cedar,   'SKU-M365BP',  'Microsoft 365 Business Premium', 20, 22, 'Remove 2 unused seats at renewal'),
    (cedar,   'SKU-M365F3',  'Microsoft 365 F3',                2,  2, null),
    (cedar,   'SKU-M365BKP', 'Microsoft 365 Backup',          620, 1000, null),
    (hilltop, 'SKU-M365BS',  'Microsoft 365 Business Standard', 4,  4, null),
    (valley,  'SKU-M365BP',  'Microsoft 365 Business Premium',  9, 10, 'Remove 1 unused seat at renewal');

  -- ───────────── Records request with an active hold (Cedar) ─────────────
  insert into records_requests (organization_id, ref, requester, description, received_on, five_day_due, step)
    values (cedar, next_ref(cedar, 'PR'), 'Local reporter (sample)', 'Copies of emails about the October water shutoff notices.', current_date - 1, current_date + 6, 1)
    returning id into v_pr;
  insert into holds (organization_id, records_request_id, scope, people)
    values (cedar, v_pr, 'Mail and files about the October shutoff notices', '{"Seasonal billing clerk (sample)","Dana Ortiz (sample)"}');

  -- ───────────── Joiners and leavers ─────────────
  insert into lifecycle_events (organization_id, kind, person, items, started_at) values
    (cedar, 'joiner', 'Water operator (new hire, sample)',
      '[{"label":"Create account and license","done":true},{"label":"MFA at first sign-in","done":false},{"label":"Issue device and enroll in Intune","done":true},{"label":"Add to the right groups and sites only","done":false},{"label":"Send IT rules for signature","done":false}]',
      now() - interval '3 days'),
    (cedar, 'leaver', 'Seasonal billing clerk (sample)',
      '[{"label":"Check records holds","done":true},{"label":"Convert mailbox to shared; keep per retention schedule","done":false},{"label":"Block sign-in and reset MFA","done":false},{"label":"Collect device; wipe only after hold check","done":false},{"label":"Remove license at month end","done":false}]',
      now() - interval '2 days'),
    (valley, 'joiner', 'Gallery assistant (sample)',
      '[{"label":"Create account and license","done":true},{"label":"MFA at first sign-in","done":true},{"label":"Issue device and enroll in Intune","done":true},{"label":"Add to the right groups and sites only","done":true},{"label":"Send IT rules for signature","done":true}]',
      now() - interval '20 days');
  update lifecycle_events set state = 'done', completed_at = now() - interval '15 days' where organization_id = valley and kind = 'joiner';

  -- ───────────── Recurring checks (one overdue so Home shows it) ─────────────
  insert into recurring_jobs (organization_id, name, cadence, last_run_on, next_due_on, status) values
    (cedar, 'Restore test',            'Quarterly',             current_date - 95, current_date - 5,  'overdue'),
    (cedar, 'Patch review',            'Monthly · 2nd Wed',     current_date - 17, current_date + 13, 'ok'),
    (cedar, 'Records log review',      'Monthly',               current_date - 25, current_date + 5,  'due'),
    (cedar, 'Access review',           'Quarterly',             current_date - 2,  current_date + 88, 'ok'),
    (cedar, 'Security training',       'Yearly + monthly tips', current_date - 300, current_date + 65, 'ok'),
    (cedar, 'IT rules re-sign',        'Yearly',                current_date - 315, current_date + 50, 'ok'),
    (cedar, 'Domain and certificates', 'Daily',                 current_date,      current_date + 1,  'ok'),
    (hilltop, 'Patch review',          'Monthly',               current_date - 10, current_date + 20, 'ok'),
    (hilltop, 'Restore test',          'Quarterly',             current_date - 40, current_date + 50, 'ok'),
    (valley, 'Access review',          'Quarterly',             current_date - 30, current_date + 60, 'ok');

  -- ───────────── Policy sign-offs (Cedar 22 staff; Records and texts 20 of 22) ─────────────
  foreach pol in array array['Acceptable use', 'Passwords and MFA', 'Records and texts', 'Incident reporting'] loop
    for i in 1..22 loop
      insert into policy_acks (organization_id, person, policy, signed_at)
      values (cedar, 'Staff member ' || i || ' (sample)', pol,
              case when pol = 'Records and texts' and i > 20 then null else now() - (i || ' days')::interval end);
    end loop;
  end loop;
  for i in 1..4 loop
    insert into policy_acks (organization_id, person, policy, signed_at) values (hilltop, 'Staff member ' || i || ' (sample)', 'Acceptable use', now() - interval '40 days');
  end loop;

  -- ───────────── Service desk ─────────────
  -- Escalated: security words skipped the AI and opened an incident (no draft)
  v_ref := next_ref(cedar, 'INC');
  insert into incidents (organization_id, ref, title, severity, playbook, status, client_lead, opened_at)
    values (cedar, v_ref, 'Possible phishing: password entered', 'high', 'phishing', 'open', 'Dana Ortiz (sample)', now() - interval '50 minutes')
    returning id into v_inc;
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, incident_id, received_at)
    values (cedar, next_ref(cedar, 'SD'), 'Billing clerk (sample)', 'billing@cedarcreek.example',
            'I got an email about a shared invoice and entered my password on the sign-in page it opened. It looked a bit off.',
            'urgent', 'Security', 'security', 'escalated', v_inc, now() - interval '50 minutes')
    returning id into v_req;
  insert into incident_events (organization_id, incident_id, step, note, actor, at)
    values (cedar, v_inc, 'reported', 'Reported through the request form. Security words ("entered my password") skipped the AI draft.', 'Billing clerk (sample) (request form)', now() - interval '50 minutes');

  -- Needs review: access request with a sign-in code that was redacted before AI
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, received_at)
    values (cedar, next_ref(cedar, 'SD'), 'Seasonal billing clerk (sample)', 'clerk2@cedarcreek.example',
            'Since this morning I can''t see the Board inbox in Outlook. I need the agenda packet for tonight. It texted me 482913 but nothing changed.',
            'high', 'Access', 'support', 'needs_review', now() - interval '40 minutes')
    returning id into v_req;
  insert into drafts (organization_id, request_id, reply, steps, guardrails, quality, redaction_note, prompt_version) values (cedar, v_req,
    'Thanks for letting us know. Access changes need a written OK from the general manager, so we have asked them to confirm. Once confirmed, the access should appear within about an hour.',
    '[{"n":1,"text":"Confirm with the general manager that the requester should have this access.","rule_ids":["KH-APR-001"]},{"n":2,"text":"Grant the access in the admin centre; do not share a password.","rule_ids":["CIS-5.4"]},{"n":3,"text":"Log the change in the access review record.","rule_ids":["CIS-6.3"]}]',
    '[{"label":"Approval rule respected","note":"Step 1 asks the approver first","status":"pass"},{"label":"No secrets in draft","note":"Removed before AI: 1 sign-in code.","status":"pass"},{"label":"Every step cites a rule","note":"3 of 3","status":"pass"},{"label":"Records hold check","note":"1 active hold at this client: check before deleting anything","status":"warn"},{"label":"Promise check","note":"\"within about an hour\": timing phrase, confirm it is realistic","status":"warn"}]',
    4.0, 'Redacted before AI: 1 sign-in code.', 'desk_draft@12');

  -- Records: routed to the Records screen (no AI draft)
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, records_request_id, received_at)
    values (cedar, next_ref(cedar, 'SD'), 'Lee Chen (sample)', 'lee@cedarcreek.example',
            'Public records request received at the front desk: copies of emails about the October water shutoff notices.',
            'normal', 'Records', 'records', 'new', v_pr, now() - interval '1 day');

  -- Closed earlier this month: time counts against the plan
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, received_at)
    values (cedar, next_ref(cedar, 'SD'), 'Dana Ortiz (sample)', 'dana@cedarcreek.example', 'Shop PC is very slow when opening the billing system.', 'normal', 'Device', 'support', 'closed', date_trunc('month', now()) + interval '2 days')
    returning id into v_req;
  insert into request_decisions (organization_id, request_id, decision, final_reply, decided_by, at)
    values (cedar, v_req, 'approve', 'Thanks for the details. We applied pending updates and restarted the service; it should be quicker now.', moon, date_trunc('month', now()) + interval '2 days 3 hours');
  insert into time_entries (organization_id, request_id, minutes, staff_user_id, at) values
    (cedar, v_req, 45, moon, date_trunc('month', now()) + interval '2 days 3 hours'),
    (cedar, null, 240, moon, date_trunc('month', now()) + interval '5 days'),
    (cedar, null, 180, moon, date_trunc('month', now()) + interval '9 days'),
    (cedar, null, 105, moon, date_trunc('month', now()) + interval '12 days');

  -- Hilltop: printer, needs review
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, received_at)
    values (hilltop, next_ref(hilltop, 'SD'), 'Pat Quinn (sample)', 'pat@hilltopcemetery.example', 'Printer offline at the front desk since Monday.', 'normal', 'Device', 'support', 'needs_review', now() - interval '3 hours')
    returning id into v_req;
  insert into drafts (organization_id, request_id, reply, steps, guardrails, quality, redaction_note, prompt_version) values (hilltop, v_req,
    'Thanks for the details. A technician will check the device remotely first and contact you if we need to visit.',
    '[{"n":1,"text":"Check the device status and last check-in in Intune.","rule_ids":["CIS-1.1"]},{"n":2,"text":"Apply pending updates or restart the service; record the fix.","rule_ids":["CIS-7.3"]}]',
    '[{"label":"Approval rule respected","note":"No access, mail flow or data change","status":"pass"},{"label":"No secrets in draft","note":"None found","status":"pass"},{"label":"Every step cites a rule","note":"2 of 2","status":"pass"},{"label":"Records hold check","note":"No active hold at this client","status":"pass"},{"label":"Promise check","note":"No timing promises","status":"pass"}]',
    5.0, 'Nothing needed redacting before AI.', 'desk_draft@12');
  insert into time_entries (organization_id, minutes, staff_user_id, at) values (hilltop, 60, moon, date_trunc('month', now()) + interval '4 days');

  -- Valley: advice, waiting on client after an edited reply
  insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, received_at)
    values (valley, next_ref(valley, 'SD'), 'Jamie Fox (sample)', 'jamie@valleyarts.example', 'Which laptop should we buy for the new gallery assistant?', 'normal', 'Advice', 'support', 'waiting', now() - interval '3 days')
    returning id into v_req;
  insert into drafts (organization_id, request_id, reply, steps, guardrails, quality, redaction_note, prompt_version) values (valley, v_req,
    'Good question. A technician will reply with a recommendation that fits your current setup and standards.',
    '[{"n":1,"text":"Check current devices and licenses on the Operations screen.","rule_ids":["CIS-1.1"]},{"n":2,"text":"Reply with a recommendation; any purchase needs the approver.","rule_ids":["KH-APR-001"]}]',
    '[{"label":"Approval rule respected","note":"No access, mail flow or data change","status":"pass"},{"label":"No secrets in draft","note":"None found","status":"pass"},{"label":"Every step cites a rule","note":"2 of 2","status":"pass"},{"label":"Records hold check","note":"No active hold at this client","status":"pass"},{"label":"Promise check","note":"No timing promises","status":"pass"}]',
    5.0, 'Nothing needed redacting before AI.', 'desk_draft@12');
  insert into request_decisions (organization_id, request_id, decision, final_reply, decided_by, at)
    values (valley, v_req, 'edit', 'Good question. Before we recommend a model, can you tell us whether the assistant will edit photos or mostly use email and the web?', moon, now() - interval '3 days' + interval '2 hours');
  insert into time_entries (organization_id, request_id, minutes, staff_user_id, at) values (valley, v_req, 20, moon, now() - interval '3 days' + interval '2 hours');

  -- ───────────── Cedar Creek's permanent request-form link (dev token, 43 chars) ─────────────
  select id into v_contact from contacts where organization_id = cedar order by can_approve desc, created_at limit 1;
  insert into client_links (organization_id, contact_id, purpose, token_hash, status, settings, created_by)
    values (cedar, v_contact, 'request', digest('devcedarrequestlinktoken0000000000000000000', 'sha256'), 'active', '{}', moon);
end $$;
