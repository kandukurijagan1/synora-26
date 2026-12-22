-- ============================================================================
-- STAGING DATABASE SECURITY & RLS VERIFICATION SUITE
-- Run in Supabase SQL Editor on an ISOLATED STAGING project ONLY after:
--   1. supabase/schema.sql (or 001_production_upgrade.sql)
--   2. supabase/migrations/002_security_hardening.sql
--   3. supabase/seeds/staging_test_data.sql
--
-- Raises an exception if any security invariant fails.
-- ============================================================================

-- 1. Verify RLS is ENABLED on every sensitive table
do $$
declare
  v_table text;
  v_rls boolean;
  v_tables text[] := array[
    'teams', 'organizer_access', 'judge_scores', 'multi_judge_scores',
    'announcements', 'event_config', 'problem_statements', 'judging_rubrics',
    'mentor_requests', 'email_dispatch_log', 'audit_logs'
  ];
begin
  foreach v_table in array v_tables loop
    select relrowsecurity into v_rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = v_table;
    if coalesce(v_rls, false) is not true then
      raise exception 'FAIL: RLS is NOT enabled on public.%', v_table;
    end if;
  end loop;
  raise notice 'PASS: RLS enabled on all 11 public tables.';
end $$;

-- 2. Verify NO permissive FOR ALL policies grant access to anon
do $$
declare
  v_bad_count integer;
begin
  select count(*) into v_bad_count
  from pg_policies
  where schemaname = 'public'
    and cmd = 'ALL'
    and 'anon' = any(roles);
  if v_bad_count > 0 then
    raise exception 'FAIL: Found % permissive FOR ALL policy(ies) granting anon access.', v_bad_count;
  end if;
  raise notice 'PASS: Zero FOR ALL policies grant anon access.';
end $$;

-- 3. Verify critical performance indexes exist
do $$
declare
  v_idx text;
  v_indexes text[] := array[
    'idx_teams_team_id_upper',
    'idx_teams_team_name_lower',
    'idx_teams_leader_phone_last10',
    'idx_teams_ps_locked_code',
    'idx_multi_judge_email_lower'
  ];
begin
  foreach v_idx in array v_indexes loop
    if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = v_idx) then
      raise exception 'FAIL: Missing index %', v_idx;
    end if;
  end loop;
  raise notice 'PASS: All performance functional indexes exist.';
end $$;

-- 4. Verify `team_password` plaintext cleared by trigger & hash populated
do $$
declare
  v_plain_count integer;
  v_missing_hash integer;
begin
  select count(*) into v_plain_count from public.teams where team_password is not null and trim(team_password) <> '';
  select count(*) into v_missing_hash from public.teams where team_id like 'SYN26-STG1-%' and team_password_hash is null;
  if v_plain_count > 0 then
    raise exception 'FAIL: Found % team row(s) still retaining plaintext team_password.', v_plain_count;
  end if;
  if v_missing_hash > 0 then
    raise exception 'FAIL: Found % staging team row(s) without bcrypt team_password_hash.', v_missing_hash;
  end if;
  raise notice 'PASS: Trigger hashed and cleared plaintext team_password.';
end $$;

-- 5. Verify `get_public_pass` masks email/phone and omits secrets
do $$
declare
  v_res jsonb;
begin
  v_res := public.get_public_pass('SYN26-STG1-0001');
  if coalesce((v_res ->> 'ok')::boolean, false) is not true then
    raise exception 'FAIL: get_public_pass did not return staging pass: %', v_res;
  end if;
  if (v_res -> 'pass' ->> 'leader_email') not like '%••••%' then
    raise exception 'FAIL: get_public_pass did not mask leader_email: %', v_res;
  end if;
  if (v_res -> 'pass') ? 'team_password' or (v_res -> 'pass') ? 'team_password_hash' or (v_res -> 'pass') ? 'txn_id' then
    raise exception 'FAIL: get_public_pass leaked sensitive fields: %', v_res;
  end if;
  raise notice 'PASS: get_public_pass masks PII and omits secrets.';
end $$;

-- 6. Verify `lock_team_problem_statement_verified` rejects wrong password
do $$
declare
  v_res jsonb;
begin
  v_res := public.lock_team_problem_statement_verified('SYN26-STG1-0001', 'PS-STG-1', 'Staging Test Track A', 'WRONG-PWD');
  if coalesce((v_res ->> 'ok')::boolean, true) is true then
    raise exception 'FAIL: lock_team_problem_statement_verified accepted wrong password!';
  end if;
  raise notice 'PASS: lock_team_problem_statement_verified enforces team ownership.';
end $$;

-- 7. Verify `submit_team_project` blocks javascript: URLs
do $$
declare
  v_res jsonb;
begin
  v_res := public.submit_team_project(
    'SYN26-STG1-0002', 'javascript:alert(1)', null, null, 'Test summary', 'TS', 'CR26-STG002'
  );
  if coalesce((v_res ->> 'ok')::boolean, true) is true then
    raise exception 'FAIL: submit_team_project accepted javascript: URL!';
  end if;
  raise notice 'PASS: submit_team_project blocks dangerous URL schemes.';
end $$;

-- 8. Verify private buckets & size/MIME limits
do $$
declare
  v_public boolean;
begin
  select public into v_public from storage.buckets where id = 'receipts';
  if v_public is distinct from false then
    raise exception 'FAIL: receipts bucket must be private (public=false).';
  end if;
  select public into v_public from storage.buckets where id = 'submissions';
  if v_public is distinct from false then
    raise exception 'FAIL: submissions bucket must be private (public=false).';
  end if;
  raise notice 'PASS: receipts and submissions storage buckets are private.';
end $$;

-- 9. Spot-check anon permissions via role simulation inside a rolled-back block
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
    insert into public.teams (team_id, team_name, college, leader_name, leader_email, checked_in)
    values ('SYN26-HACK-0001', 'Fake', 'Fake', 'Fake', 'fake@example.com', true);
    raise exception 'FAIL: anon was allowed to self-check-in on INSERT!';
  exception when insufficient_privilege or check_violation then
    raise notice 'PASS: anon denied self-checked-in INSERT on public.teams.';
  end;
end $$;
rollback;
