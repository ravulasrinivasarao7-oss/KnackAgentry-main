-- Fix: row-level security failed for secure-link (portal) requests.
-- Portal requests set app.org_id and leave app.user_id = ''. The planner may evaluate the staff branch's
-- current_setting('app.user_id')::uuid even when the org branch decides, and ''::uuid raises
-- "invalid input syntax for type uuid". Every portal insert/update (intake autosave, consent, submit) hit it.
-- Same semantics as 0001_init.sql, with null-safe casts. Policies reference the function, so they pick this up.
create or replace function app_org_visible(org uuid) returns boolean language sql stable as $$
  select case
    when nullif(current_setting('app.org_id', true), '') is not null
      then org = nullif(current_setting('app.org_id', true), '')::uuid
    when current_setting('app.role', true) = 'admin'
      then true
    when nullif(current_setting('app.user_id', true), '') is not null
      then exists (select 1 from staff_assignments sa
                   where sa.organization_id = org
                     and sa.staff_user_id = nullif(current_setting('app.user_id', true), '')::uuid)
    else false
  end
$$;
