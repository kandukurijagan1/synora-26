-- ============================================================================
-- MIGRATION 006: LOCKED POST-REGISTRATION TEAM VIEW + ADMIN ONE-TIME EDIT UNLOCK
-- Once a verified Team Leader registers, their team details are displayed in
-- read-only locked mode on /#register. Only an Admin can grant one-time edit
-- access; after saving changes, the registration automatically re-locks.
-- ============================================================================

alter table public.teams
  add column if not exists registration_edit_unlocked boolean not null default false;

-- 1. Authenticated leader fetches their own registered team (works before OR after check-in)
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
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where lower(trim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No registration found for this Google account.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64'
  );
end;
$$;

revoke execute on function public.get_my_registered_team() from public, anon;
grant execute on function public.get_my_registered_team() to authenticated, service_role;

-- 2. Leader updates ONLY allowed fields when admin has unlocked one-time edit access
create or replace function public.update_my_registered_team(
  p_team_id text,
  p_team_name text,
  p_college text,
  p_college_type text,
  p_participant_category text,
  p_leader_name text,
  p_leader_phone text,
  p_leader_designation text,
  p_members jsonb,
  p_member_details jsonb,
  p_txn_id text default null,
  p_internal_reg_no text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team public.teams%rowtype;
  v_team_name text := left(trim(coalesce(p_team_name, '')), 120);
  v_college text := left(trim(coalesce(p_college, '')), 160);
  v_college_type text := case when lower(trim(coalesce(p_college_type, ''))) = 'internal' then 'internal' else 'external' end;
  v_cat text := case when lower(trim(coalesce(p_participant_category, ''))) = 'faculty' then 'faculty' else 'student' end;
  v_leader_name text := left(trim(coalesce(p_leader_name, '')), 120);
  v_leader_phone text := left(regexp_replace(coalesce(p_leader_phone, ''), '[^0-9+ ]', '', 'g'), 20);
  v_leader_desig text := left(trim(coalesce(p_leader_designation, '')), 100);
  v_txn text := nullif(left(trim(coalesce(p_txn_id, '')), 80), '');
  v_reg_no text := nullif(left(trim(coalesce(p_internal_reg_no, '')), 60), '');
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where team_id = p_team_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team record not found.');
  end if;

  if lower(trim(coalesce(v_team.leader_email, ''))) <> v_email then
    return jsonb_build_object('ok', false, 'message', 'Forbidden: only the registered Team Leader can modify this team.');
  end if;

  if not coalesce(v_team.registration_edit_unlocked, false) then
    return jsonb_build_object('ok', false, 'message', 'Registration is locked. Please request Admin permission to edit your details.');
  end if;

  if length(v_team_name) < 2 or length(v_college) < 2 or length(v_leader_name) < 2 then
    return jsonb_build_object('ok', false, 'message', 'Team name, college, and leader name must be at least 2 characters.');
  end if;

  if length(regexp_replace(v_leader_phone, '\D', '', 'g')) < 10 then
    return jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit leader mobile number.');
  end if;

  update public.teams
  set
    team_name = v_team_name,
    college = v_college,
    college_type = v_college_type,
    participant_category = v_cat,
    leader_name = v_leader_name,
    leader_phone = v_leader_phone,
    leader_designation = v_leader_desig,
    members = case when jsonb_typeof(p_members) = 'array' then p_members else members end,
    member_details = case when jsonb_typeof(p_member_details) = 'array' then p_member_details else member_details end,
    txn_id = coalesce(v_txn, txn_id),
    internal_reg_no = coalesce(v_reg_no, internal_reg_no),
    registration_edit_unlocked = false
  where team_id = p_team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    'team_leader',
    'TEAM_REGISTRATION_EDITED',
    'team',
    p_team_id,
    jsonb_build_object('team_name', v_team_name, 're_locked', true)
  );

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
    'message', 'Team details updated and registration re-locked.'
  );
end;
$$;

revoke execute on function public.update_my_registered_team(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text) from public, anon;
grant execute on function public.update_my_registered_team(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text) to authenticated, service_role;

-- 3. Admin-only toggle to grant or revoke one-time registration edit access
create or replace function public.set_registration_edit_access(
  p_team_id text,
  p_unlocked boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_next boolean := coalesce(p_unlocked, false);
  v_team_name text;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'message', 'Admin permission required to change registration edit access.');
  end if;

  update public.teams
  set registration_edit_unlocked = v_next
  where team_id = p_team_id
  returning team_name into v_team_name;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    coalesce(nullif(v_admin_email, ''), 'admin'),
    'admin',
    case when v_next then 'REGISTRATION_EDIT_UNLOCKED' else 'REGISTRATION_EDIT_LOCKED' end,
    'team',
    p_team_id,
    jsonb_build_object('team_name', v_team_name, 'unlocked', v_next)
  );

  return jsonb_build_object(
    'ok', true,
    'unlocked', v_next,
    'message', case when v_next then 'One-time registration edit access granted to Team Leader.' else 'Registration edit access locked.' end
  );
end;
$$;

revoke execute on function public.set_registration_edit_access(text, boolean) from public, anon;
grant execute on function public.set_registration_edit_access(text, boolean) to authenticated, service_role;
