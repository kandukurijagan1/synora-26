-- ============================================================================
-- Migration 019: Add-On Member Fee Calculation & Additional Payment Receipt Proof
-- ============================================================================
-- Fixes One-Time Registration Edit Mode so that when a team adds member(s)
-- (e.g., 2 -> 3 delegates), switches External/Internal, or upgrades Student -> Faculty:
--   1. The server authoritatively recomputes total_fee from public.event_config.
--   2. If extra fee > 0, requires a NEW unique UTR (not reusing original/other teams)
--      AND an uploaded private receipt path under addons/<team_id>/...
--   3. Preserves original txn_id & payment_screenshot_url untouched, records
--      addon_fee_amount, addon_txn_id, addon_payment_screenshot_url, and appends
--      to payment_history jsonb so Admins can audit BOTH receipts side by side.
--   4. Resets payment_status = 'pending' when extra fee > 0 so Admin verifies.
--   5. Automatically re-locks registration_edit_unlocked = false after save.
-- ============================================================================

alter table public.teams
  add column if not exists addon_fee_amount integer not null default 0,
  add column if not exists addon_txn_id text,
  add column if not exists addon_payment_screenshot_url text,
  add column if not exists payment_history jsonb not null default '[]'::jsonb;

create index if not exists idx_teams_norm_addon_txn_id
  on public.teams (public.normalize_utr(addon_txn_id))
  where addon_txn_id is not null and pg_catalog.btrim(addon_txn_id) <> '';

-- Drop previous 12-arg signature so PostgREST/RPC resolves unambiguously
drop function if exists public.update_my_registered_team(
  text, text, text, text, text, text, text, text, jsonb, jsonb, text, text
);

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
  p_internal_reg_no text default null,
  p_addon_txn_id text default null,
  p_addon_payment_screenshot_url text default null,
  p_college_id_card_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team public.teams%rowtype;
  v_team_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_team_name, '')), 120);
  v_college text := pg_catalog.left(pg_catalog.btrim(coalesce(p_college, '')), 160);
  v_college_type text := case when pg_catalog.lower(pg_catalog.btrim(coalesce(p_college_type, ''))) = 'internal' then 'internal' else 'external' end;
  v_cat text := case when pg_catalog.lower(pg_catalog.btrim(coalesce(p_participant_category, ''))) = 'faculty' then 'faculty' else 'student' end;
  v_leader_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_leader_name, '')), 120);
  v_leader_phone text := pg_catalog.left(pg_catalog.regexp_replace(coalesce(p_leader_phone, ''), '[^0-9+ ]', '', 'g'), 20);
  v_leader_phone_10 text := pg_catalog.right(pg_catalog.regexp_replace(coalesce(p_leader_phone, ''), '\D', '', 'g'), 10);
  v_leader_desig text := pg_catalog.left(pg_catalog.btrim(coalesce(p_leader_designation, '')), 100);
  v_txn text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_txn_id, '')), 80), '');
  v_reg_no text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_internal_reg_no, '')), 60), '');
  v_addon_txn text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_addon_txn_id, '')), 80), '');
  v_addon_txn_norm text := '';
  v_addon_url text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_addon_payment_screenshot_url, '')), 300), '');
  v_id_card_url text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_college_id_card_url, '')), 300), '');
  v_new_members jsonb;
  v_new_details jsonb;
  v_prev_codelegate_count integer := 0;
  v_new_codelegate_count integer := 0;
  v_prev_delegate_count integer := 1;
  v_new_delegate_count integer := 1;
  v_student_fee integer := 200;
  v_faculty_fee integer := 500;
  v_unit_fee integer := 200;
  v_prev_fee integer := 0;
  v_new_total_fee integer := 0;
  v_extra_fee integer := 0;
  v_next_payment_status text;
  v_next_history jsonb;
  v_next_addon_fee integer := 0;
  v_dup_exists boolean := false;
  v_member_rec jsonb;
  v_m_name text;
  v_m_email text;
  v_m_phone_10 text;
  v_seen_emails text[] := array[]::text[];
  v_seen_phones text[] := array[]::text[];
