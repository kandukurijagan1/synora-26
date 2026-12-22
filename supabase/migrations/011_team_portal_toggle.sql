-- ============================================================================
-- MIGRATION 011: ADMIN TOGGLE TO HIDE / RELEASE TEAM PORTAL
-- Defaults to FALSE (hidden until the Admin releases it from Event Setup).
-- When FALSE:
--   - Navbar hides the Team Portal button across desktop & mobile.
--   - /#team shows a "Team Portal Not Open Yet" screen.
--   - get_my_leader_team() blocks non-admin portal logins server-side.
-- Preserves all Migration 007 rules (TEAMMATE_NOT_ALLOWED, CHECKIN_REQUIRED).
-- ============================================================================

alter table public.event_config
  add column if not exists team_portal_enabled boolean not null default false;

create or replace function public.get_my_leader_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_portal_enabled boolean := false;
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;

  select coalesce(team_portal_enabled, false)
    into v_portal_enabled
    from public.event_config
    where id = 'default';

  if not coalesce(v_portal_enabled, false) and not v_is_admin then
    return jsonb_build_object(
      'ok', false,
      'code', 'TEAM_PORTAL_CLOSED',
      'message', 'The Team Portal is currently hidden by the organizer. Please check back once it is released.'
    );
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
