-- ============================================================================
-- Rollback for Migration 042: Restore exact Migration 038/034 definitions
-- ============================================================================

create or replace function public.maintain_ps_locked_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_locked boolean := false; v_new_locked boolean := false;
  v_old_code text := ''; v_new_code text := '';
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_locked := coalesce(old.problem_statement_locked, false);
    v_old_code := pg_catalog.upper(pg_catalog.btrim(coalesce(old.problem_statement_code, '')));
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_locked := coalesce(new.problem_statement_locked, false);
    v_new_code := pg_catalog.upper(pg_catalog.btrim(coalesce(new.problem_statement_code, '')));
  end if;
  if v_old_locked = v_new_locked and v_old_code = v_new_code then return coalesce(new, old); end if;
  if v_old_locked and v_old_code <> '' then
    update public.problem_statements set locked_count = greatest(0, locked_count - 1) where pg_catalog.upper(pg_catalog.btrim(code)) = v_old_code;
  end if;
  if v_new_locked and v_new_code <> '' then
    update public.problem_statements set locked_count = locked_count + 1 where pg_catalog.upper(pg_catalog.btrim(code)) = v_new_code;
  end if;
  return coalesce(new, old);
end;
$$;

revoke execute on function public.maintain_ps_locked_count() from public, anon, authenticated;

create or replace function public.lock_team_problem_statement_google(p_team_id text, p_ps_code text, p_ps_label text)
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
  v_team public.teams%rowtype; v_ps record; v_used integer;
begin
  if (v_uid is null or v_email = '') and not v_is_admin then return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.'); end if;
  if not v_is_admin and not public.auth_email_is_verified() then return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.'); end if;
  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update; end if;
  if not found then return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.'); end if;
  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can lock the problem statement.'); end if;
  if not coalesce(v_team.checked_in, false) then return pg_catalog.jsonb_build_object('ok', false, 'code', 'CHECKIN_REQUIRED', 'message', 'Attendance check-in is required first.'); end if;
  if coalesce(v_team.problem_statement_locked, false) then return pg_catalog.jsonb_build_object('ok', true, 'code', 'ALREADY_LOCKED', 'message', 'Your problem statement is already locked.', 'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));
  select * into v_ps from public.problem_statements where code = v_ps_code and active = true for update;
  if not found then select * into v_ps from public.problem_statements where pg_catalog.upper(code) = v_ps_code and active = true for update; end if;
  if not found then return pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_PS', 'message', 'Selected problem statement is invalid or inactive.'); end if;
  select pg_catalog.count(*)::int into v_used from public.teams where problem_statement_locked = true and problem_statement_code = v_ps.code;
  if v_used >= v_ps.max_teams then return pg_catalog.jsonb_build_object('ok', false, 'code', 'PS_FULL', 'message', 'This problem statement has reached its maximum team quota.'); end if;
  update public.teams set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title), problem_statement_code = v_ps.code, problem_statement_locked = true, problem_statement_locked_at = pg_catalog.now() where team_id = v_team.team_id returning * into v_team;
  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details) values (v_email, case when v_is_admin then 'admin' else 'team_leader' end, 'LOCK_PROBLEM_STATEMENT', 'team', v_team.team_id, pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'verified_oauth'));
  return pg_catalog.jsonb_build_object('ok', true, 'code', 'LOCKED', 'message', 'Problem statement locked successfully!', 'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64');
end;
$$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
