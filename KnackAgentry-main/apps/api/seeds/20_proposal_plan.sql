-- Screens 6-8 sample data: proposals, approvals, plans, plan steps, hand-off checks.
-- Runs after the analysis seed (seeds/*.sql run after runAnalysis). Inserts rows only; org stages are not changed.
--   Pine Hollow PDA (sample)    · stage proposal · draft v1 with 2 failing checks (banned word in Option C; Option B coverage stale)
--   Northeast PDA               · stage plan     · Option C approved (APR-01), 17 steps, day 20
--   Ridge Fire District (sample)· stage plan     · Option C approved (APR-01), 21 steps (17 from the task library + 4 follow-ups), day 34
-- Option rules, coverage and prices mirror lib/packages.ts: A = Identity + Accounts gaps, B = all but Network and Vendors,
-- C = all gaps + KH-MANAGED. Every price is read from price_table here; none is written in this file.
do $$
declare
  org record;
  v_run uuid;
  v_cov numeric;
  v_prop uuid;
  v_opt uuid;
  v_key text;
  v_codes text[];
  v_tasks text[];
  v_cover numeric;
  v_ms numeric;
  v_setup numeric;
  v_monthly numeric;
  v_base_codes text[];
  v_bkp_codes text[];
  v_setup_codes text[];
  v_narr_opts jsonb;
  v_cited jsonb;
  v_target numeric;
  v_apr uuid;
  v_apr_ref text;
  v_plan uuid;
  v_seq int[];
  v_step uuid;
  v_state text;
  v_ok text;
  v_ref text;
  g record;
  bp numeric; bkp numeric; managed numeric; setup_price numeric;
  madhu constant uuid := '0190a000-0000-7000-8000-0000000000a1';
  moon constant uuid := '0190a000-0000-7000-8000-0000000000a2';
  included_tasks constant text[] := array['T-MFA-01','T-ADM-01','T-ACC-01','T-ACC-02','T-DEV-01','T-MON-01','T-SHR-01','T-REC-01','T-REC-02'];
begin
  select price into bp from price_table where sku = 'SKU-M365BP';
  select price into bkp from price_table where sku = 'SKU-M365BKP';
  select price into managed from price_table where sku = 'KH-MANAGED';

  for org in
    select * from (values
      ('0190a000-0000-7000-8000-000000000006'::uuid, 'proposal', 'C', 0),
      ('0190a000-0000-7000-8000-000000000001'::uuid, 'plan', 'C', 19),
      ('0190a000-0000-7000-8000-000000000007'::uuid, 'plan', 'C', 33)
    ) as t(id, kind, chosen, day_offset)
  loop
    select id, coverage into v_run, v_cov from analysis_runs where organization_id = org.id order by started_at desc limit 1;
    if v_run is null then continue; end if;
    if exists (select 1 from proposals where organization_id = org.id) then continue; end if;

    -- Proposal v1 (tier from staff count: all three sample orgs have 10 to 49 staff, no government-cloud trigger)
    insert into proposals (organization_id, run_id, version, library_version, size_tier, status, selected_option, narrative, signed_by, signed_at, sent_at, created_at)
    values (org.id, v_run, 1, (select version from library_versions order by published_at desc limit 1), '10-49',
            case when org.kind = 'plan' then 'approved' else 'draft' end, case when org.kind = 'plan' then org.chosen else 'B' end, '{}',
            case when org.kind = 'plan' then madhu end,
            case when org.kind = 'plan' then now() - make_interval(days => org.day_offset + 3) end,
            case when org.kind = 'plan' then now() - make_interval(days => org.day_offset + 2) end,
            now() - make_interval(days => org.day_offset + 4))
    returning id into v_prop;

    v_narr_opts := '{}'; v_cited := '{}';
    foreach v_key in array array['A','B','C'] loop
      select coalesce(array_agg(g2.code order by g2.priority), '{}'), coalesce(array_agg(g2.remediation_task_id order by g2.priority), '{}')
        into v_codes, v_tasks
      from gaps g2
      where g2.run_id = v_run and g2.status <> 'closed'
        and (v_key = 'C' or (v_key = 'A' and g2.area in ('Identity','Accounts')) or (v_key = 'B' and g2.area not in ('Network','Vendors')));

      -- Coverage after = (covered + half of partial) / in scope, with the option's tasks counted as covered
      select round(((count(*) filter (where res = 'covered') + count(*) filter (where res = 'partial') / 2.0) / nullif(count(*), 0)) * 10000) / 100
        into v_cover
      from (select case when rr.result <> 'not_applicable' and r.remediation_task_id = any(v_tasks) then 'covered' else rr.result end as res
            from requirement_results rr join requirements r on r.id = rr.requirement_id where rr.run_id = v_run) x
      where res <> 'not_applicable';

      select price into setup_price from price_table where sku = 'KH-SETUP-' || v_key;
      v_ms := bp * (select staff_count from organizations where id = org.id)
            + case when 'T-BKP-01' = any(v_tasks) then bkp * (select staff_count from organizations where id = org.id) * 30 else 0 end;
      v_setup := setup_price;
      v_monthly := case when v_key = 'C' then managed * (select staff_count from organizations where id = org.id) else 0 end;

      select coalesce(array_agg(g2.code order by g2.priority) filter (where g2.remediation_task_id = any(included_tasks)), '{}'),
             coalesce(array_agg(g2.code order by g2.priority) filter (where g2.remediation_task_id = 'T-BKP-01'), '{}'),
             coalesce(array_agg(g2.code order by g2.priority) filter (where g2.remediation_task_id <> all(included_tasks) and g2.remediation_task_id <> 'T-BKP-01'), '{}')
        into v_base_codes, v_bkp_codes, v_setup_codes
      from gaps g2 where g2.run_id = v_run and g2.code = any(v_codes);

      insert into options (organization_id, proposal_id, key, title, summary, gaps_closed, coverage_after, ms_monthly, setup, monthly, timeline)
      values (org.id, v_prop, v_key,
              case v_key when 'A' then 'Foundation' when 'B' then 'Records and Recovery' else 'Managed' end,
              case v_key when 'A' then 'One agency account each, two-step sign-in, admin access and accounts in the agency’s name.'
                         when 'B' then 'Everything in A, plus backup, devices, records steps and staff IT rules.'
                         else 'Everything in B, plus network and vendors, ongoing support, monthly checks and a quarterly re-check.' end,
              coalesce(array_length(v_codes, 1), 0),
              -- Pine Hollow: Option B coverage was typed in before the last re-run, so the engine check fails until recalculated
              case when org.kind = 'proposal' and v_key = 'B' then v_cover - 5 else v_cover end,
              v_ms, v_setup, v_monthly,
              case v_key when 'A' then '30 days' when 'B' then '90 days' else '90 days, then ongoing' end)
      returning id into v_opt;

      insert into option_lines (organization_id, option_id, sku, qty, gaps_closed, note, sort)
      values (org.id, v_opt, 'SKU-M365BP', (select staff_count from organizations where id = org.id), v_base_codes,
              'Business Premium; F3 only for frontline staff with no desk device (none recorded).', 1);
      if 'T-BKP-01' = any(v_tasks) then
        insert into option_lines (organization_id, option_id, sku, qty, gaps_closed, note, sort)
        values (org.id, v_opt, 'SKU-M365BKP', (select staff_count from organizations where id = org.id) * 30, v_bkp_codes, 'Estimate: 30 GB per user', 2);
      end if;
      insert into option_lines (organization_id, option_id, sku, qty, gaps_closed, note, sort)
      values (org.id, v_opt, 'KH-SETUP-' || v_key, 1, v_setup_codes, 'KnackHook setup and project work', 3);
      if v_key = 'C' then
        insert into option_lines (organization_id, option_id, sku, qty, gaps_closed, note, sort)
        values (org.id, v_opt, 'KH-MANAGED', (select staff_count from organizations where id = org.id), v_codes, 'Keeps all gaps closed', 4);
      end if;

      v_narr_opts := v_narr_opts || jsonb_build_object(v_key,
        case when org.kind = 'proposal' and v_key = 'C'
             then 'Managed care means we guarantee the gaps stay closed, with monthly checks and a quarterly re-check (' || array_to_string(v_codes[1:3], ', ') || ').'
             else case v_key when 'A' then 'Foundation' when 'B' then 'Records and Recovery' else 'Managed' end
                  || ' closes ' || coalesce(array_length(v_codes, 1), 0) || ' gaps, starting with ' || array_to_string(v_codes[1:3], ', ') || '.' end);
      v_cited := v_cited || jsonb_build_object(v_key, to_jsonb(v_codes));
      if v_key = org.chosen then v_target := v_cover; end if;
    end loop;

    update proposals set narrative = jsonb_build_object(
      'intro', 'We found ' || (select count(*) from gaps where run_id = v_run and status <> 'closed') || ' gaps across '
               || (select count(distinct area) from gaps where run_id = v_run and status <> 'closed') || ' areas. Each option below lists the gaps it closes; nothing starts until you approve.',
      'options', v_narr_opts, 'cited', v_cited, 'source', 'stub', 'prompt_version', 'proposal-narrative@1')
    where id = v_prop;

    -- Checks as the API computes them (the GET recomputes and updates these rows in place)
    insert into proposal_checks (organization_id, proposal_id, code, label, passed, detail) values
      (org.id, v_prop, 'prices_dated', 'Prices from the price table, dated within 30 days', true,
        'Price table checked ' || (select string_agg(distinct to_char(checked_on, 'YYYY-MM-DD'), ', ') from price_table where sku in ('SKU-M365BP','SKU-M365BKP','KH-SETUP-A','KH-SETUP-B','KH-SETUP-C','KH-MANAGED'))),
      (org.id, v_prop, 'no_banned_words', 'No banned wording', org.kind <> 'proposal', case when org.kind = 'proposal' then '1 found: "guarantee"' else 'None found' end),
      (org.id, v_prop, 'options_cite_gaps', 'Every option cites the gaps it closes', true, '3 of 3 options cite their gaps'),
      (org.id, v_prop, 'approver_contact', 'Client approver on file and authorized', true,
        (select name || coalesce(', ' || title, '') || case when verified then ' · verified' else ' · not yet verified' end from contacts where organization_id = org.id and can_approve order by verified desc, created_at limit 1)),
      (org.id, v_prop, 'coverage_match', 'Coverage and gap counts match the engine', org.kind <> 'proposal',
        case when org.kind = 'proposal' then 'Option B coverage does not match the engine. Recalculate to fix.' else 'All options match the engine' end);

    insert into audit_log (organization_id, actor, action, entity, entity_id, after, at) values
      (org.id, 'staff:' || moon, 'proposal.create', 'proposal', v_prop::text, jsonb_build_object('version', 1, 'tier', '10-49', 'narrative', 'stub'), now() - make_interval(days => org.day_offset + 4)),
      (org.id, 'staff:' || moon, 'proposal.prices_filled', 'proposal', v_prop::text, jsonb_build_object('from', 'price_table'), now() - make_interval(days => org.day_offset + 4)),
      (org.id, 'staff:' || moon, 'proposal.edit', 'proposal', v_prop::text, jsonb_build_object('options', jsonb_build_array('C')), now() - make_interval(days => org.day_offset + 4) + interval '20 minutes');

    if org.kind <> 'plan' then continue; end if;

    insert into audit_log (organization_id, actor, action, entity, entity_id, after, at) values
      (org.id, 'staff:' || madhu, 'proposal.sign', 'proposal', v_prop::text, '{"status":"signed"}', now() - make_interval(days => org.day_offset + 3)),
      (org.id, 'staff:' || madhu, 'proposal.send', 'proposal', v_prop::text, '{"status":"sent"}', now() - make_interval(days => org.day_offset + 2));

    -- The approval link that was used, and the client's approval
    insert into client_links (organization_id, contact_id, purpose, token_hash, status, expires_at, ref_id, created_by, created_at, opened_at, submitted_at)
    values (org.id, (select id from contacts where organization_id = org.id and can_approve order by created_at limit 1), 'approve',
            digest(gen_random_bytes(32), 'sha256'), 'submitted', now() + interval '10 days', v_prop, madhu,
            now() - make_interval(days => org.day_offset + 2), now() - make_interval(days => org.day_offset + 1), now() - make_interval(days => org.day_offset));
    v_apr_ref := next_ref(org.id, 'APR');
    insert into approvals (organization_id, kind, ref, proposal_id, proposal_version, option_key, name, title, ip, user_agent, at)
    select org.id, 'proposal', v_apr_ref, v_prop, 1, org.chosen, c.name, c.title, '203.0.113.10', 'Sample browser', now() - make_interval(days => org.day_offset)
    from contacts c where c.organization_id = org.id and c.can_approve order by c.created_at limit 1
    returning id into v_apr;

    insert into plans (organization_id, approval_id, started_on, coverage_at_approval, coverage_target, created_at)
    values (org.id, v_apr, current_date - org.day_offset, v_cov, v_target, now() - make_interval(days => org.day_offset))
    returning id into v_plan;

    v_seq := array[0, 0, 0];
    for g in
      select g2.id, g2.code, g2.requirement_ids, t.id as task_id, t.title, t.lane, t.owner_role, t.needs_client_ok, t.proof
      from gaps g2 join remediation_tasks t on t.id = g2.remediation_task_id
      where g2.run_id = v_run and g2.status <> 'closed'
      order by g2.priority
    loop
      v_seq[g.lane] := v_seq[g.lane] + 1;
      -- Sample progress per client
      if org.id = '0190a000-0000-7000-8000-000000000001' then
        v_state := case when g.task_id in ('T-MFA-01','T-BKP-01','T-REC-03','T-ADM-01') then 'done'
                        when g.task_id in ('T-ACC-02','T-ACC-01') then 'in_progress' else 'todo' end;
        v_ok := case when not g.needs_client_ok then 'none' when v_state <> 'todo' then 'approved'
                     when g.task_id in ('T-DEV-01','T-SHR-01') then 'requested' else 'none' end;
      else
        v_state := case when g.lane = 1 or g.task_id in ('T-MON-01','T-REC-01') then 'done'
                        when g.task_id = 'T-DEV-01' then 'in_progress' else 'todo' end;
        v_ok := case when not g.needs_client_ok then 'none' when v_state <> 'todo' then 'approved'
                     when g.task_id in ('T-SHR-01','T-PWM-01') then 'requested' else 'none' end;
      end if;
      v_ref := null;
      insert into plan_steps (organization_id, plan_id, lane, seq, title, task_id, gap_ids, rule_ids, owner, state, needs_ok, ok_state, proof, done_at)
      values (org.id, v_plan, g.lane, v_seq[g.lane], g.title, g.task_id, array[g.id], g.requirement_ids, g.owner_role, v_state, g.needs_client_ok, v_ok,
              case when v_state = 'done' then jsonb_build_object('note', g.proof, 'by', 'staff:' || moon, 'at', now() - make_interval(days => greatest(org.day_offset - 10 - v_seq[g.lane], 1))) end,
              case when v_state = 'done' then now() - make_interval(days => greatest(org.day_offset - 10 - v_seq[g.lane], 1)) end)
      returning id into v_step;
      if v_ok = 'approved' then
        v_ref := next_ref(org.id, 'APR');
        insert into approvals (organization_id, kind, ref, plan_step_id, name, title, ip, user_agent, at)
        select org.id, 'step', v_ref, v_step, c.name, c.title, '203.0.113.10', 'Sample browser', now() - make_interval(days => org.day_offset - 1)
        from contacts c where c.organization_id = org.id and c.can_approve order by c.created_at limit 1;
        update plan_steps set approval_ref = v_ref where id = v_step;
      elsif v_ok = 'requested' then
        insert into client_links (organization_id, contact_id, purpose, token_hash, status, expires_at, ref_id, created_by, created_at)
        values (org.id, (select id from contacts where organization_id = org.id and can_approve order by created_at limit 1), 'step_ok',
                digest(gen_random_bytes(32), 'sha256'), 'sent', now() + interval '8 days', v_step, moon, now() - interval '6 days');
      end if;
    end loop;

    -- Ridge Fire: four follow-up steps on top of the task library
    if org.id = '0190a000-0000-7000-8000-000000000007' then
      insert into plan_steps (organization_id, plan_id, lane, seq, title, task_id, gap_ids, rule_ids, owner, state, needs_ok, ok_state)
      select org.id, v_plan, x.lane, 100 + x.n, x.title, null,
             coalesce((select array_agg(g3.id) from gaps g3 where g3.run_id = v_run and g3.remediation_task_id = x.task), '{}'),
             coalesce((select g3.requirement_ids from gaps g3 where g3.run_id = v_run and g3.remediation_task_id = x.task limit 1), '{}'),
             x.owner, 'todo', false, 'none'
      from (values
        (1, 2, 'Second restore test with the chief watching', 'T-BKP-01', 'technician'),
        (2, 2, 'Board briefing on the retention schedule', 'T-REC-01', 'technician + chief'),
        (3, 3, 'Phishing test after training', 'T-TRN-01', 'technician'),
        (4, 3, 'Book the first quarterly re-check', null, 'technician')
      ) as x(n, lane, title, task, owner);
    end if;

    -- Hand-off checks, computed the same way as lib/plan.ts refreshHandoff
    insert into handoff_checks (organization_id, code, passed, detail)
    select org.id, c.code,
           coalesce(bool_and(ps.state = 'done'), false) and count(ps.id) > 0,
           count(ps.id) filter (where ps.state = 'done') || ' of ' || count(ps.id) || ' plan steps done'
    from (values ('mfa_all', '^T-MFA-01$'), ('accounts_owned', '^T-ACC-02$'), ('backup_restore', '^T-BKP-01$'), ('records_steps', '^T-REC-'), ('it_rules_signed', '^T-POL-01$')) as c(code, pat)
    left join plan_steps ps on ps.plan_id = v_plan and ps.task_id ~ c.pat
    group by c.code
    on conflict (organization_id, code) do nothing;
    insert into handoff_checks (organization_id, code, passed, detail)
    select org.id, 'contacts_verified',
           count(*) > 0 and count(*) filter (where verified) = count(*) and count(*) filter (where verified and can_approve) > 0,
           count(*) filter (where verified) || ' of ' || count(*) || ' contacts verified'
    from contacts where organization_id = org.id and archived_at is null
    on conflict (organization_id, code) do nothing;
  end loop;
end $$;
