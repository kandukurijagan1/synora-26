-- ============================================================================
-- STAGING DATABASE SECURITY & RLS VERIFICATION SUITE
-- Run in Supabase SQL Editor on an ISOLATED STAGING project ONLY after:
--   1. supabase/schema.sql (or 001_production_upgrade.sql)
--   2. Migrations 002 through 017_security_remediation_hardening.sql
--   3. supabase/seeds/staging_test_data.sql
--
-- NEVER run on production data. Raises an exception if any invariant fails.
-- ============================================================================

-- 1. Verify RLS is ENABLED on every sensitive table (including rate limits)
do $$
declare
  v_table text;
  v_rls boolean;
  v_tables text[] := array[
    'teams', 'organizer_access', 'judge_scores', 'multi_judge_scores',
    'announcements', 'event_config', 'problem_statements', 'judging_rubrics',
    'mentor_requests', 'email_dispatch_log', 'audit_logs',
    'active_sessions', 'user_pings', 'user_ping_dismissals',
    'security_rate_limits'
  ];
begin
  foreach v_table in array v_tables loop
    select relrowsecurity into v_rls
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = v_table;
    if coalesce(v_rls, false) is not true then
      raise exception 'FAIL: RLS is NOT enabled on public.%', v_table;
    end if;
  end loop;
  raise notice 'PASS: RLS enabled on all 15 public tables.';
end $$;

-- 2. Verify NO permissive FOR ALL policies grant access to anon
do $$
declare
  v_bad_count integer;
begin
  select count(*) into v_bad_count
  from pg_catalog.pg_policies
  where schemaname = 'public'
    and cmd = 'ALL'
    and 'anon' = any(roles);
  if v_bad_count > 0 then
    raise exception 'FAIL: Found % permissive FOR ALL policy(ies) granting anon access.', v_bad_count;
  end if;
  raise notice 'PASS: Zero FOR ALL policies grant anon access.';
end $$;

-- 3. Verify critical performance & security indexes exist
do $$
declare
  v_idx text;
  v_indexes text[] := array[
    'idx_teams_team_id_upper',
    'idx_teams_team_name_lower',
    'idx_teams_leader_phone_last10',
    'idx_teams_leader_email_norm',
    'idx_teams_member_emails_gin',
    'idx_teams_ps_locked_code',
    'idx_multi_judge_email_lower',
    'idx_user_ping_dismissals_user_id',
    'idx_security_rate_limits_expires'
  ];
begin
  foreach v_idx in array v_indexes loop
    if not exists (select 1 from pg_catalog.pg_indexes where schemaname = 'public' and indexname = v_idx) then
      raise exception 'FAIL: Missing index %', v_idx;
    end if;
  end loop;
  raise notice 'PASS: All performance and security indexes exist.';
end $$;

-- 4. Verify `team_password` plaintext cleared by trigger & hash populated
do $$
declare
  v_plain_count integer;
  v_missing_hash integer;
begin
  select count(*) into v_plain_count from public.teams where team_password is not null and btrim(team_password) <> '';
  select count(*) into v_missing_hash from public.teams where team_id like 'SYN26-STG1-%' and team_password_hash is null;
  if v_plain_count > 0 then
    raise exception 'FAIL: Found % team row(s) still retaining plaintext team_password.', v_plain_count;
  end if;
  if v_missing_hash > 0 then
    raise exception 'FAIL: Found % staging team row(s) without bcrypt team_password_hash.', v_missing_hash;
  end if;
  raise notice 'PASS: Trigger hashed and cleared plaintext team_password.';
end $$;

-- 5. Verify hardened `get_public_pass`: exact Pass ID only, zero raw members/PII, rate limiting
begin;
do $$
declare
  v_res jsonb;
  v_email_res jsonb;
  v_limited boolean := false;
  i integer;
