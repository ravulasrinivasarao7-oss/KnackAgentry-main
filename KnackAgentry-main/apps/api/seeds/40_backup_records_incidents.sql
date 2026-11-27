-- Sample data for screens 13 (Backup), 14 (Records requests) and 15 (Incidents).
-- Inserts only; organization stages are not changed. All people and requests are fictional (sample).
-- Cedar Creek Water District (sample) = 0190a000-0000-7000-8000-000000000002
-- Hilltop Cemetery District (sample)  = 0190a000-0000-7000-8000-000000000008
-- Valley Arts Council (sample)        = 0190a000-0000-7000-8000-000000000009

-- ───────────── Backup targets ─────────────
insert into backup_targets (id, organization_id, system, method, last_copy_at, retention, status) values
  ('0190a000-0000-7000-8040-000000000001', '0190a000-0000-7000-8000-000000000002', 'Exchange Online (email)', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000002', '0190a000-0000-7000-8000-000000000002', 'OneDrive', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000003', '0190a000-0000-7000-8000-000000000002', 'SharePoint and Teams', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000004', '0190a000-0000-7000-8000-000000000002', 'Accounting app (vendor-hosted)', 'Vendor backup + monthly export to locked storage', date_trunc('month', now()), '12 monthly exports', 'protected'),
  ('0190a000-0000-7000-8040-000000000011', '0190a000-0000-7000-8000-000000000008', 'Exchange Online (email)', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000012', '0190a000-0000-7000-8000-000000000008', 'OneDrive', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000013', '0190a000-0000-7000-8000-000000000008', 'SharePoint', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000014', '0190a000-0000-7000-8000-000000000008', 'Accounting app (vendor-hosted)', 'Monthly export to locked storage', date_trunc('month', now()), '12 monthly exports', 'partial'),
  ('0190a000-0000-7000-8040-000000000021', '0190a000-0000-7000-8000-000000000009', 'Exchange Online (email)', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000022', '0190a000-0000-7000-8000-000000000009', 'OneDrive', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000023', '0190a000-0000-7000-8000-000000000009', 'SharePoint', 'Microsoft 365 Backup', date_trunc('day', now()) + interval '4 hours', 'Not confirmed', 'protected'),
  ('0190a000-0000-7000-8040-000000000024', '0190a000-0000-7000-8000-000000000009', 'Accounting app (vendor-hosted)', 'None recorded', null, null, 'missing');

-- Restore tests. Cedar Creek SharePoint last passed 140 days ago (older than 90): Home shows "restore test overdue".
-- Hilltop SharePoint has never been restored: shows "untested" although its stored status is protected.
insert into restore_tests (organization_id, target_id, item, result, minutes, notes, by_name, tested_at) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000001', '1 mailbox (billing clerk)', 'pass', 18, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '23 days'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000002', '3 files (GM OneDrive)', 'pass', 9, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '51 days'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000003', 'Board site document library', 'pass', 42, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '140 days'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000004', 'October export, opened and checked', 'pass', 25, 'Destination: alternate location. Monthly export check', 'Moon Sanchez', now() - interval '22 days'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000003', 'Board site document library', 'fail', 30, 'Destination: alternate location. Restore point older than expected; retried later', 'Moon Sanchez', now() - interval '141 days'),
  ('0190a000-0000-7000-8000-000000000008', '0190a000-0000-7000-8040-000000000011', '1 mailbox (sexton)', 'pass', 15, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '30 days'),
  ('0190a000-0000-7000-8000-000000000008', '0190a000-0000-7000-8040-000000000012', '2 files', 'pass', 7, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '30 days'),
  ('0190a000-0000-7000-8000-000000000008', '0190a000-0000-7000-8040-000000000014', 'September export', 'pass', 20, 'Destination: alternate location. Monthly export check', 'Moon Sanchez', now() - interval '45 days'),
  ('0190a000-0000-7000-8000-000000000009', '0190a000-0000-7000-8040-000000000021', '1 mailbox', 'pass', 12, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '12 days'),
  ('0190a000-0000-7000-8000-000000000009', '0190a000-0000-7000-8040-000000000022', '4 files', 'pass', 8, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '12 days'),
  ('0190a000-0000-7000-8000-000000000009', '0190a000-0000-7000-8040-000000000023', 'Programs site', 'pass', 26, 'Destination: alternate location. Quarterly test', 'Moon Sanchez', now() - interval '12 days');

-- ───────────── Public records requests (Cedar Creek) ─────────────
-- Five-day due dates are 5 business days after receipt (weekends and WA holidays skipped; see lib/business-days.ts).
insert into records_requests (id, organization_id, ref, requester, description, received_on, five_day_due, step, status, created_at) values
  ('0190a000-0000-7000-8040-000000000101', '0190a000-0000-7000-8000-000000000002', next_ref('0190a000-0000-7000-8000-000000000002', 'PR'),
   'Resident (sample)', 'Billing complaints and rate change notices, January to October 2026', '2026-11-02', '2026-11-09', 5, 'open', '2026-11-02 09:30-08'),
  ('0190a000-0000-7000-8040-000000000102', '0190a000-0000-7000-8000-000000000002', next_ref('0190a000-0000-7000-8000-000000000002', 'PR'),
   'Local reporter (sample)', 'Board emails about the land lease, January 1 to November 24, 2026', '2026-11-24', '2026-12-03', 3, 'open', '2026-11-24 11:05-08');

-- Holds go on when a request is logged (RCW 42.56.100)
insert into holds (organization_id, records_request_id, scope, people, active, placed_at) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'Billing complaint emails, rate notices and customer service notes, Jan 1 to Oct 31, 2026', array['Billing clerk', 'Office manager'], true, '2026-11-02 09:31-08'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'Email, OneDrive, board SharePoint and Teams chats about the land lease or easement', array['General manager', 'Board chair', 'Commissioner 1', 'Commissioner 2', 'Commissioner 3', 'Billing clerk'], true, '2026-11-24 11:06-08');

insert into searches (organization_id, records_request_id, sources, date_from, date_to, people, query, approved, result_count, created_at) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', array['Email', 'Billing system notes'], '2026-01-01', '2026-10-31', array['Billing clerk', 'Office manager'], '(complaint OR "rate change") AND billing', true, 214, '2026-11-04 10:00-08'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', array['Email (6 people)', 'OneDrive', 'Board SharePoint', 'Teams chats', 'Text export'], '2026-01-01', '2026-11-24', array['General manager', 'Board chair', 'Commissioner 1', 'Commissioner 2', 'Commissioner 3', 'Billing clerk'], '("land lease" OR easement) AND (board OR commissioner)', true, 1284, '2026-11-25 09:15-08');

