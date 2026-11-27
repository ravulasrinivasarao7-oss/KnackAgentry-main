-- Reserved or malformed email addresses can never be stored as verified contacts.
SELECT set_config('app.role', 'admin', true);

CREATE OR REPLACE FUNCTION prevent_unverifiable_contact_email()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified AND (
    NEW.email IS NULL
    OR NEW.email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR lower(split_part(NEW.email, '@', 2)) ~ '\.(example|invalid|test|localhost)$'
  ) THEN
    NEW.verified := false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS contacts_prevent_unverifiable_email ON contacts;
CREATE TRIGGER contacts_prevent_unverifiable_email
BEFORE INSERT OR UPDATE OF email, verified ON contacts
FOR EACH ROW EXECUTE FUNCTION prevent_unverifiable_contact_email();

-- Correct only the two known NEPDA placeholder records; preserve their roles and permissions.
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
