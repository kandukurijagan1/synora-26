-- ============================================================================
-- Migration 029: Comprehensive Security, RLS, Multi-Round Math & Data Fixes
-- ============================================================================
-- Fixes:
--   C1: multi_judge_scores UPDATE WITH CHECK blocked non-admin judges from
--       locking their own unlocked score (42501 on locked: false -> true).
--   C2: update_my_registered_team allowed external -> internal fee wipe +
--       auto-verification without proof, and counted only member_details length
--       instead of greatest(member_details, members).
--   H4: get_public_leaderboard divided by each team's own scored weights so
--       eliminated R1-only teams could beat finalists. Now divides by total
--       weight of rounds that have been scored globally.
--   H22: enforce_registration_open clears forged PS/submission/storage columns
--       on non-staff INSERT; prevent_duplicate_utr & check_utr_available check
--       both txn_id and addon_txn_id; submissions INSERT storage policy honors
--       project_submission_enabled; lock_team_problem_statement_google &
--       submit_team_project_google normalize team_id/ps_code and pin search_path.
--   Data backfill: populate missing problem_statement_code on locked rows whose
--       problem_statement already starts with a valid PS-XX: label.
-- ============================================================================

-- 1. C1: Allow unlocked owning judge to save & LOCK their own score (42501 fix)
drop policy if exists "Admin or unlocked owner updates score" on public.multi_judge_scores;
create policy "Admin or unlocked owner updates score"
  on public.multi_judge_scores
  for update
  to authenticated
  using (
    public.auth_has_role(array['admin'::text])
    or (
      lower(btrim(judge_email)) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
      and locked = false
    )
  )
  with check (
    public.auth_has_role(array['admin'::text])
    or (
      public.auth_has_role(array['judge'::text])
      and lower(btrim(judge_email)) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
    )
  );

