-- ============================================================================
-- Rollback for Migration 045
-- Reverts triggers to ignore `deleted_at` and restores pre-045 RPC bodies.
-- Run `044_rollback.sql` afterwards if removing `deleted_at` completely.
-- ============================================================================

drop trigger if exists trg_maintain_ps_locked_count on public.teams;
create trigger trg_maintain_ps_locked_count
  after insert or delete or update of problem_statement_locked, problem_statement_code on public.teams
  for each row execute function public.maintain_ps_locked_count();

drop trigger if exists trg_maintain_registration_counters on public.teams;
create trigger trg_maintain_registration_counters
  after insert or delete or update of members, member_details on public.teams
  for each row execute function public.maintain_registration_counters();

-- Re-apply original trigger functions (042/030) and reconcile all rows
create or replace function public.maintain_ps_locked_count()
returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_old_locked boolean := false; v_new_locked boolean := false; v_old_code text := ''; v_new_code text := ''; v_rows integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old_locked := coalesce(old.problem_statement_locked, false); v_old_code := pg_catalog.upper(pg_catalog.btrim(coalesce(old.problem_statement_code, ''))); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_new_locked := coalesce(new.problem_statement_locked, false); v_new_code := pg_catalog.upper(pg_catalog.btrim(coalesce(new.problem_statement_code, ''))); end if;
  if v_old_locked = v_new_locked and v_old_code = v_new_code then return coalesce(new, old); end if;
  if v_old_locked and v_old_code <> '' then
    update public.problem_statements set locked_count = greatest(0, locked_count - 1) where code = v_old_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then update public.problem_statements set locked_count = greatest(0, locked_count - 1) where pg_catalog.upper(pg_catalog.btrim(code)) = v_old_code; end if;
  end if;
  if v_new_locked and v_new_code <> '' then
    update public.problem_statements set locked_count = locked_count + 1 where code = v_new_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then update public.problem_statements set locked_count = locked_count + 1 where pg_catalog.upper(pg_catalog.btrim(code)) = v_new_code; end if;
  end if;
  return coalesce(new, old);
end; $$;

create or replace function public.maintain_registration_counters()
returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_old_del integer := 0; v_new_del integer := 0; v_team_delta integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old_del := 1 + greatest(case when pg_catalog.jsonb_typeof(old.members) = 'array' then pg_catalog.jsonb_array_length(old.members) else 0 end, case when pg_catalog.jsonb_typeof(old.member_details) = 'array' then pg_catalog.jsonb_array_length(old.member_details) else 0 end); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_new_del := 1 + greatest(case when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members) else 0 end, case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details) else 0 end); end if;
  if tg_op = 'INSERT' then v_team_delta := 1; elsif tg_op = 'DELETE' then v_team_delta := -1; elsif v_old_del = v_new_del then return null; end if;
  insert into public.registration_counters (id, total_teams, total_delegates, updated_at) values ('default', greatest(0, v_team_delta), greatest(0, v_new_del - v_old_del), pg_catalog.now())
  on conflict (id) do update set total_teams = greatest(0, public.registration_counters.total_teams + v_team_delta), total_delegates = greatest(0, public.registration_counters.total_delegates + (v_new_del - v_old_del)), updated_at = pg_catalog.now();
  return null;
end; $$;

-- Reconcile counters to all rows (ignoring deleted_at)
update public.problem_statements ps set locked_count = coalesce((
  select pg_catalog.count(*)::int from public.teams t
  where coalesce(t.problem_statement_locked, false) = true
    and pg_catalog.upper(pg_catalog.btrim(coalesce(t.problem_statement_code, ''))) = pg_catalog.upper(pg_catalog.btrim(ps.code))
), 0);

notify pgrst, 'reload schema';
-- Note: to fully restore pre-045 RPC bodies, re-apply Migrations 030 (get_public_pass),
-- 029 (get_public_leaderboard), 023 (get_teams_compact_summary), 021 (get_feedback_submitted_team_ids),
-- 032/036/040/041/042, or run `supabase/rollbacks/044_rollback.sql` followed by those files.
