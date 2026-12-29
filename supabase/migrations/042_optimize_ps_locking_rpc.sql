-- ============================================================================
-- Migration 042: Optimize Atomic PS Locking Latency (Zero Atomicity Weakening)
-- ============================================================================
-- Problem investigated:
--   In 500-way simultaneous PS locking (10 PS × 50 teams/PS) on Supabase Free
--   Tier (Nano), `lock_team_problem_statement_google()` achieved 500/500 with
--   0 over-allocations, P50 = 2,627 ms, P95 = 3,453 ms.
--
-- Root cause inside the exclusive per-PS lock (`pg_advisory_xact_lock` +
-- `SELECT ... FROM problem_statements ... FOR UPDATE`):
--   1. It executed `SELECT count(*)::int FROM public.teams WHERE
--      problem_statement_locked = true AND problem_statement_code = v_ps.code`
--      while holding the exclusive lock — even though Migration 034 already
--      maintains exact transactional `problem_statements.locked_count` via
--      `trg_maintain_ps_locked_count`!
--   2. `maintain_ps_locked_count()` updated `problem_statements` using
--      `WHERE upper(btrim(code)) = v_new_code`, bypassing `problem_statements_pkey`.
--   3. `SELECT *` + `to_jsonb(v_team) - ...` fetched & stripped unused heavy
--      base64/password columns while still holding the exclusive lock.
--
-- What is preserved (100% atomic & identical security):
--   - `public.safe_auth_uid()` + `public.auth_email_is_verified()` + `leader_email` check.
--   - `SELECT ... FROM public.teams ... FOR UPDATE` (prevents same-team double-lock).
--   - `pg_advisory_xact_lock(hashtext('ps_quota_' || v_ps_code))` (prevents races).
--   - `SELECT ... FROM public.problem_statements ... FOR UPDATE` (exclusive row lock).
--   - Idempotent `ALREADY_LOCKED` return & `audit_logs` entry inside the same transaction.
--
-- Rollback: `supabase/rollbacks/042_rollback.sql`
-- ============================================================================

create or replace function public.maintain_ps_locked_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_locked boolean := false;
  v_new_locked boolean := false;
  v_old_code text := '';
  v_new_code text := '';
  v_rows integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_locked := coalesce(old.problem_statement_locked, false);
    v_old_code := pg_catalog.upper(pg_catalog.btrim(coalesce(old.problem_statement_code, '')));
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_locked := coalesce(new.problem_statement_locked, false);
    v_new_code := pg_catalog.upper(pg_catalog.btrim(coalesce(new.problem_statement_code, '')));
  end if;

  if v_old_locked = v_new_locked and v_old_code = v_new_code then
    return coalesce(new, old);
  end if;

  if v_old_locked and v_old_code <> '' then
    -- PK fast path first
    update public.problem_statements set locked_count = greatest(0, locked_count - 1) where code = v_old_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      update public.problem_statements
      set locked_count = greatest(0, locked_count - 1)
      where pg_catalog.upper(pg_catalog.btrim(code)) = v_old_code;
    end if;
  end if;

  if v_new_locked and v_new_code <> '' then
    -- PK fast path first
    update public.problem_statements set locked_count = locked_count + 1 where code = v_new_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      update public.problem_statements
      set locked_count = locked_count + 1
      where pg_catalog.upper(pg_catalog.btrim(code)) = v_new_code;
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

revoke execute on function public.maintain_ps_locked_count() from public, anon, authenticated;

create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_ps record;
  v_used integer;
begin
  if (v_uid is null or v_email = '') and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;
  if not v_is_admin and not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;

  -- Lock only the team row first (slim projection avoids reading base64 blobs)
  select
    t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
    t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
    t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
    t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
    t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
    t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
  into v_team
  from public.teams t
  where t.team_id = v_team_id
  for update;

  if not found then
    select
      t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
      t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
      t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
      t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
      t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
      t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
    into v_team
    from public.teams t
    where pg_catalog.upper(t.team_id) = v_team_id
    for update;
  end if;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.');
  end if;
  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;
  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'CHECKIN_REQUIRED', 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'code', 'ALREADY_LOCKED',
      'message', 'Your problem statement is already locked.',
      'team', pg_catalog.to_jsonb(v_team)
    );
  end if;

  -- Preserve strict per-PS mutual exclusion (advisory lock + row FOR UPDATE)
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));
  select ps.code, ps.title, ps.max_teams, ps.locked_count
  into v_ps
  from public.problem_statements ps
  where ps.code = v_ps_code and ps.active = true
  for update;

  if not found then
    select ps.code, ps.title, ps.max_teams, ps.locked_count
    into v_ps
    from public.problem_statements ps
    where pg_catalog.upper(ps.code) = v_ps_code and ps.active = true
    for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_PS', 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  -- O(1) transactional counter read under exclusive FOR UPDATE + advisory lock
  -- (eliminates O(K) count(*) scan of public.teams inside the critical section)
  v_used := greatest(0, coalesce(v_ps.locked_count, 0));
  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'PS_FULL', 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams t
  set
    problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
    problem_statement_code = v_ps.code,
    problem_statement_locked = true,
    problem_statement_locked_at = pg_catalog.now()
  where t.team_id = v_team.team_id
  returning
    t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
    t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
    t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
    t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
    t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
    t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
  into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'verified_oauth')
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'code', 'LOCKED',
    'message', 'Problem statement locked successfully!',
    'team', pg_catalog.to_jsonb(v_team)
  );
end;
$$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