-- 2. C2: Harden update_my_registered_team (block external->internal bypass, headcount greatest())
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
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
  v_team_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_team_name, '')), 120);
  v_college text := pg_catalog.left(pg_catalog.btrim(coalesce(p_college, '')), 160);
  v_college_type text := case when pg_catalog.lower(pg_catalog.btrim(coalesce(p_college_type, ''))) = 'internal' then 'internal' else 'external' end;
  v_prev_college_type text;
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
  v_details_len integer := 0;
  v_members_len integer := 0;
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
  where pg_catalog.upper(team_id) = v_team_id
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

  v_prev_college_type := pg_catalog.lower(coalesce(v_team.college_type, 'external'));
  if v_prev_college_type = 'external' and v_college_type = 'internal' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'message', 'Changing from External to SIMATS Internal requires Admin verification. Please contact the Organizer Desk with your SIMATS ID card.'
    );
  end if;

  if pg_catalog.length(v_team_name) < 2 or pg_catalog.length(v_college) < 2 or pg_catalog.length(v_leader_name) < 2 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team name, college, and leader name must be at least 2 characters.');
  end if;

  if pg_catalog.length(v_leader_phone_10) < 10 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit leader mobile number.');
  end if;

  v_new_members := case when pg_catalog.jsonb_typeof(p_members) = 'array' then p_members else coalesce(v_team.members, '[]'::jsonb) end;
  v_new_details := case when pg_catalog.jsonb_typeof(p_member_details) = 'array' then p_member_details else coalesce(v_team.member_details, '[]'::jsonb) end;
  v_details_len := case when pg_catalog.jsonb_typeof(v_new_details) = 'array' then pg_catalog.jsonb_array_length(v_new_details) else 0 end;
  v_members_len := case when pg_catalog.jsonb_typeof(v_new_members) = 'array' then pg_catalog.jsonb_array_length(v_new_members) else 0 end;
  v_new_codelegate_count := greatest(v_details_len, v_members_len);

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

  select
    greatest(0, coalesce(ec.student_fee, 200)),
    greatest(0, coalesce(ec.faculty_fee, 500))
  into v_student_fee, v_faculty_fee
  from public.event_config ec
  where ec.id = 'default'
  limit 1;

  v_prev_codelegate_count := greatest(
    case when pg_catalog.jsonb_typeof(v_team.member_details) = 'array' then pg_catalog.jsonb_array_length(v_team.member_details) else 0 end,
    case when pg_catalog.jsonb_typeof(v_team.members) = 'array' then pg_catalog.jsonb_array_length(v_team.members) else 0 end
  );
  v_prev_delegate_count := 1 + v_prev_codelegate_count;
  v_new_delegate_count := 1 + v_new_codelegate_count;
  v_unit_fee := case when v_cat = 'faculty' then v_faculty_fee else v_student_fee end;

  v_prev_fee := case
    when v_prev_college_type = 'internal' then 0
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

  if v_id_card_url is not null then
    if v_id_card_url like '%..%' or v_id_card_url !~ ('^id-cards/' || v_team.team_id || '/[A-Za-z0-9._-]+$') then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'Invalid College ID card storage path.');
    end if;
  end if;

  v_next_payment_status := coalesce(v_team.payment_status, 'pending');
  v_next_addon_fee := greatest(0, coalesce(v_team.addon_fee_amount, 0));
  v_next_history := case when pg_catalog.jsonb_typeof(v_team.payment_history) = 'array' then v_team.payment_history else '[]'::jsonb end;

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
      where t.team_id <> v_team.team_id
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

    if v_addon_url is null or v_addon_url like '%..%' or v_addon_url !~ ('^addons/' || v_team.team_id || '/[A-Za-z0-9._-]+$') then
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

  if v_extra_fee = 0 and v_college_type = 'external' and v_txn is not null
     and public.normalize_utr(v_txn) <> public.normalize_utr(coalesce(v_team.txn_id, '')) then
    select exists (
      select 1
      from public.teams t
      where t.team_id <> v_team.team_id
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
    payment_status = v_next_payment_status,
    college_id_card_url = coalesce(v_id_card_url, college_id_card_url),
    registration_edit_unlocked = false
  where team_id = v_team.team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    'team_leader',
    case when v_extra_fee > 0 then 'TEAM_REGISTRATION_ADDON_PAYMENT' else 'TEAM_REGISTRATION_EDITED' end,
    'team',
    v_team.team_id,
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

-- 3. H22a: Clear forged PS/submission/foreign storage paths on non-staff initial INSERT
create or replace function public.enforce_registration_open()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_role text := coalesce(auth.role(), '');
  v_uid uuid := auth.uid();
  v_jwt_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_admin boolean := false;
  v_is_coordinator boolean := false;
  v_cfg record;
  v_now timestamptz := pg_catalog.now();
  v_current_teams integer := 0;
  v_current_delegates integer := 0;
  v_new_codelegates integer := 0;
  v_new_headcount integer := 1;
  v_reason text := 'OPEN';
  v_msg text := '';
  v_rl jsonb;
  v_unit_fee numeric := 0;
  v_min_fee numeric := 0;
  v_leader_email_norm text := pg_catalog.lower(pg_catalog.btrim(coalesce(new.leader_email, '')));
  v_dup_leader boolean := false;
begin
  if v_role = 'service_role'
     or (v_role = '' and current_user in ('postgres', 'supabase_admin')) then
    return new;
  end if;

  if v_uid is null or v_jwt_email = '' then
    raise exception 'UNAUTHENTICATED: Verified Google sign-in is required to register.'
      using errcode = '42501';
  end if;

  select
    ec.registration_open,
    ec.registration_opens_at,
    ec.registration_closes_at,
    ec.max_teams,
    ec.max_delegates,
    coalesce(ec.registration_lock_mode, 'normal') as lock_mode,
    coalesce(ec.student_fee, 200) as student_fee,
    coalesce(ec.faculty_fee, 500) as faculty_fee,
    nullif(pg_catalog.btrim(coalesce(ec.registration_closed_message, '')), '') as custom_msg
  into v_cfg
  from public.event_config ec
  where ec.id = 'default'
  for no key update;

  if not found or v_cfg.registration_open is null then
    raise exception 'REGISTRATIONS_CLOSED:CONFIG_MISSING: Registrations are temporarily unavailable while configuration is verified.'
      using errcode = '42501';
  end if;

  v_is_admin := public.auth_has_role(array['admin'::text]);
  v_is_coordinator := public.auth_has_role(array['coordinator'::text]);

  if v_cfg.lock_mode = 'emergency_lock' then
    v_reason := 'EMERGENCY_LOCK';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations are under an immediate organizer lock. No new submissions are accepted.');
  elsif v_cfg.registration_open = false then
    v_reason := 'MANUALLY_CLOSED';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations are officially closed by the organizer. No new submissions are accepted.');
  elsif v_cfg.registration_opens_at is not null and v_now < v_cfg.registration_opens_at then
    v_reason := 'NOT_YET_OPEN';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations have not opened yet.');
  elsif v_cfg.registration_closes_at is not null and v_now >= v_cfg.registration_closes_at then
    v_reason := 'DEADLINE_PASSED';
    v_msg := coalesce(v_cfg.custom_msg, 'The registration deadline has passed. No new submissions are accepted.');
  end if;

  v_new_codelegates := greatest(
    case when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members) else 0 end,
    case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details) else 0 end
  );
  if v_new_codelegates > 3 then
    raise exception 'INVALID_TEAM_SIZE: A team may have at most 4 delegates (1 leader + 3 co-delegates).'
      using errcode = '22023';
  end if;
  v_new_headcount := 1 + v_new_codelegates;

  if v_reason = 'OPEN' and (v_cfg.max_teams is not null or v_cfg.max_delegates is not null) then
    select
      pg_catalog.count(*)::integer,
      coalesce(sum(1 + case
        when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members)
        else 0
      end), 0)::integer
    into v_current_teams, v_current_delegates
    from public.teams t;

    if v_cfg.max_teams is not null and v_current_teams >= v_cfg.max_teams then
      v_reason := 'TEAM_CAP_REACHED';
      v_msg := coalesce(v_cfg.custom_msg, 'Maximum team capacity has been reached and registrations are now closed.');
    elsif v_cfg.max_delegates is not null and (v_current_delegates + v_new_headcount) > v_cfg.max_delegates then
      v_reason := 'SEAT_CAP_REACHED';
      v_msg := coalesce(
        v_cfg.custom_msg,
        'Not enough venue seats remain for a team of ' || v_new_headcount::text || ' delegate(s).'
      );
    end if;
  end if;

  if v_is_admin then
    if v_reason <> 'OPEN' and pg_catalog.to_regclass('public.audit_logs') is not null then
      insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
      values (
        v_jwt_email,
        'admin',
        case when v_reason = 'EMERGENCY_LOCK' then 'REGISTRATION_EMERGENCY_OVERRIDE' else 'REGISTRATION_STAFF_OVERRIDE' end,
        'team',
        coalesce(new.team_id, 'UNKNOWN'),
        pg_catalog.jsonb_build_object(
          'reason', v_reason,
          'leader_email', v_leader_email_norm,
          'headcount', v_new_headcount
        )
      );
    end if;
    return new;
  end if;

  if v_is_coordinator then
    if v_reason <> 'OPEN' then
      raise exception 'REGISTRATIONS_CLOSED:%: %', v_reason, v_msg
        using errcode = '42501';
    end if;
    return new;
  end if;

  if v_reason <> 'OPEN' then
    raise exception 'REGISTRATIONS_CLOSED:%: %', v_reason, v_msg
      using errcode = '42501';
  end if;

  if pg_catalog.to_regprocedure('public.consume_rate_limit(text,integer,integer)') is not null then
    v_rl := public.consume_rate_limit('reg_uid:' || v_uid::text, 5, 300);
    if coalesce((v_rl ->> 'allowed')::boolean, false) is not true then
      raise exception 'RATE_LIMITED: Too many registration attempts from this account. Please wait a few minutes and try again.'
        using errcode = '42501';
    end if;
  end if;

  if v_leader_email_norm = '' or v_leader_email_norm <> v_jwt_email then
    raise exception 'LEADER_EMAIL_MISMATCH: Team Leader email must match your verified Google account.'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.teams t
    where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_leader_email_norm
  ) into v_dup_leader;

  if v_dup_leader then
    raise exception 'DUPLICATE_LEADER: A team is already registered with this Google account.'
      using errcode = '23505';
  end if;

  if coalesce(pg_catalog.upper(pg_catalog.btrim(new.team_id)), '') !~ '^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$' then
    raise exception 'INVALID_TEAM_ID: Invalid registration Pass ID format.'
      using errcode = '22023';
  end if;
  new.team_id := pg_catalog.upper(pg_catalog.btrim(new.team_id));

  -- Force safe initial workflow columns regardless of browser payload
  new.leader_email := v_jwt_email;
  new.checked_in := false;
  new.checkin_time := null;
  new.verified_by := null;
  new.problem_statement := null;
  new.problem_statement_code := null;
  new.problem_statement_locked := false;
  new.problem_statement_locked_at := null;
  new.certificate_status := 'pending';
  new.certificate_emailed_at := null;
  new.submitted_at := null;
  new.submission_repo_url := null;
  new.submission_demo_url := null;
  new.submission_deck_url := null;
  new.submission_summary := null;
  new.submission_tech_stack := null;
  new.submission_edit_unlocked := false;
  new.registration_edit_unlocked := false;
  new.addon_fee_amount := 0;
  new.addon_txn_id := null;
  new.addon_payment_screenshot_url := null;
  if new.payment_screenshot_url is not null
     and (new.payment_screenshot_url like '%..%' or new.payment_screenshot_url !~ ('^receipts/' || new.team_id || '/[A-Za-z0-9._-]+$')) then
    new.payment_screenshot_url := null;
  end if;
  if new.college_id_card_url is not null
     and (new.college_id_card_url like '%..%' or new.college_id_card_url !~ ('^id-cards/' || new.team_id || '/[A-Za-z0-9._-]+$')) then
    new.college_id_card_url := null;
  end if;

  if pg_catalog.lower(coalesce(new.college_type, 'external')) = 'internal' then
    new.college_type := 'internal';
    new.total_fee := 0;
    new.payment_status := 'pending';
  else
    new.college_type := 'external';
    v_unit_fee := case
      when pg_catalog.lower(coalesce(new.participant_category, 'student')) = 'faculty'
        then greatest(0, v_cfg.faculty_fee)
      else greatest(0, v_cfg.student_fee)
    end;
    v_min_fee := v_unit_fee * v_new_headcount;
    if coalesce(new.total_fee, 0) < v_min_fee then
      raise exception 'INVALID_FEE: Expected registration fee of at least Rs % for % delegate(s).', v_min_fee, v_new_headcount
        using errcode = '22023';
    end if;
    if pg_catalog.length(public.normalize_utr(coalesce(new.txn_id, ''))) < 6 then
      raise exception 'INVALID_UTR: Valid UPI Transaction / UTR ID (min 6 characters) is required for external registrations.'
        using errcode = '22023';
    end if;
    new.payment_status := 'pending';
  end if;

  return new;
