-- ============================================================================
-- Complete Rollback Script for Migration 035
-- Restores verbatim pre-035 `submit_team_project_google(...)` (from prod
-- kkxhnsqtigeqgcbljniu) and Migration 033 `lock_team_problem_statement_google(...)`.
-- ============================================================================

create or replace function public.submit_team_project_google(
  p_team_id text,
  p_repo_url text,
  p_demo_url text,
  p_deck_url text,
  p_summary text,
  p_tech_stack text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_submission_enabled boolean := false;
  v_deadline_raw text;
  v_deadline_ts timestamptz;
  v_repo text := nullif(pg_catalog.btrim(coalesce(p_repo_url, '')), '');
  v_demo text := nullif(pg_catalog.btrim(coalesce(p_demo_url, '')), '');
  v_deck text := nullif(pg_catalog.btrim(coalesce(p_deck_url, '')), '');
  v_summary text := pg_catalog.btrim(coalesce(p_summary, ''));
  v_stack text := nullif(pg_catalog.btrim(coalesce(p_tech_stack, '')), '');
  v_now timestamptz := pg_catalog.now();
  v_valid_deck_storage boolean := false;
begin
  if v_email = '' and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can submit the project.');
  end if;

  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  select coalesce(project_submission_enabled, false), submission_deadline
    into v_submission_enabled, v_deadline_raw
    from public.event_config
    where id = 'default';

  if not coalesce(v_submission_enabled, false) and not v_is_admin then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'SUBMISSION_DISABLED',
      'message', 'Online project submission is disabled. Project evaluation is conducted directly face-to-face.'
    );
  end if;

  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    if v_deadline_raw is not null and pg_catalog.btrim(v_deadline_raw) <> '' then
      begin
        v_deadline_ts := v_deadline_raw::timestamptz;
        if v_now > v_deadline_ts then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'Submission deadline has passed. Contact the Admin to unlock editing.');
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  if v_repo is null and v_demo is null and v_deck is null then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or pg_catalog.length(v_summary) > 4000 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;

  v_valid_deck_storage := (
    v_deck is not null
    and v_deck not like '%..%'
    and v_deck ~ ('^' || v_team.team_id || '/[A-Za-z0-9._-]+$')
  );
  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://' and not v_valid_deck_storage) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Submitted links must start with http:// or https:// (or be an uploaded team deck file).');
  end if;

  update public.teams
  set submission_repo_url = v_repo,
      submission_demo_url = v_demo,
      submission_deck_url = v_deck,
      submission_summary = v_summary,
      submission_tech_stack = v_stack,
      submitted_at = v_now,
      submission_edit_unlocked = false
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'PROJECT_SUBMISSION',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('auth', 'google_oauth', 'has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null)
  );

  return pg_catalog.jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$function$;

revoke execute on function public.submit_team_project_google(text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_team_project_google(text, text, text, text, text, text) to authenticated, service_role;

-- For lock_team_problem_statement_google, re-apply Migration 033.
notify pgrst, 'reload schema';