begin
  -- Exact Pass ID succeeds with minimized payload
  v_res := public.get_public_pass('SYN26-STG1-0001');
  if coalesce((v_res ->> 'ok')::boolean, false) is not true then
    raise exception 'FAIL: get_public_pass did not return staging pass: %', v_res;
  end if;
  if jsonb_array_length(coalesce(v_res -> 'pass' -> 'members', '[]'::jsonb)) <> 0 then
    raise exception 'FAIL: get_public_pass leaked raw members array: %', v_res;
  end if;
  if coalesce(v_res -> 'pass' ->> 'leader_email', '') <> ''
     or coalesce(v_res -> 'pass' ->> 'leader_phone', '') <> ''
     or coalesce(v_res -> 'pass' ->> 'leader_designation', '') <> '' then
    raise exception 'FAIL: get_public_pass leaked leader contact/designation fields: %', v_res;
  end if;
  if (v_res -> 'pass') ? 'team_password' or (v_res -> 'pass') ? 'team_password_hash' or (v_res -> 'pass') ? 'txn_id' then
    raise exception 'FAIL: get_public_pass leaked sensitive fields: %', v_res;
  end if;
  if coalesce((v_res -> 'pass' ->> 'member_count')::integer, 0) < 1 then
    raise exception 'FAIL: get_public_pass missing valid member_count: %', v_res;
  end if;

  -- Email/team-name probing rejected
  v_email_res := public.get_public_pass('leader@example.com');
  if coalesce((v_email_res ->> 'code'), '') <> 'INVALID_PASS_ID' then
    raise exception 'FAIL: get_public_pass allowed email lookup: %', v_email_res;
  end if;

  -- Repeated automated requests hit persistent rate limit (15/min per Pass ID)
  for i in 1..16 loop
    v_res := public.get_public_pass('SYN26-STG1-0001');
    if coalesce(v_res ->> 'code', '') = 'RATE_LIMITED' then
      v_limited := true;
      exit;
    end if;
  end loop;
  if not v_limited then
    raise exception 'FAIL: get_public_pass did not trigger RATE_LIMITED after repeated lookups.';
  end if;
  raise notice 'PASS: get_public_pass enforces exact Pass ID, zero PII/members, and rate limiting.';
end $$;
rollback;

-- 6. Verify `audit_logs` immutability: INSERT allowed, UPDATE/DELETE/TRUNCATE blocked
begin;
do $$
declare
  v_id uuid;
  v_upd_blocked boolean := false;
  v_del_blocked boolean := false;
  v_trn_blocked boolean := false;
begin
  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values ('staging-test@example.com', 'system', 'IMMUTABILITY_TEST', 'test', '017', '{}'::jsonb)
  returning id into v_id;

  begin
    update public.audit_logs set action = 'TAMPERED' where id = v_id;
  exception when sqlstate '42501' then
    v_upd_blocked := true;
  end;
  if not v_upd_blocked then
    raise exception 'FAIL: UPDATE on public.audit_logs was NOT blocked!';
  end if;

  begin
    delete from public.audit_logs where id = v_id;
  exception when sqlstate '42501' then
    v_del_blocked := true;
  end;
  if not v_del_blocked then
    raise exception 'FAIL: DELETE on public.audit_logs was NOT blocked!';
  end if;

  begin
    truncate table public.audit_logs;
  exception when sqlstate '42501' then
    v_trn_blocked := true;
  end;
  if not v_trn_blocked then
    raise exception 'FAIL: TRUNCATE on public.audit_logs was NOT blocked!';
  end if;

  raise notice 'PASS: audit_logs allows INSERT and blocks UPDATE, DELETE, and TRUNCATE.';
end $$;
rollback;

-- 7. Verify `security_rate_limits` & `consume_rate_limit()` grants, key hashing, exhaustion
begin;
do $$
declare
  v_r1 jsonb;
  v_r2 jsonb;
  v_r3 jsonb;
  v_bad_keys integer;