end;
$$;

-- 4. H22b: Cross-check both txn_id and addon_txn_id in duplicate UTR guards
create or replace function public.prevent_duplicate_utr()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_norm text;
  v_conflict boolean := false;
begin
  if coalesce(new.college_type, 'external') = 'internal'
     or coalesce(new.payment_status, 'pending') = 'rejected' then
    return new;
  end if;

  v_norm := public.normalize_utr(new.txn_id);
  if pg_catalog.length(v_norm) < 6 then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if public.normalize_utr(old.txn_id) = v_norm
       and coalesce(old.payment_status, 'pending') <> 'rejected'
       and coalesce(old.college_type, 'external') <> 'internal' then
      return new;
    end if;
  end if;

  select exists (
    select 1
    from public.teams t
    where t.team_id <> new.team_id
      and coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and (
        public.normalize_utr(t.txn_id) = v_norm
        or public.normalize_utr(coalesce(t.addon_txn_id, '')) = v_norm
      )
  ) into v_conflict;

  if v_conflict then
    raise exception 'DUPLICATE_UTR: This UPI Transaction / UTR ID has already been submitted by another team. Please enter your own unique transaction ID.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

create or replace function public.check_utr_available(p_txn_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_norm text := public.normalize_utr(p_txn_id);
  v_exists boolean := false;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED: Please sign in with Google before verifying a UTR.'
      using errcode = '42501';
  end if;

  if pg_catalog.length(v_norm) < 6 then
    return pg_catalog.jsonb_build_object('available', false, 'reason', 'Enter a valid UTR / Transaction ID (at least 6 characters).');
  end if;

  select exists (
    select 1
    from public.teams t
    where coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and (
        public.normalize_utr(t.txn_id) = v_norm
        or public.normalize_utr(coalesce(t.addon_txn_id, '')) = v_norm
      )
  ) into v_exists;

  if v_exists then
    return pg_catalog.jsonb_build_object(
      'available', false,
      'reason', 'This UPI Transaction / UTR ID is already used by another team. Please double-check your payment receipt.'
    );
  end if;

  return pg_catalog.jsonb_build_object('available', true);
end;
$$;

-- 5. H22c: Enforce project_submission_enabled on direct Storage uploads
drop policy if exists "Authenticated upload submissions" on storage.objects;
create policy "Authenticated upload submissions"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'submissions'::text
    and (
      public.auth_has_role(array['admin'::text, 'coordinator'::text])
      or (
        exists (
          select 1
          from public.event_config ec
          where ec.id = 'default'
            and coalesce(ec.project_submission_enabled, false) = true
        )
        and exists (
          select 1
          from public.teams t
          where lower(btrim(t.leader_email)) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
            and coalesce(t.checked_in, false) = true
            and objects.name like (t.team_id || '/%')
        )
      )
    )
  );

