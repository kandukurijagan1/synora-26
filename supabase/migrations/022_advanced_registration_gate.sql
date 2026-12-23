-- ============================================================================
-- Migration 022: Advanced Multi-Layer Registration Gate (Fail-Closed & Atomic)
-- ============================================================================
-- Additive, idempotent migration (run in Supabase SQL Editor).
-- Closes every Postgres-side bypass that could allow registrations when closed:
--   1. Extends public.event_config with scheduled open/close windows, hard team
--      cap, hard delegate/seat cap, lock mode ('normal' | 'grace' |
--      'emergency_lock'), and optional custom closed message.
--   2. Adds public.get_registration_gate_status() — authoritative, zero-PII,
--      fail-closed status RPC (used by frontend AND Google Apps Script).
--   3. Adds public.is_registration_currently_open() boolean helper.
--   4. Replaces public.enforce_registration_open() BEFORE INSERT trigger:
--        * Removes unsafe `auth.uid() is null` bypass (service_role / DBA only).
--        * Fails CLOSED when event_config 'default' row is missing or NULL.
--        * Locks event_config row (FOR NO KEY UPDATE) to stop TOCTOU race
--          conditions on close-toggle and last-seat concurrent inserts.
--        * Enforces: emergency_lock, registration_open, opens_at, closes_at,
--          max_teams, max_delegates (including NEW row's headcount <= 4),
--          one-team-per-leader-email, persistent per-account rate limit
--          (5 inserts / 5 min via consume_rate_limit), server-side fee floor,
--          and forces payment_status='pending' / addon_fee_amount=0 /
--          registration_edit_unlocked=false for non-staff inserts.
--        * Logs every Admin override when closed to public.audit_logs.
--   5. Tightens INSERT RLS policy on public.teams to reject spoofed
--      payment_status, registration_edit_unlocked, addon_fee_amount, and
--      coordinator bypass when registrations are closed.
-- ============================================================================

-- 1. Extend public.event_config with advanced gate controls
alter table public.event_config
  add column if not exists registration_opens_at timestamptz,
  add column if not exists registration_closes_at timestamptz,
  add column if not exists max_teams integer check (max_teams is null or max_teams > 0),
  add column if not exists max_delegates integer check (max_delegates is null or max_delegates > 0),
  add column if not exists registration_lock_mode text not null default 'normal'
    check (registration_lock_mode in ('normal', 'grace', 'emergency_lock')),
  add column if not exists registration_closed_message text
    check (registration_closed_message is null or pg_catalog.length(registration_closed_message) <= 400);

-- 2. Authoritative zero-PII registration gate status RPC (fail-closed)
create or replace function public.get_registration_gate_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cfg record;
  v_now timestamptz := pg_catalog.now();
  v_current_teams integer := 0;
  v_current_delegates integer := 0;
  v_reason text := 'OPEN';
  v_open boolean := true;
  v_default_msg text := '';
begin
  select
    ec.registration_open,
    ec.registration_opens_at,
    ec.registration_closes_at,
    ec.max_teams,
    ec.max_delegates,
    coalesce(ec.registration_lock_mode, 'normal') as lock_mode,
    nullif(pg_catalog.btrim(coalesce(ec.registration_closed_message, '')), '') as custom_msg
  into v_cfg
  from public.event_config ec
  where ec.id = 'default'
  limit 1;

  -- Fail CLOSED if default config row is missing or registration_open is NULL
  if not found or v_cfg.registration_open is null then
    return pg_catalog.jsonb_build_object(
      'open', false,
      'reason', 'CONFIG_MISSING',
      'lockMode', 'emergency_lock',
      'opensAt', null,
      'closesAt', null,
      'maxTeams', null,
      'currentTeams', 0,
      'teamsRemaining', 0,
      'maxDelegates', null,
      'currentDelegates', 0,
      'seatsRemaining', 0,
      'message', 'Registrations are temporarily unavailable while configuration is verified.',
      'serverTime', v_now
    );
  end if;

  select
    pg_catalog.count(*)::integer,
    coalesce(sum(1 + case
      when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members)
      else 0
    end), 0)::integer
  into v_current_teams, v_current_delegates
  from public.teams t;

  if v_cfg.lock_mode = 'emergency_lock' then
    v_open := false;
    v_reason := 'EMERGENCY_LOCK';
    v_default_msg := 'Registrations are under an immediate organizer lock. No new submissions are accepted.';
  elsif v_cfg.registration_open = false then
    v_open := false;
    v_reason := 'MANUALLY_CLOSED';
    v_default_msg := 'Registrations are officially closed by the organizer. No new submissions are accepted.';
  elsif v_cfg.registration_opens_at is not null and v_now < v_cfg.registration_opens_at then
    v_open := false;
    v_reason := 'NOT_YET_OPEN';
    v_default_msg := 'Registrations have not opened yet. Please check back at the scheduled opening time.';
  elsif v_cfg.registration_closes_at is not null and v_now >= v_cfg.registration_closes_at then
    v_open := false;
    v_reason := 'DEADLINE_PASSED';
    v_default_msg := 'The registration deadline has passed. No new submissions are accepted.';
  elsif v_cfg.max_teams is not null and v_current_teams >= v_cfg.max_teams then
    v_open := false;
    v_reason := 'TEAM_CAP_REACHED';
    v_default_msg := 'Maximum team capacity has been reached and registrations are now closed.';
  elsif v_cfg.max_delegates is not null and v_current_delegates >= v_cfg.max_delegates then
    v_open := false;
    v_reason := 'SEAT_CAP_REACHED';
    v_default_msg := 'Maximum venue delegate capacity has been reached and registrations are now closed.';
  end if;

  return pg_catalog.jsonb_build_object(
    'open', v_open,
    'reason', v_reason,
    'lockMode', v_cfg.lock_mode,
    'opensAt', v_cfg.registration_opens_at,
    'closesAt', v_cfg.registration_closes_at,
    'maxTeams', v_cfg.max_teams,
    'currentTeams', v_current_teams,
    'teamsRemaining', case
      when v_cfg.max_teams is null then null
      else greatest(0, v_cfg.max_teams - v_current_teams)
    end,
    'maxDelegates', v_cfg.max_delegates,
    'currentDelegates', v_current_delegates,
    'seatsRemaining', case
      when v_cfg.max_delegates is null then null
      else greatest(0, v_cfg.max_delegates - v_current_delegates)
    end,
    'message', case
      when v_open then 'Registrations are open.'
      else coalesce(v_cfg.custom_msg, v_default_msg)
    end,
    'serverTime', v_now
  );