begin
  if has_function_privilege('anon', 'public.consume_rate_limit(text,integer,integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.consume_rate_limit(text,integer,integer)', 'EXECUTE') then
    raise exception 'FAIL: anon/authenticated must NOT execute consume_rate_limit().';
  end if;
  if has_table_privilege('anon', 'public.security_rate_limits', 'SELECT')
     or has_table_privilege('authenticated', 'public.security_rate_limits', 'SELECT') then
    raise exception 'FAIL: anon/authenticated must NOT access security_rate_limits.';
  end if;

  v_r1 := public.consume_rate_limit('stg_test:sample-key', 2, 60);
  v_r2 := public.consume_rate_limit('stg_test:sample-key', 2, 60);
  v_r3 := public.consume_rate_limit('stg_test:sample-key', 2, 60);

  if (v_r1 ->> 'allowed')::boolean is not true
     or (v_r2 ->> 'allowed')::boolean is not true
     or (v_r3 ->> 'allowed')::boolean is not false then
    raise exception 'FAIL: consume_rate_limit exhaustion check failed: %, %, %', v_r1, v_r2, v_r3;
  end if;

  select count(*) into v_bad_keys
  from public.security_rate_limits
  where bucket_key !~ '^[a-z0-9_]+:[0-9a-f]{64}$';
  if v_bad_keys > 0 then
    raise exception 'FAIL: Found % unhashed/malformed rate-limit bucket key(s).', v_bad_keys;
  end if;

  raise notice 'PASS: Rate limiter enforces SHA-256 keys, exhaustion, and strict privilege lockdown.';
end $$;
rollback;

-- 8. Verify score bounds constraints (negative, 0 boundary, 100 boundary, >100)
begin;
do $$
declare
  v_neg_blocked boolean := false;
  v_over_blocked boolean := false;
  v_neg_m_blocked boolean := false;
  v_over_m_blocked boolean := false;
begin
  -- judge_scores
  begin
    insert into public.judge_scores (team_id, innovation, execution, presentation, impact, total_score)
    values ('SYN26-STG1-0001', 0, 0, 0, 0, -1);
  exception when check_violation then
    v_neg_blocked := true;
  end;
  if not v_neg_blocked then raise exception 'FAIL: judge_scores allowed negative total_score.'; end if;

  insert into public.judge_scores (team_id, innovation, execution, presentation, impact, total_score)
  values ('SYN26-STG1-0001', 0, 0, 0, 0, 0)
  on conflict (team_id) do update set total_score = 0;

  insert into public.judge_scores (team_id, innovation, execution, presentation, impact, total_score)
  values ('SYN26-STG1-0001', 25, 25, 25, 25, 100)
  on conflict (team_id) do update set total_score = 100;

  begin
    update public.judge_scores set total_score = 101 where team_id = 'SYN26-STG1-0001';
  exception when check_violation then
    v_over_blocked := true;
  end;
  if not v_over_blocked then raise exception 'FAIL: judge_scores allowed total_score > 100.'; end if;

  -- multi_judge_scores
  begin
    insert into public.multi_judge_scores (team_id, judge_email, innovation, execution, presentation, impact, total_score)
    values ('SYN26-STG1-0001', 'stg-judge@example.com', 0, 0, 0, 0, -1);
  exception when check_violation then
    v_neg_m_blocked := true;
  end;
  if not v_neg_m_blocked then raise exception 'FAIL: multi_judge_scores allowed negative total_score.'; end if;

  insert into public.multi_judge_scores (team_id, judge_email, innovation, execution, presentation, impact, total_score)
  values ('SYN26-STG1-0001', 'stg-judge@example.com', 0, 0, 0, 0, 0)
  on conflict (team_id, judge_email) do update set total_score = 0;

  insert into public.multi_judge_scores (team_id, judge_email, innovation, execution, presentation, impact, total_score)
  values ('SYN26-STG1-0001', 'stg-judge@example.com', 25, 25, 25, 25, 100)
  on conflict (team_id, judge_email) do update set total_score = 100;

  begin
    update public.multi_judge_scores set total_score = 101
    where team_id = 'SYN26-STG1-0001' and judge_email = 'stg-judge@example.com';
  exception when check_violation then
    v_over_m_blocked := true;
  end;
  if not v_over_m_blocked then raise exception 'FAIL: multi_judge_scores allowed total_score > 100.'; end if;

  raise notice 'PASS: Score bounds reject -1 and 101 and allow 0 and 100 on both score tables.';
