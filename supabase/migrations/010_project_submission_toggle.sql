-- ============================================================================
-- MIGRATION 010: ADMIN TOGGLE FOR ONLINE PROJECT SUBMISSION HUB
-- Defaults to FALSE (direct face-to-face / in-person judge evaluation mode).
-- When FALSE, teams cannot see or submit the Project Submission Hub form.
-- When TRUE, Team Leaders can submit online (subject to deadline & lock rules).
--
-- Also enforces the toggle server-side inside submit_team_project_google()
-- and submit_team_project() so bypassed client requests are rejected.
-- ============================================================================

alter table public.event_config
  add column if not exists project_submission_enabled boolean not null default false;

-- Update Google OAuth Team Leader submission RPC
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
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_team record;
  v_submission_enabled boolean := false;
  v_deadline_raw text;
  v_deadline_ts timestamptz;
  v_repo text := nullif(trim(coalesce(p_repo_url, '')), '');
  v_demo text := nullif(trim(coalesce(p_demo_url, '')), '');
  v_deck text := nullif(trim(coalesce(p_deck_url, '')), '');
  v_summary text := trim(coalesce(p_summary, ''));
  v_stack text := nullif(trim(coalesce(p_tech_stack, '')), '');
  v_now timestamptz := now();
begin
  if v_email = '' and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and lower(trim(coalesce(v_team.leader_email, ''))) <> v_email then
    return jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can submit the project.');
  end if;

  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  select coalesce(project_submission_enabled, false), submission_deadline
    into v_submission_enabled, v_deadline_raw
    from public.event_config
    where id = 'default';

  if not coalesce(v_submission_enabled, false) and not v_is_admin then
    return jsonb_build_object(
      'ok', false,
      'code', 'SUBMISSION_DISABLED',
      'message', 'Online project submission is disabled. Project evaluation is conducted directly face-to-face.'
    );
  end if;

  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    if v_deadline_raw is not null and trim(v_deadline_raw) <> '' then
      begin
        v_deadline_ts := v_deadline_raw::timestamptz;
        if v_now > v_deadline_ts then
          return jsonb_build_object('ok', false, 'message', 'Submission deadline has passed. Contact the Admin to unlock editing.');
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  if v_repo is null and v_demo is null and v_deck is null then
    return jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or length(v_summary) > 4000 then
    return jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;
  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://') then
    return jsonb_build_object('ok', false, 'message', 'All submitted URLs must start with http:// or https://.');
  end if;

  update public.teams
  set submission_repo_url = v_repo,
      submission_demo_url = v_demo,
      submission_deck_url = v_deck,
      submission_summary = v_summary,
      submission_tech_stack = v_stack,
      submitted_at = v_now,
      submission_edit_unlocked = false
  where team_id = p_team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'PROJECT_SUBMISSION',
    'team',
    p_team_id,
    jsonb_build_object('auth', 'google_oauth', 'has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null)
  );

  return jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$$;

revoke execute on function public.submit_team_project_google(text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_team_project_google(text, text, text, text, text, text) to authenticated, service_role;

-- Update legacy submission RPC with the same server-side toggle & restrict anon execution
create or replace function public.submit_team_project(
  p_team_id text,
  p_repo_url text,
  p_demo_url text,
  p_deck_url text,
  p_summary text,
  p_tech_stack text,
  p_team_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team record;
  v_submission_enabled boolean := false;
  v_deadline_raw text;
  v_deadline_ts timestamptz;
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_repo text := nullif(trim(coalesce(p_repo_url, '')), '');
  v_demo text := nullif(trim(coalesce(p_demo_url, '')), '');
  v_deck text := nullif(trim(coalesce(p_deck_url, '')), '');
  v_summary text := trim(coalesce(p_summary, ''));
  v_stack text := nullif(trim(coalesce(p_tech_stack, '')), '');
  v_now timestamptz := now();
begin
  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin then
    if p_team_password is null or trim(p_team_password) = '' then
      return jsonb_build_object('ok', false, 'message', 'Team verification required to submit project.');
    end if;
    if v_team.team_password_hash is null or crypt(upper(trim(p_team_password)), v_team.team_password_hash) <> v_team.team_password_hash then
      return jsonb_build_object('ok', false, 'message', 'Unauthorized: invalid team credentials.');
    end if;
  end if;

  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  select coalesce(project_submission_enabled, false), submission_deadline
    into v_submission_enabled, v_deadline_raw
    from public.event_config
    where id = 'default';

  if not coalesce(v_submission_enabled, false) and not v_is_admin then
    return jsonb_build_object(
      'ok', false,
      'code', 'SUBMISSION_DISABLED',
      'message', 'Online project submission is disabled. Project evaluation is conducted directly face-to-face.'
    );
  end if;

  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    if v_deadline_raw is not null and trim(v_deadline_raw) <> '' then
      begin
        v_deadline_ts := v_deadline_raw::timestamptz;
        if v_now > v_deadline_ts then
          return jsonb_build_object('ok', false, 'message', 'Submission deadline has passed. Contact the Admin to unlock editing.');
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  if v_repo is null and v_demo is null and v_deck is null then
    return jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or length(v_summary) > 4000 then
    return jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;

  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://') then
    return jsonb_build_object('ok', false, 'message', 'All submitted URLs must start with http:// or https://.');
  end if;

  update public.teams
  set submission_repo_url = v_repo,
      submission_demo_url = v_demo,
      submission_deck_url = v_deck,
      submission_summary = v_summary,
      submission_tech_stack = v_stack,
      submitted_at = v_now,
      submission_edit_unlocked = false
  where team_id = p_team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    coalesce(auth.jwt() ->> 'email', v_team.leader_email),
    case when v_is_admin then 'admin' else 'team' end,
    'PROJECT_SUBMISSION',
    'team',
    p_team_id,
    jsonb_build_object('has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null)
  );

  return jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$$;

revoke execute on function public.submit_team_project(text, text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_team_project(text, text, text, text, text, text, text) to authenticated, service_role;
