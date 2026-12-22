-- ============================================================================
-- MIGRATION 003: TEAM LEADER GOOGLE OAUTH LOGIN & PASSWORDLESS RPCs
-- Only the registered Team Leader's verified Google account (`auth.jwt() ->> 'email'`)
-- can access their team portal, lock a Problem Statement, submit a project, or
-- request mentor help — eliminating shared passwords across 4 teammates.
--
-- Non-breaking: keeps legacy `verify_team_login` intact for non-Google emails.
-- ============================================================================

-- 1. Fetch the authenticated Team Leader's own team (strictly derived from Google JWT email)
create or replace function public.get_my_leader_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;

  select * into v_team
  from public.teams
  where lower(leader_email) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'message', 'No team is registered with ' || v_email || '. Please sign in with the exact Team Leader Google account used at registration.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHECKIN_REQUIRED',
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team) - 'team_password' - 'team_password_hash'
  );
end;
$$;

revoke execute on function public.get_my_leader_team() from public, anon;
grant execute on function public.get_my_leader_team() to authenticated, service_role;

-- 2. Lock Problem Statement via verified Team Leader Google JWT (concurrency-safe)
create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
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
  v_ps record;
  v_used integer;
begin
  if v_email = '' and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and lower(trim(coalesce(v_team.leader_email, ''))) <> v_email then
    return jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  perform pg_advisory_xact_lock(hashtext('ps_quota_' || coalesce(p_ps_code, '')));

  select * into v_ps
  from public.problem_statements
  where code = p_ps_code and active = true
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select count(*) into v_used
  from public.teams
  where problem_statement_locked = true
    and problem_statement_code = v_ps.code;

  if v_used >= v_ps.max_teams then
    return jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(trim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = now()
  where team_id = p_team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    p_team_id,
    jsonb_build_object('ps_code', v_ps.code, 'auth', 'google_oauth')
  );

  return jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

-- 3. Submit Project via verified Team Leader Google JWT (server-side deadline & one-time lock)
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

  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    select submission_deadline into v_deadline_raw from public.event_config where id = 'default';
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

-- 4. Mentor Request via verified Team Leader Google JWT (rate-limited max 3 open)
create or replace function public.create_mentor_request_google(
  p_team_id text,
  p_table_or_location text,
  p_category text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_staff boolean := public.auth_has_role(array['admin', 'coordinator']);
  v_team record;
  v_open_count integer;
  v_row public.mentor_requests%rowtype;
  v_cat text := lower(trim(coalesce(p_category, 'technical')));
begin
  if v_email = '' and not v_is_staff then
    return jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;
  if v_cat not in ('technical', 'pitch', 'hardware', 'general') then
    v_cat := 'general';
  end if;

  select * into v_team from public.teams where team_id = p_team_id;
  if not found or not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Checked-in team record not found.');
  end if;

  if not v_is_staff and lower(trim(coalesce(v_team.leader_email, ''))) <> v_email then
    return jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can request mentor help for this team.');
  end if;

  select count(*) into v_open_count
  from public.mentor_requests
  where team_id = p_team_id and status in ('open', 'claimed');

  if v_open_count >= 3 then
    return jsonb_build_object('ok', false, 'message', 'You already have 3 active mentor requests. Wait for one to be resolved.');
  end if;

  insert into public.mentor_requests (team_id, team_name, table_or_location, category, note, status)
  values (
    v_team.team_id,
    v_team.team_name,
    coalesce(nullif(left(trim(coalesce(p_table_or_location, '')), 80), ''), 'Main Hall'),
    v_cat,
    left(trim(coalesce(p_note, '')), 600),
    'open'
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'item', to_jsonb(v_row), 'message', 'Mentor request sent!');
end;
$$;

revoke execute on function public.create_mentor_request_google(text, text, text, text) from public, anon;
grant execute on function public.create_mentor_request_google(text, text, text, text) to authenticated, service_role;