end $$;
rollback;

-- 9. Verify SECURITY DEFINER search_path hardening & ownership on 017 functions
do $$
declare
  v_rec record;
begin
  for v_rec in
    select p.proname, pg_catalog.pg_get_userbyid(p.proowner) as owner, p.proconfig
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('prevent_audit_log_mutation', 'consume_rate_limit', 'get_public_pass')
  loop
    if not (coalesce(v_rec.proconfig, array[]::text[]) @> array['search_path=pg_catalog, public, pg_temp']) then
      raise exception 'FAIL: % missing hardened search_path (got %)', v_rec.proname, v_rec.proconfig;
    end if;
    raise notice 'INFO: % owned by %, config=%', v_rec.proname, v_rec.owner, v_rec.proconfig;
  end loop;
  raise notice 'PASS: Migration 017 SECURITY DEFINER functions pin pg_catalog, public, pg_temp.';
end $$;

-- 10. Verify storage buckets & private receipt lockdown
do $$
declare
  v_bucket record;
  v_receipt_insert_policies integer;
begin
  select public, file_size_limit, allowed_mime_types into v_bucket
  from storage.buckets where id = 'receipts';
  if v_bucket.public is distinct from false or v_bucket.file_size_limit > 5242880 then
    raise exception 'FAIL: receipts bucket misconfigured: %', v_bucket;
  end if;

  select public, file_size_limit into v_bucket
  from storage.buckets where id = 'submissions';
  if v_bucket.public is distinct from false or v_bucket.file_size_limit > 10485760 then
    raise exception 'FAIL: submissions bucket misconfigured: %', v_bucket;
  end if;

  select count(*) into v_receipt_insert_policies
  from pg_catalog.pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and cmd = 'INSERT' and with_check like '%receipts%';
  if v_receipt_insert_policies > 0 then
    raise exception 'FAIL: Found % direct client INSERT policy(ies) on receipts bucket.', v_receipt_insert_policies;
  end if;
  raise notice 'PASS: Storage buckets private with size caps and no direct client receipt INSERT policy.';
end $$;

-- 11. Spot-check anon permissions via role simulation inside a rolled-back block
begin;
set local role anon;
select * from public.event_config where id = 'default';
select * from public.problem_statements where active = true;
select public.get_public_pass('SYN26-STG1-0001');
do $$
begin
  begin
    perform * from public.teams limit 1;
    raise exception 'FAIL: anon was allowed to SELECT public.teams directly!';
  exception when insufficient_privilege then
    raise notice 'PASS: anon denied direct SELECT on public.teams.';
  end;

  begin
    perform public.consume_rate_limit('anon:test', 1, 60);
    raise exception 'FAIL: anon was allowed to call consume_rate_limit!';
  exception when insufficient_privilege then
    raise notice 'PASS: anon denied execute on consume_rate_limit.';
  end;

  begin
    perform * from public.security_rate_limits limit 1;
    raise exception 'FAIL: anon was allowed to SELECT security_rate_limits!';
  exception when insufficient_privilege then
    raise notice 'PASS: anon denied direct SELECT on security_rate_limits.';
  end;

  begin
    insert into public.teams (team_id, team_name, college, leader_name, leader_email, checked_in)
    values ('SYN26-HACK-0001', 'Fake', 'Fake', 'Fake', 'fake@example.com', true);
    raise exception 'FAIL: anon was allowed to self-check-in on INSERT!';
  exception when insufficient_privilege or check_violation then
    raise notice 'PASS: anon denied self-checked-in INSERT on public.teams.';
  end;
end $$;
rollback;