-- Review queue. AI tags come from Haiku in production; here they are stubbed sample rows.
insert into review_items (id, organization_id, records_request_id, item_ref, title, source, ai_tag, ai_reason, exemption, state, decided_by, decided_at) values
  -- PR-01: installment 1 produced (3 items); 2 more decided, ready for installment 2
  ('0190a000-0000-7000-8040-000000000201', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-001', 'RE: March bill too high', 'Email · billing clerk · Mar 14', 'responsive', 'Customer complaint about a bill in the date range.', null, 'responsive', 'Moon Sanchez', '2026-11-18 14:00-08'),
  ('0190a000-0000-7000-8040-000000000202', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-002', 'Rate change notice draft.docx', 'OneDrive · office manager · Apr 2', 'responsive', 'Rate change notice named in the request.', null, 'responsive', 'Moon Sanchez', '2026-11-18 14:05-08'),
  ('0190a000-0000-7000-8040-000000000203', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-003', 'Complaint log export.xlsx', 'Billing system · Jun 30', 'responsive', 'Log of complaints in the date range.', null, 'responsive', 'Moon Sanchez', '2026-11-18 14:10-08'),
  ('0190a000-0000-7000-8040-000000000204', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-004', 'Shutoff appeal with account number', 'Email · billing clerk · Aug 9', 'check', 'Responsive, but contains a customer account number and address.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000205', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-005', 'Final rate notice as mailed.pdf', 'Board SharePoint · Sep 1', 'responsive', 'Rate change notice named in the request.', null, 'responsive', 'Moon Sanchez', '2026-11-24 10:00-08'),
  ('0190a000-0000-7000-8040-000000000206', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 'R-006', 'Staff lunch order', 'Email · all staff · Oct 3', 'not_responsive', 'Not about billing or rates.', null, 'not_responsive', 'Moon Sanchez', '2026-11-24 10:02-08'),
  -- PR-02: land lease; one redaction already logged with its exemption
  ('0190a000-0000-7000-8040-000000000211', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-001', 'RE: Land lease renewal terms', 'Email · GM to board chair · Mar 12', 'responsive', 'Discusses the land lease terms named in the request.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000212', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-002', 'Easement map draft v3.pdf', 'OneDrive · billing clerk · Apr 2', 'responsive', 'Easement map for the leased parcel.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000213', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-003', 'Lease call notes', 'Teams chat · May 19', 'responsive', 'Lease discussion; includes a commissioner''s home phone number.', 'RCW 42.56.250: home phone number of a public official', 'redact', 'Moon Sanchez', '2026-11-25 15:20-08'),
  ('0190a000-0000-7000-8040-000000000214', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-004', 'Text: running late to lease meeting', 'Text export · commissioner · Jun 4', 'check', 'Mentions the lease meeting but only about timing; records officer to decide.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000215', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-005', 'Attorney review of lease', 'Email · counsel · Jun 30', 'check', 'Legal advice from counsel; may be withheld as privileged. Needs an exemption cite if withheld.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000216', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-006', 'Holiday party sign-up', 'Email · all staff · Nov 2', 'not_responsive', 'Not about the lease or easement.', null, 'to_review', null, null),
  ('0190a000-0000-7000-8040-000000000217', '0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000102', 'L-007', 'Signed lease amendment.pdf', 'Board SharePoint · Jul 8', 'responsive', 'The signed amendment to the land lease.', null, 'to_review', null, null);

-- Every redaction has an exemption log entry (RCW 42.56.210)
insert into exemption_log (organization_id, review_item_id, rcw, reason, by_name, at) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000213', 'RCW 42.56.250', 'Home phone number of a commissioner; redact the number only, release the rest of the notes.', 'Moon Sanchez', '2026-11-25 15:20-08');

insert into productions (organization_id, records_request_id, installment, item_count, produced_on) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000101', 1, 3, '2026-11-20');

-- ───────────── Incidents (Cedar Creek) ─────────────
-- The open phishing incident is created by 30_supported.sql. Add its timeline and contacts here;
-- INSERT ... SELECT makes this a no-op if that incident does not exist.
insert into incident_events (organization_id, incident_id, step, note, actor, at)
select i.organization_id, i.id, e.step, e.note, e.actor, i.opened_at + e.offs
from incidents i
cross join (values
  ('reported', 'Billing clerk reported entering a password on a fake sign-in page. Service desk saw security words and skipped the AI draft.', 'Moon Sanchez', interval '0 minutes'),
  ('reset', 'Password reset; all sessions ended. MFA method re-registered with the clerk present.', 'Moon Sanchez', interval '2 minutes'),
  ('signins', 'One sign-in from outside the US 5 minutes before the report, blocked by conditional access.', 'Moon Sanchez', interval '17 minutes')
) as e(step, note, actor, offs)
where i.organization_id = '0190a000-0000-7000-8000-000000000002' and i.title = 'Possible phishing: password entered'
  and not exists (select 1 from incident_events x where x.incident_id = i.id and x.step = e.step);

insert into incident_contacts (organization_id, incident_id, party, outside, status, approved_by)
select i.organization_id, i.id, c.party, c.outside, c.status, c.approved_by
from incidents i
cross join (values
  ('General manager', false, 'notified', null::text),
  ('KnackHook on-call', false, 'notified', null),
  ('Cyber insurer', true, 'approved', 'Sam Patel (sample)'),
  ('Legal counsel', true, 'pending', null),
  ('State Auditor loss report', true, 'not_needed', null),
  ('CISA report (voluntary)', true, 'pending', null)
) as c(party, outside, status, approved_by)
where i.organization_id = '0190a000-0000-7000-8000-000000000002' and i.title = 'Possible phishing: password entered'
  and not exists (select 1 from incident_contacts x where x.incident_id = i.id and x.party = c.party);

-- One closed historic incident of our own
insert into incidents (id, organization_id, ref, title, severity, playbook, status, client_lead, breach, opened_at, closed_at) values
  ('0190a000-0000-7000-8040-000000000301', '0190a000-0000-7000-8000-000000000002', next_ref('0190a000-0000-7000-8000-000000000002', 'INC'),
   'Laptop left on a bus after a board meeting', 'medium', 'lost_device', 'closed', 'Sam Patel (sample)',
   '{"discovered_on": "2026-08-12", "data_types": [], "residents_affected": 0}', '2026-08-12 18:40-07', '2026-08-14 16:00-07');

insert into incident_events (organization_id, incident_id, step, note, actor, at) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'reported', 'Office manager called after hours: laptop left on the bus home.', 'Moon Sanchez', '2026-08-12 18:40-07'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'wipe', 'Remote lock sent 18:52; wipe sent next morning after the transit office had no record of it.', 'Moon Sanchez', '2026-08-12 18:52-07'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'reset', 'Password reset and sessions ended for the owner.', 'Moon Sanchez', '2026-08-12 19:01-07'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'encryption', 'Intune shows BitLocker on with key escrowed; screenshot saved to the incident record.', 'Moon Sanchez', '2026-08-13 09:10-07'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'breach_decision', 'Inputs given to counsel: encrypted device, no residents affected. Counsel recorded no notice.', 'Madhu', '2026-08-13 15:30-07'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'close', 'Replacement laptop issued; asset list updated; reminder added to staff IT rules.', 'Moon Sanchez', '2026-08-14 16:00-07');

insert into incident_contacts (organization_id, incident_id, party, outside, status, approved_by) values
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'General manager', false, 'notified', null),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'KnackHook on-call', false, 'notified', null),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'Cyber insurer', true, 'notified', 'Sam Patel (sample)'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'Legal counsel', true, 'notified', 'Sam Patel (sample)'),
  ('0190a000-0000-7000-8000-000000000002', '0190a000-0000-7000-8040-000000000301', 'State Auditor loss report', true, 'not_needed', null);
