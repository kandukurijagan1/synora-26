-- ============================================================================
-- MIGRATION 007: STRICT TEAM-LEADER-ONLY PORTAL + TEAMMATE DETECTION
-- Ensures teammates listed in member_details:
--   1. CANNOT log into the Team Portal (clear TEAMMATE_NOT_ALLOWED error,
--      masked leader email only, zero private data leaked).
--   2. CANNOT re-register through the 5-step form only to fail at Step 5
--      (get_my_registered_team detects teammate membership immediately).
--   3. Remain blocked from locking PS, submitting projects, editing teams,
--      or polling leader status.
-- ============================================================================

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
  v_member_team record;
  v_masked_leader text;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;

  -- Strictly Team Leader ONLY
  select * into v_team
  from public.teams
  where lower(trim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    -- Check if caller is listed as a co-delegate/teammate (deny access with clear message)
    select team_id, team_name, leader_email
    into v_member_team
    from public.teams t
    where jsonb_typeof(t.member_details) = 'array'
      and exists (
        select 1
        from jsonb_array_elements(t.member_details) m
        where lower(trim(coalesce(m ->> 'email', ''))) = v_email
      )
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      v_masked_leader :=
        left(split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@'
        || coalesce(nullif(split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return jsonb_build_object(
        'ok', false,
        'code', 'TEAMMATE_NOT_ALLOWED',
        'team_id', v_member_team.team_id,
        'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.'
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Team Leader Google account used at registration.'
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

create or replace function public.get_my_registered_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  -- Primary check: verified Team Leader
  select * into v_team
  from public.teams
  where lower(trim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'role', 'leader',
      'team', to_jsonb(v_team)
        - 'team_password'
        - 'team_password_hash'
        - 'payment_screenshot_base64'
        - 'college_id_card_base64'
    );
  end if;

  -- Secondary check: already registered as a co-delegate/teammate on another team
  select team_id, team_name, leader_email
  into v_member_team
  from public.teams t
  where jsonb_typeof(t.member_details) = 'array'
    and exists (
      select 1
      from jsonb_array_elements(t.member_details) m
      where lower(trim(coalesce(m ->> 'email', ''))) = v_email
    )
  order by t.registered_at desc nulls last
  limit 1;

  if found then
    v_masked_leader :=
      left(split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
      || '••••@'
      || coalesce(nullif(split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
    return jsonb_build_object(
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

  return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No registration found for this Google account.');
end;
$$;

revoke execute on function public.get_my_registered_team() from public, anon;
grant execute on function public.get_my_registered_team() to authenticated, service_role;