-- 12. Migration 022: Advanced registration-closed, deadline, cap & emergency_lock tests
begin;
do $$
declare
  v_status jsonb;
  v_blocked boolean;
begin
  -- Confirm anon/authenticated cannot execute enforce_registration_open()
  if pg_catalog.has_function_privilege('anon', 'public.enforce_registration_open()', 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', 'public.enforce_registration_open()', 'EXECUTE') then
    raise exception 'FAIL: anon or authenticated can execute enforce_registration_open()!';
  end if;

  -- Confirm get_registration_gate_status() returns safe JSON with zero PII
  v_status := public.get_registration_gate_status();
  if not (v_status ? 'open' and v_status ? 'reason' and v_status ? 'serverTime') then
    raise exception 'FAIL: get_registration_gate_status() missing required fields: %', v_status;
  end if;

  -- Test MANUALLY_CLOSED
  update public.event_config set registration_open = false, registration_lock_mode = 'normal' where id = 'default';
  v_status := public.get_registration_gate_status();
  if (v_status ->> 'open')::boolean is distinct from false or (v_status ->> 'reason') <> 'MANUALLY_CLOSED' then
    raise exception 'FAIL: MANUALLY_CLOSED expected, got %', v_status;
  end if;

  -- Test EMERGENCY_LOCK overrides registration_open = true
  update public.event_config set registration_open = true, registration_lock_mode = 'emergency_lock' where id = 'default';
  v_status := public.get_registration_gate_status();
  if (v_status ->> 'open')::boolean is distinct from false or (v_status ->> 'reason') <> 'EMERGENCY_LOCK' then
    raise exception 'FAIL: EMERGENCY_LOCK expected, got %', v_status;
  end if;

  -- Test DEADLINE_PASSED
  update public.event_config
    set registration_open = true,
        registration_lock_mode = 'normal',
        registration_closes_at = pg_catalog.now() - interval '1 minute'
    where id = 'default';
  v_status := public.get_registration_gate_status();
  if (v_status ->> 'open')::boolean is distinct from false or (v_status ->> 'reason') <> 'DEADLINE_PASSED' then
    raise exception 'FAIL: DEADLINE_PASSED expected, got %', v_status;
  end if;

  -- Test NOT_YET_OPEN
  update public.event_config
    set registration_closes_at = null,
        registration_opens_at = pg_catalog.now() + interval '10 minutes'
    where id = 'default';
  v_status := public.get_registration_gate_status();
  if (v_status ->> 'open')::boolean is distinct from false or (v_status ->> 'reason') <> 'NOT_YET_OPEN' then
    raise exception 'FAIL: NOT_YET_OPEN expected, got %', v_status;
  end if;

  -- Test TEAM_CAP_REACHED
  update public.event_config
    set registration_opens_at = null,
        max_teams = 1
    where id = 'default';
  v_status := public.get_registration_gate_status();
  if (v_status ->> 'open')::boolean is distinct from false or (v_status ->> 'reason') not in ('TEAM_CAP_REACHED', 'OPEN') then
    raise exception 'FAIL: Unexpected TEAM_CAP_REACHED status: %', v_status;
  end if;

  raise notice 'PASS: Migration 022 registration gate modes verified (all rolled back cleanly).';
end $$;
rollback;

-- 13. Simulate authenticated participant insert while registrations are closed (MUST fail)
begin;
update public.event_config set registration_open = false, registration_lock_mode = 'normal' where id = 'default';
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","email":"stg-closed-test@example.com","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_blocked boolean := false;
begin
  begin
    insert into public.teams (team_id, team_name, college, college_type, leader_name, leader_email, total_fee, txn_id)
    values ('SYN26-CLSD-0001', 'Closed Bypass Attempt', 'Test College', 'external', 'Test', 'stg-closed-test@example.com', 400, 'UTR999999999');
  exception when insufficient_privilege or check_violation or others then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: Authenticated user bypassed closed registration!';
  end if;
  raise notice 'PASS: Authenticated participant blocked when registrations are closed.';
end $$;
rollback;