-- 6. H4: Public leaderboard divides by global scored round weights so eliminated R1-only teams cannot beat finalists
create or replace function public.get_public_leaderboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_frozen boolean := false;
  v_active_round text := 'round1';
  v_rounds jsonb := '[]'::jsonb;
  v_rows jsonb;
begin
  select
    coalesce(leaderboard_frozen, false),
    coalesce(nullif(lower(btrim(active_round)), ''), 'round1'),
    coalesce(evaluation_rounds_json, '[]'::jsonb)
  into v_frozen, v_active_round, v_rounds
  from public.event_config
  where id = 'default'
  limit 1;

  if v_active_round !~ '^round[1-9][0-9]*$' then
    v_active_round := 'round1';
  end if;

  if v_frozen then
    return '[]'::jsonb;
  end if;

  with cfg_rounds as (
    select
      lower(btrim(elem ->> 'id')) as round_id,
      greatest(0, coalesce(nullif(elem ->> 'weight', '')::numeric, 0)) as weight
    from jsonb_array_elements(
      case when jsonb_typeof(v_rounds) = 'array' then v_rounds else '[]'::jsonb end
    ) as elem
    where lower(btrim(coalesce(elem ->> 'id', ''))) ~ '^round[1-9][0-9]*$'
  ),
  per_team_round as (
    select
      t.team_id,
      t.team_name,
      t.college,
      coalesce(t.problem_statement, '') as problem_statement,
      s.round as round_id,
      count(s.id)::int as judge_cnt,
      avg(s.total_score)::numeric as round_avg,
      coalesce(cr.weight, 0) as round_weight
    from public.multi_judge_scores s
    join public.teams t on t.team_id = s.team_id
    left join cfg_rounds cr on cr.round_id = s.round
    where (not exists (select 1 from cfg_rounds)) or cr.round_id is not null
    group by t.team_id, t.team_name, t.college, t.problem_statement, s.round, cr.weight
  ),
  global_denom as (
    select
      coalesce(sum(weight), 0)::numeric as total_scored_weight,
      count(*)::int as scored_rounds_count
    from (
      select distinct ptr.round_id, ptr.round_weight as weight
      from per_team_round ptr
    ) active_rounds
  ),
  team_agg as (
    select
      ptr.team_id,
      ptr.team_name,
      ptr.college,
      ptr.problem_statement,
      sum(ptr.judge_cnt)::int as total_evals,
      coalesce(sum(ptr.judge_cnt) filter (where ptr.round_id = v_active_round), 0)::int as active_cnt,
      jsonb_object_agg(ptr.round_id, round(ptr.round_avg, 1)) as round_averages,
      max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round1') as round1_avg,
      max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round2') as round2_avg,
      max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round3') as round3_avg,
      case
        when gd.total_scored_weight > 0 then
          round(sum(ptr.round_avg * ptr.round_weight) / gd.total_scored_weight, 1)
        when exists (select 1 from cfg_rounds cr where cr.weight > 0) then
          0
        else
          round(sum(ptr.round_avg) / greatest(1, gd.scored_rounds_count), 1)
      end as overall_score
    from per_team_round ptr
    cross join global_denom gd
    group by ptr.team_id, ptr.team_name, ptr.college, ptr.problem_statement, gd.total_scored_weight, gd.scored_rounds_count
  )
  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'teamId', team_id,
      'teamName', team_name,
      'college', college,
      'problemStatement', problem_statement,
      'judgeCount', case when active_cnt > 0 then active_cnt else total_evals end,
      'avgScore', coalesce(overall_score, 0),
      'overallScore', coalesce(overall_score, 0),
      'roundAverages', round_averages,
      'round1Avg', round1_avg,
      'round2Avg', round2_avg,
      'round3Avg', round3_avg,
      'activeRound', v_active_round
    ) as row_obj
    from team_agg
    order by coalesce(overall_score, 0) desc, team_name asc
  ) ranked;

  return v_rows;
end;
$$;

-- 7. Normalize p_team_id / p_ps_code & pin search_path on PS lock and project submission RPCs
create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_ps record;
  v_used integer;
begin
  if v_email = '' and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));

  select * into v_ps
  from public.problem_statements
  where pg_catalog.upper(code) = v_ps_code and active = true
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select count(*)::int into v_used
  from public.teams
  where problem_statement_locked = true
    and pg_catalog.upper(coalesce(problem_statement_code, '')) = pg_catalog.upper(v_ps.code);

  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = pg_catalog.now()
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'google_oauth')
  );

  return pg_catalog.jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$$;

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
as $$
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
$$;

-- 8. Backfill missing problem_statement_code on existing locked rows
update public.teams t
set problem_statement_code = upper(split_part(t.problem_statement, ':', 1))
where t.problem_statement_locked = true
  and (t.problem_statement_code is null or btrim(t.problem_statement_code) = '')
  and t.problem_statement ~ '^PS-[0-9]+:'
  and exists (
    select 1 from public.problem_statements p
    where upper(p.code) = upper(split_part(t.problem_statement, ':', 1))
  );

notify pgrst, 'reload schema';
