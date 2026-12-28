-- ============================================================================
-- Complete Rollback Script for Migration 033
-- Restores EVERY database object modified or created by:
--   supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql
--
-- Objects restored:
--   1. Drops new RPC: public.get_team_portal_bootstrap()
--   2. Restores pre-033 definition & grants of:
--      public.lock_team_problem_statement_google(text, text, text)
--      (captured verbatim from live production kkxhnsqtigeqgcbljniu on 2026-12-27)
--
-- Does NOT modify tables, rows, indexes, RLS policies, or Migration 032 RPCs.
-- ============================================================================

drop function if exists public.get_team_portal_bootstrap();

create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_ps record;
  v_used integer;
begin
  if v_email = '' and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));

  select * into v_ps
  from public.problem_statements
  where pg_catalog.upper(code) = v_ps_code and active = true
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select pg_catalog.count(*)::int into v_used
  from public.teams
  where problem_statement_locked = true
    and problem_statement_code = v_ps.code;

  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = pg_catalog.now()
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'google_oauth')
  );

  return pg_catalog.jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$function$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