end;
$$;

revoke execute on function public.get_registration_gate_status() from public;
grant execute on function public.get_registration_gate_status() to anon, authenticated, service_role;

-- 3. Convenience boolean helper (fail-closed)
create or replace function public.is_registration_currently_open()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce((public.get_registration_gate_status() ->> 'open')::boolean, false);
$$;

revoke execute on function public.is_registration_currently_open() from public;
grant execute on function public.is_registration_currently_open() to anon, authenticated, service_role;

-- 4. Hardened, atomic, fail-closed BEFORE INSERT trigger on public.teams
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
  -- Allow trusted server service_role OR direct DBA/SQL-Editor session only.
  -- NOTE: Bare `auth.uid() is null` is intentionally NOT trusted here.
  if v_role = 'service_role'
     or (v_role = '' and current_user in ('postgres', 'supabase_admin')) then
    return new;
  end if;

  if v_uid is null or v_jwt_email = '' then
    raise exception 'UNAUTHENTICATED: Verified Google sign-in is required to register.'
      using errcode = '42501';
  end if;

  -- Serialize concurrent final-seat / closing-boundary inserts via row lock on
  -- the single default config row (FOR NO KEY UPDATE does not block public SELECTs).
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

  -- Fail CLOSED if default config row is missing or NULL
  if not found or v_cfg.registration_open is null then
    raise exception 'REGISTRATIONS_CLOSED:CONFIG_MISSING: Registrations are temporarily unavailable while configuration is verified.'
      using errcode = '42501';
  end if;

  v_is_admin := public.auth_has_role(array['admin'::text]);
  v_is_coordinator := public.auth_has_role(array['coordinator'::text]);

  -- Evaluate registration gate state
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

  -- Capacity checks (also performed atomically while event_config row is locked)
  v_new_codelegates := case
    when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members)
    when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details)
    else 0
  end;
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

  -- Staff override rules:
  --   * When closed/capped/locked, ONLY 'admin' may manually insert (NEVER coordinators).
  --   * Every override is immutably logged in public.audit_logs.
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

  -- Non-staff participant registration enforcement
  if v_reason <> 'OPEN' then
    raise exception 'REGISTRATIONS_CLOSED:%: %', v_reason, v_msg
      using errcode = '42501';
  end if;

  -- Persistent rate limit (5 registration attempts per 5 minutes per Google account)
  if pg_catalog.to_regprocedure('public.consume_rate_limit(text,integer,integer)') is not null then
    v_rl := public.consume_rate_limit('reg_uid:' || v_uid::text, 5, 300);
    if coalesce((v_rl ->> 'allowed')::boolean, false) is not true then
      raise exception 'RATE_LIMITED: Too many registration attempts from this account. Please wait a few minutes and try again.'
        using errcode = '42501';
    end if;
  end if;

  -- Enforce one active team per verified Google Team Leader email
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

  -- Validate team_id format (no arbitrary garbage keys)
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
  new.problem_statement_locked := false;
  new.certificate_status := 'pending';
  new.certificate_emailed_at := null;
  new.submitted_at := null;
  new.registration_edit_unlocked := false;
  new.addon_fee_amount := 0;
  new.addon_txn_id := null;
  new.addon_payment_screenshot_url := null;

  -- Server-side fee floor & initial payment status integrity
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

revoke execute on function public.enforce_registration_open() from public, anon, authenticated;

drop trigger if exists trg_enforce_registration_open on public.teams;
create trigger trg_enforce_registration_open
  before insert on public.teams
  for each row
  execute function public.enforce_registration_open();

-- 5. Tighten INSERT grants & RLS policy on public.teams
revoke insert on public.teams from anon;

drop policy if exists "Authorized staff or verified leader insert team" on public.teams;
drop policy if exists "Verified leader register pending team" on public.teams;
drop policy if exists "Staff insert teams" on public.teams;
create policy "Authorized staff or verified leader insert team"
  on public.teams
  for insert
  to authenticated
  with check (
    public.auth_has_role(array['admin'::text])
    or (
      public.auth_has_role(array['coordinator'::text])
      and public.is_registration_currently_open() = true
    )
    or (
      coalesce(checked_in, false) = false
      and coalesce(problem_statement_locked, false) = false
      and coalesce(certificate_status, 'pending'::text) = 'pending'::text
      and submitted_at is null
      and coalesce(registration_edit_unlocked, false) = false
      and coalesce(addon_fee_amount, 0) = 0
      and coalesce(payment_status, 'pending'::text) = 'pending'::text
      and (
        pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''::text)))
        = pg_catalog.lower(pg_catalog.btrim(coalesce((select auth.jwt()) ->> 'email', ''::text)))
      )
      and public.is_registration_currently_open() = true
    )
  );

analyze public.event_config;
notify pgrst, 'reload schema';