begin
  if v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where team_id = p_team_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team record not found.');
  end if;

  if pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Forbidden: only the registered Team Leader can modify this team.');
  end if;

  if not coalesce(v_team.registration_edit_unlocked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Registration is locked. Please request Admin permission to edit your details.');
  end if;

  if pg_catalog.length(v_team_name) < 2 or pg_catalog.length(v_college) < 2 or pg_catalog.length(v_leader_name) < 2 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team name, college, and leader name must be at least 2 characters.');
  end if;

  if pg_catalog.length(v_leader_phone_10) < 10 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit leader mobile number.');
  end if;

  -- Validate co-delegate list (max 3 co-delegates = max 4 total members)
  v_new_members := case when pg_catalog.jsonb_typeof(p_members) = 'array' then p_members else coalesce(v_team.members, '[]'::jsonb) end;
  v_new_details := case when pg_catalog.jsonb_typeof(p_member_details) = 'array' then p_member_details else coalesce(v_team.member_details, '[]'::jsonb) end;
  v_new_codelegate_count := pg_catalog.jsonb_array_length(v_new_details);
  if v_new_codelegate_count = 0 and pg_catalog.jsonb_typeof(v_new_members) = 'array' then
    v_new_codelegate_count := pg_catalog.jsonb_array_length(v_new_members);
  end if;

  if v_new_codelegate_count > 3 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'A team can have at most 4 members (1 leader + 3 co-delegates).');
  end if;

  v_seen_emails := array[v_email];
  v_seen_phones := array[v_leader_phone_10];

  if pg_catalog.jsonb_typeof(v_new_details) = 'array' then
    for v_member_rec in select * from pg_catalog.jsonb_array_elements(v_new_details) loop
      v_m_name := pg_catalog.btrim(coalesce(v_member_rec ->> 'name', ''));
      v_m_email := pg_catalog.lower(pg_catalog.btrim(coalesce(v_member_rec ->> 'email', '')));
      v_m_phone_10 := pg_catalog.right(pg_catalog.regexp_replace(coalesce(v_member_rec ->> 'phone', ''), '\D', '', 'g'), 10);

      if pg_catalog.length(v_m_name) < 2 then
        return pg_catalog.jsonb_build_object('ok', false, 'message', 'Every team member must have a valid full name (min 2 characters).');
      end if;
      if v_m_email <> '' then
        if v_m_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'One of the member email addresses is invalid.');
        end if;
        if v_m_email = any(v_seen_emails) then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'Duplicate email detected within the team. Each member must use a unique email.');
        end if;
        v_seen_emails := pg_catalog.array_append(v_seen_emails, v_m_email);
      end if;
      if v_m_phone_10 <> '' then
        if pg_catalog.length(v_m_phone_10) < 10 then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'One of the member mobile numbers is invalid (10 digits required).');
        end if;
        if v_m_phone_10 = any(v_seen_phones) then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'Duplicate phone number detected within the team.');
        end if;
        v_seen_phones := pg_catalog.array_append(v_seen_phones, v_m_phone_10);
      end if;
    end loop;
  end if;

  -- Authoritative server-side fee calculation from public.event_config
  select
    greatest(0, coalesce(ec.student_fee, 200)),
    greatest(0, coalesce(ec.faculty_fee, 500))
  into v_student_fee, v_faculty_fee
  from public.event_config ec
  where ec.id = 'default'
  limit 1;

  v_prev_codelegate_count := case
    when pg_catalog.jsonb_typeof(v_team.member_details) = 'array' and pg_catalog.jsonb_array_length(v_team.member_details) > 0
      then pg_catalog.jsonb_array_length(v_team.member_details)
    when pg_catalog.jsonb_typeof(v_team.members) = 'array'
      then pg_catalog.jsonb_array_length(v_team.members)
    else 0
  end;
  v_prev_delegate_count := 1 + v_prev_codelegate_count;
  v_new_delegate_count := 1 + v_new_codelegate_count;
  v_unit_fee := case when v_cat = 'faculty' then v_faculty_fee else v_student_fee end;

  v_prev_fee := case
    when pg_catalog.lower(coalesce(v_team.college_type, 'external')) = 'internal' then 0
    when coalesce(v_team.total_fee, 0) > 0 then v_team.total_fee
    else v_prev_delegate_count * (
      case when pg_catalog.lower(coalesce(v_team.participant_category, 'student')) = 'faculty' then v_faculty_fee else v_student_fee end
    )
  end;
  v_new_total_fee := case
    when v_college_type = 'internal' then 0
    else v_new_delegate_count * v_unit_fee
  end;
  v_extra_fee := greatest(0, v_new_total_fee - v_prev_fee);

  -- Validate optional updated College ID Card path (private receipts bucket only)
  if v_id_card_url is not null then
    if v_id_card_url like '%..%' or v_id_card_url !~ ('^id-cards/' || p_team_id || '/[A-Za-z0-9._-]+$') then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'Invalid College ID card storage path.');
    end if;
  end if;

  v_next_payment_status := coalesce(v_team.payment_status, case when v_college_type = 'internal' then 'verified' else 'pending' end);
  v_next_addon_fee := greatest(0, coalesce(v_team.addon_fee_amount, 0));
  v_next_history := case when pg_catalog.jsonb_typeof(v_team.payment_history) = 'array' then v_team.payment_history else '[]'::jsonb end;

  -- Enforce NEW unique UTR + NEW receipt screenshot whenever additional fee is owed
  if v_extra_fee > 0 then
    if v_addon_txn is null or pg_catalog.length(v_addon_txn) < 6 then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Additional fee of Rs ' || v_extra_fee::text || ' requires a valid new UPI Ref / UTR ID (min 6 characters).'
      );
    end if;

    v_addon_txn_norm := public.normalize_utr(v_addon_txn);
    if pg_catalog.length(v_addon_txn_norm) < 6 then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'Invalid add-on UTR format.');
    end if;

    if v_addon_txn_norm = public.normalize_utr(coalesce(v_team.txn_id, ''))
       or v_addon_txn_norm = public.normalize_utr(coalesce(v_team.addon_txn_id, '')) then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Add-on payment must use a NEW transaction / UTR ID (cannot reuse your previous payment reference).'
      );
    end if;

    select exists (
      select 1
      from public.teams t
      where t.team_id <> p_team_id
        and (
          public.normalize_utr(coalesce(t.txn_id, '')) = v_addon_txn_norm
          or public.normalize_utr(coalesce(t.addon_txn_id, '')) = v_addon_txn_norm
        )
    ) into v_dup_exists;

    if v_dup_exists then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'DUPLICATE_UTR: This add-on UTR / transaction ID is already registered by another team.'
      );
    end if;

    if v_addon_url is null or v_addon_url like '%..%' or v_addon_url !~ ('^addons/' || p_team_id || '/[A-Za-z0-9._-]+$') then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Please upload the payment screenshot / PDF for the additional Rs ' || v_extra_fee::text || ' payment.'
      );
    end if;

    v_next_addon_fee := v_next_addon_fee + v_extra_fee;
    v_next_payment_status := 'pending';
    v_next_history := v_next_history || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'recordedAt', pg_catalog.now(),
        'kind', 'addon',
        'prevMembers', v_prev_delegate_count,
        'newMembers', v_new_delegate_count,
        'prevFee', v_prev_fee,
        'newFee', v_new_total_fee,
        'extraFee', v_extra_fee,
        'txnId', v_addon_txn,
        'receiptUrl', v_addon_url
      )
    );
  end if;

  -- If no extra fee owed and user explicitly updated original txn_id (e.g. typo fix while rejected)
  if v_extra_fee = 0 and v_college_type = 'external' and v_txn is not null
     and public.normalize_utr(v_txn) <> public.normalize_utr(coalesce(v_team.txn_id, '')) then
    select exists (
      select 1
      from public.teams t
      where t.team_id <> p_team_id
        and (
          public.normalize_utr(coalesce(t.txn_id, '')) = public.normalize_utr(v_txn)
          or public.normalize_utr(coalesce(t.addon_txn_id, '')) = public.normalize_utr(v_txn)
        )
    ) into v_dup_exists;
    if v_dup_exists then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'DUPLICATE_UTR: This UTR / transaction ID is already registered by another team.');
    end if;
    if coalesce(v_team.payment_status, 'pending') = 'rejected' then
      v_next_payment_status := 'pending';
    end if;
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
    members = v_new_members,
    member_details = v_new_details,
    txn_id = case when v_extra_fee = 0 then coalesce(v_txn, txn_id) else txn_id end,
    internal_reg_no = case when v_college_type = 'internal' then coalesce(v_reg_no, internal_reg_no) else internal_reg_no end,
    total_fee = case when v_college_type = 'internal' then 0 else v_new_total_fee end,
    addon_fee_amount = v_next_addon_fee,
    addon_txn_id = case when v_extra_fee > 0 then v_addon_txn else addon_txn_id end,
    addon_payment_screenshot_url = case when v_extra_fee > 0 then v_addon_url else addon_payment_screenshot_url end,
    payment_history = v_next_history,
    payment_status = case when v_college_type = 'internal' then 'verified' else v_next_payment_status end,
    college_id_card_url = coalesce(v_id_card_url, college_id_card_url),
    registration_edit_unlocked = false
  where team_id = p_team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    'team_leader',
    case when v_extra_fee > 0 then 'TEAM_REGISTRATION_ADDON_PAYMENT' else 'TEAM_REGISTRATION_EDITED' end,
    'team',
    p_team_id,
    pg_catalog.jsonb_build_object(
      'team_name', v_team_name,
      'prev_members', v_prev_delegate_count,
      'new_members', v_new_delegate_count,
      'prev_fee', v_prev_fee,
      'new_fee', v_new_total_fee,
      'extra_fee', v_extra_fee,
      'addon_txn_id', case when v_extra_fee > 0 then v_addon_txn else null end,
      're_locked', true
    )
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'extraFee', v_extra_fee,
    'prevFee', v_prev_fee,
    'newTotalFee', case when v_college_type = 'internal' then 0 else v_new_total_fee end,
    'paymentVerificationRequired', (v_extra_fee > 0),
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
    'message', case
      when v_extra_fee > 0 then
        'Updated team (' || v_new_delegate_count::text || ' delegates), saved your additional Rs ' || v_extra_fee::text || ' payment proof for Admin verification, and re-locked registration.'
      else
        'Team details updated and registration re-locked.'
    end
  );
end;
$$;

revoke execute on function public.update_my_registered_team(
  text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, text, text, text
) from public, anon;

grant execute on function public.update_my_registered_team(
  text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, text, text, text
) to authenticated, service_role;

notify pgrst, 'reload schema';
