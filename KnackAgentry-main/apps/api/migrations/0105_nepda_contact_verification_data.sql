SELECT set_config('app.role', 'admin', true);

UPDATE contacts
SET verified = false
WHERE organization_id = '0190a000-0000-7000-8000-000000000001'
  AND lower(email) IN ('director@nepda.example', 'office@nepda.example')
  AND verified IS DISTINCT FROM false;

WITH contact_counts AS (
  SELECT count(*)::int AS total,
         count(*) FILTER (WHERE verified)::int AS verified,
         count(*) FILTER (WHERE can_approve AND verified)::int AS approvers
  FROM contacts
  WHERE organization_id = '0190a000-0000-7000-8000-000000000001'
    AND archived_at IS NULL
)
UPDATE handoff_checks
SET passed = contact_counts.total > 0
             AND contact_counts.verified = contact_counts.total
             AND contact_counts.approvers > 0,
    detail = contact_counts.verified || ' of ' || contact_counts.total || ' contacts verified',
    updated_at = now()
FROM contact_counts
WHERE organization_id = '0190a000-0000-7000-8000-000000000001'
  AND code = 'contacts_verified';
