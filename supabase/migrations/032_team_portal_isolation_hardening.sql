-- ============================================================================
-- Migration 032: Team Portal Identity Isolation & Concurrent Request Hardening
-- ============================================================================
-- Additive, idempotent, non-destructive migration for Postgres 15/16/17.
-- Hardens Team Portal SECURITY DEFINER RPCs against search_path hijacking,
-- missing auth.uid() checks, un-normalized team_id inputs, and concurrent
-- double-submit races on mentor requests.
--
-- Hardened functions:
--   1. public.get_my_leader_team()
--   2. public.get_my_registered_team()
--   3. public.get_my_leader_team_status()
--   4. public.create_mentor_request_google(text, text, text, text)
-- ============================================================================

create or replace function public.get_my_leader_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;

  select * into v_team
  from public.teams
  where pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    select team_id, team_name, leader_email
    into v_member_team
    from public.teams t
    where public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      v_masked_leader :=
        pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@'
        || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'TEAMMATE_NOT_ALLOWED',
        'team_id', v_member_team.team_id,
        'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.'
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Team Leader Google account used at registration.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CHECKIN_REQUIRED',
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64'
  );
end;
$$;

revoke execute on function public.get_my_leader_team() from public, anon;
grant execute on function public.get_my_leader_team() to authenticated, service_role;

create or replace function public.get_my_registered_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'role', 'leader',
      'team', pg_catalog.to_jsonb(v_team)
        - 'team_password'
        - 'team_password_hash'
        - 'payment_screenshot_base64'
        - 'college_id_card_base64'
    );
  end if;

  select team_id, team_name, leader_email
  into v_member_team
  from public.teams t
  where public.extract_lower_emails(t.member_details) @> array[v_email]
  order by t.registered_at desc nulls last
  limit 1;

  if found then
    v_masked_leader :=
      pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
      || '••••@'
      || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'TEAMMATE_ONLY',
      'teamId', v_member_team.team_id,
      'teamName', v_member_team.team_name,
      'maskedLeaderEmail', v_masked_leader,
      'message', 'You are already registered as a team member (not Team Leader) of "'
        || v_member_team.team_name || '" (' || v_member_team.team_id
        || '). Only the Team Leader (' || v_masked_leader || ') can view/edit team registration or log into the Team Portal.'
    );
  end if;

  return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No registration found for this Google account.');
end;
$$;

revoke execute on function public.get_my_registered_team() from public, anon;
grant execute on function public.get_my_registered_team() to authenticated, service_role;

create or replace function public.get_my_leader_team_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_evaluated boolean := false;
  v_mentors jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No team linked to this Google account.');
  end if;

  select (
    exists(select 1 from public.judge_scores js where js.team_id = v_team.team_id)
    or exists(select 1 from public.multi_judge_scores mjs where mjs.team_id = v_team.team_id)
  ) into v_evaluated;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(mr) order by mr.created_at desc), '[]'::jsonb)
  into v_mentors
  from (
    select id, team_id, team_name, table_or_location, category, note, status, claimed_by, created_at
    from public.mentor_requests
    where team_id = v_team.team_id
    order by created_at desc
    limit 20
  ) mr;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
    'evaluated', v_evaluated,
    'mentorRequests', v_mentors
  );
end;
$$;

revoke execute on function public.get_my_leader_team_status() from public, anon;
grant execute on function public.get_my_leader_team_status() to authenticated, service_role;

create or replace function public.create_mentor_request_google(
  p_team_id text,
  p_table_or_location text,
  p_category text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_is_staff boolean := public.auth_has_role(array['admin'::text, 'coordinator'::text]);
  v_team record;
  v_open_count integer;
  v_row public.mentor_requests%rowtype;
  v_cat text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_category, 'technical')));
begin
  if (v_uid is null or v_email = '') and not v_is_staff then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;
  if v_cat not in ('technical', 'pitch', 'hardware', 'general') then
    v_cat := 'general';
  end if;

  -- Lock owning team row FOR UPDATE so concurrent clicks cannot exceed max 3 open requests
  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  end if;
  if not found or not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Checked-in team record not found.');
  end if;

  if not v_is_staff and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can request mentor help for this team.');
  end if;

  select pg_catalog.count(*)::integer into v_open_count
  from public.mentor_requests
  where team_id = v_team.team_id and status in ('open', 'claimed');

  if v_open_count >= 3 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'You already have 3 active mentor requests. Wait for one to be resolved.');
  end if;

  insert into public.mentor_requests (team_id, team_name, table_or_location, category, note, status)
  values (
    v_team.team_id,
    v_team.team_name,
    coalesce(nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_table_or_location, '')), 80), ''), 'Main Hall'),
    v_cat,
    pg_catalog.left(pg_catalog.btrim(coalesce(p_note, '')), 600),
    'open'
  )
  returning * into v_row;

  return pg_catalog.jsonb_build_object('ok', true, 'request', pg_catalog.to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_mentor_request_google(text, text, text, text) from public, anon;
grant execute on function public.create_mentor_request_google(text, text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
