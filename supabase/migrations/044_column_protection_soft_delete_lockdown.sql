-- ============================================================================
-- Migration 044: Strict Role-Based Column Protection, Soft Delete,
--                Emergency Security Lockdown & Security Alerts Monitoring
-- ============================================================================
-- Addresses SEC-F4 (unrestricted "Staff update teams" column scope) plus
-- destruction protection, immutable privilege-change auditing, and emergency
-- freeze controls — with ZERO overhead on 500-team read/bootstrap/login bursts.
--
-- Rollback: `supabase/rollbacks/044_rollback.sql`
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Recoverable Soft Delete Columns on public.teams
-- ----------------------------------------------------------------------------
alter table public.teams
  add column if not exists deleted_at timestamptz null,
  add column if not exists deleted_by text null,
  add column if not exists deletion_reason text null;

create index if not exists idx_teams_active_not_deleted
  on public.teams (team_id)
  where deleted_at is null;

-- ----------------------------------------------------------------------------
-- 2. Emergency Security Lockdown Columns on public.event_config
-- ----------------------------------------------------------------------------
alter table public.event_config
  add column if not exists security_lockdown boolean not null default false,
  add column if not exists security_lockdown_reason text null,
  add column if not exists security_lockdown_at timestamptz null,
  add column if not exists security_lockdown_by text null;

create or replace function public.is_security_lockdown_active()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(
    (select ec.security_lockdown from public.event_config ec where ec.id = 'default'::text),
    false
  );
$$;

revoke all on function public.is_security_lockdown_active() from public, anon;
grant execute on function public.is_security_lockdown_active() to authenticated, service_role;

-- Returns caller's single verified staff role from live public.organizer_access
create or replace function public.auth_current_staff_role()
returns text
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select case
    when not public.auth_email_is_verified() then null
    else (
      select oa.role
      from public.organizer_access oa
      where oa.email = pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')))
      limit 1
    )
  end;
$$;

revoke all on function public.auth_current_staff_role() from public, anon;
grant execute on function public.auth_current_staff_role() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Immutable Security Alerts Table (service_role + SECURITY DEFINER RPC only)
-- ----------------------------------------------------------------------------
create table if not exists public.security_alerts (
  id uuid primary key default gen_random_uuid(),
  severity text not null check (severity in ('info', 'warning', 'high', 'critical')),
  category text not null,
  actor_email text null,
  actor_role text null,
  target_type text null,
  target_id text null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  acknowledged boolean not null default false,
  acknowledged_by text null,
  acknowledged_at timestamptz null,
  created_at timestamptz not null default now()
);

create index if not exists idx_security_alerts_unacked_created
  on public.security_alerts (acknowledged, created_at desc);

alter table public.security_alerts enable row level security;
revoke all on table public.security_alerts from public, anon, authenticated;
grant select, insert, update on table public.security_alerts to service_role;

-- Prevent deletion, truncation, or tampering with alert payload fields
create or replace function public.prevent_security_alert_tampering()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'SECURITY_ALERTS_IMMUTABLE: Security alerts cannot be deleted or truncated.'
      using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
      or new.severity is distinct from old.severity
      or new.category is distinct from old.category
      or new.actor_email is distinct from old.actor_email
      or new.actor_role is distinct from old.actor_role
      or new.target_type is distinct from old.target_type
      or new.target_id is distinct from old.target_id
      or new.summary is distinct from old.summary
      or new.metadata is distinct from old.metadata
      or new.created_at is distinct from old.created_at then
      raise exception 'SECURITY_ALERTS_IMMUTABLE: Only acknowledgment status may be updated.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_security_alert_tampering() from public, anon, authenticated;

drop trigger if exists trg_security_alerts_no_tamper on public.security_alerts;
create trigger trg_security_alerts_no_tamper
  before update or delete on public.security_alerts
  for each row execute function public.prevent_security_alert_tampering();

drop trigger if exists trg_security_alerts_no_truncate on public.security_alerts;
create trigger trg_security_alerts_no_truncate
  before truncate on public.security_alerts
  for each statement execute function public.prevent_security_alert_tampering();

-- ----------------------------------------------------------------------------
-- 4. Strict Column-Level RBAC Trigger on public.teams (SECURITY INVOKER!)
-- ----------------------------------------------------------------------------
-- SECURITY INVOKER is CRITICAL:
--   - Direct PostgREST UPDATE runs as `current_user = 'authenticated'` (checked strictly!)
--   - Trusted SECURITY DEFINER RPCs (set_team_payment_status, lock_team_problem_statement_google,
--     submit_team_project_google, set_registration_edit_access, soft_delete_team_registration)
--     run as `current_user = 'postgres'` (or `service_role`), bypassing direct-REST restrictions.
--   - A client CANNOT forge `current_user` through PostgREST headers, body, or localStorage.
create or replace function public.enforce_teams_update_columns()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_role text;
  v_actor text;
begin
  -- Trusted backend / service_role / SECURITY DEFINER RPC context
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;

  v_role := public.auth_current_staff_role();
  v_actor := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));

  if v_role is null then
    raise exception 'UNAUTHORIZED: Verified staff membership required to update teams.'
      using errcode = '42501';
  end if;

  -- Team primary identity is strictly immutable for everyone via direct REST
  if new.team_id is distinct from old.team_id then
    raise exception 'IMMUTABLE_FIELD: team_id cannot be modified.'
      using errcode = '42501';
  end if;

  -- Emergency lockdown freezes ALL non-admin team mutations while preserving data
  if public.is_security_lockdown_active() and v_role <> 'admin' then
    raise exception 'SECURITY_LOCKDOWN: Non-admin modifications are temporarily frozen.'
      using errcode = '42501';
  end if;

  -- Soft-deleted rows cannot be mutated directly by non-admins
  if old.deleted_at is not null and v_role <> 'admin' then
    raise exception 'SOFT_DELETED: Cannot modify a deleted team registration.'
      using errcode = '42501';
  end if;

  -- Admin has full column control except direct password-hash / soft-delete bypass
  if v_role = 'admin' then
    return new;
  end if;

  -- Common non-admin invariant: NEVER modify ownership, identity, fees, PS,
  -- submissions, edit-lock overrides, passwords, or soft-delete flags directly.
  if new.team_name is distinct from old.team_name
    or new.track is distinct from old.track
    or new.college is distinct from old.college
    or new.college_type is distinct from old.college_type
    or new.participant_category is distinct from old.participant_category
    or new.leader_name is distinct from old.leader_name
    or new.leader_email is distinct from old.leader_email
    or new.leader_phone is distinct from old.leader_phone
    or new.leader_designation is distinct from old.leader_designation
    or new.members is distinct from old.members
    or new.member_details is distinct from old.member_details
    or new.registered_at is distinct from old.registered_at
    or new.total_fee is distinct from old.total_fee
    or new.txn_id is distinct from old.txn_id
    or new.internal_reg_no is distinct from old.internal_reg_no
    or new.payment_screenshot_base64 is distinct from old.payment_screenshot_base64
    or new.payment_screenshot_url is distinct from old.payment_screenshot_url
    or new.college_id_card_base64 is distinct from old.college_id_card_base64
    or new.college_id_card_url is distinct from old.college_id_card_url
    or new.college_id_card_name is distinct from old.college_id_card_name
    or new.problem_statement is distinct from old.problem_statement
    or new.problem_statement_code is distinct from old.problem_statement_code
    or new.problem_statement_locked is distinct from old.problem_statement_locked
    or new.problem_statement_locked_at is distinct from old.problem_statement_locked_at
    or new.team_password is distinct from old.team_password
    or new.team_password_hash is distinct from old.team_password_hash
    or new.submission_repo_url is distinct from old.submission_repo_url
    or new.submission_demo_url is distinct from old.submission_demo_url
    or new.submission_deck_url is distinct from old.submission_deck_url
    or new.submission_summary is distinct from old.submission_summary
    or new.submission_tech_stack is distinct from old.submission_tech_stack
    or new.submitted_at is distinct from old.submitted_at
    or new.submission_edit_unlocked is distinct from old.submission_edit_unlocked
    or new.registration_edit_unlocked is distinct from old.registration_edit_unlocked
    or new.addon_fee_amount is distinct from old.addon_fee_amount
    or new.addon_txn_id is distinct from old.addon_txn_id
    or new.addon_payment_screenshot_url is distinct from old.addon_payment_screenshot_url
    or new.payment_history is distinct from old.payment_history
    or new.idempotency_key is distinct from old.idempotency_key
    or new.deleted_at is distinct from old.deleted_at
    or new.deleted_by is distinct from old.deleted_by
    or new.deletion_reason is distinct from old.deletion_reason then
    raise exception 'COLUMN_FORBIDDEN: Role % cannot modify protected team identity/payment/PS/submission fields directly.', v_role
      using errcode = '42501';
  end if;

  -- RECEPTION: Attendance fields + non-issued certificate eligibility only
  if v_role = 'reception' then
    if new.payment_status is distinct from old.payment_status
      or new.payment_note is distinct from old.payment_note
      or new.payment_verified_by is distinct from old.payment_verified_by
      or new.payment_verified_at is distinct from old.payment_verified_at
      or new.certificate_emailed_at is distinct from old.certificate_emailed_at then
      raise exception 'COLUMN_FORBIDDEN: Reception role may only modify attendance fields.'
        using errcode = '42501';
    end if;
    if new.certificate_status is distinct from old.certificate_status then
      if old.certificate_status = 'issued' or new.certificate_status not in ('pending', 'eligible') then
        raise exception 'COLUMN_FORBIDDEN: Reception cannot issue or revert issued certificates.'
          using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  -- VERIFIER: Payment verification + certificate issuance fields only
  if v_role = 'verifier' then
    if new.checked_in is distinct from old.checked_in
      or new.checkin_time is distinct from old.checkin_time
      or new.verified_by is distinct from old.verified_by then
      raise exception 'COLUMN_FORBIDDEN: Verifier role cannot modify attendance fields.'
        using errcode = '42501';
    end if;
    if new.payment_status is distinct from old.payment_status then
      if new.payment_status not in ('pending', 'verified', 'rejected') then
        raise exception 'INVALID_PAYMENT_STATUS: Must be pending, verified, or rejected.'
          using errcode = '22023';
      end if;
      if new.payment_status <> 'pending'
        and pg_catalog.lower(pg_catalog.btrim(coalesce(new.payment_verified_by, ''))) <> v_actor then
        raise exception 'COLUMN_FORBIDDEN: payment_verified_by must match authenticated verifier email.'
          using errcode = '42501';
      end if;
    end if;
    if new.certificate_status is distinct from old.certificate_status
      and new.certificate_status not in ('pending', 'eligible', 'issued') then
      raise exception 'INVALID_CERT_STATUS: Unsupported certificate_status.'
        using errcode = '22023';
    end if;
    return new;
  end if;

  -- COORDINATOR: Attendance + non-issued cert eligibility + email timestamp + payment note
  -- (Payment status changes must go through audited set_team_payment_status RPC)
  if v_role = 'coordinator' then
    if new.payment_status is distinct from old.payment_status
      or new.payment_verified_by is distinct from old.payment_verified_by
      or new.payment_verified_at is distinct from old.payment_verified_at then
      raise exception 'COLUMN_FORBIDDEN: Coordinator must use audited set_team_payment_status RPC for payment verification.'
        using errcode = '42501';
    end if;
    if new.certificate_status is distinct from old.certificate_status then
      if old.certificate_status = 'issued' or new.certificate_status not in ('pending', 'eligible') then
        raise exception 'COLUMN_FORBIDDEN: Coordinator cannot issue or revert issued certificates.'
          using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  raise exception 'COLUMN_FORBIDDEN: Role % may not update teams directly.', v_role
    using errcode = '42501';
end;
$$;

drop trigger if exists trg_enforce_teams_update_columns on public.teams;
create trigger trg_enforce_teams_update_columns
  before update on public.teams
  for each row execute function public.enforce_teams_update_columns();

-- Universal backend emergency lockdown trigger on operational tables (SECURITY INVOKER)
create or replace function public.enforce_lockdown_non_admin()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return coalesce(new, old);
  end if;
  if public.is_security_lockdown_active() and coalesce(public.auth_current_staff_role(), '') <> 'admin' then
    raise exception 'SECURITY_LOCKDOWN: Emergency freeze active; non-admin mutations denied.'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_lockdown_teams_ins_del on public.teams;
create trigger trg_lockdown_teams_ins_del
  before insert or delete on public.teams
  for each row execute function public.enforce_lockdown_non_admin();

drop trigger if exists trg_lockdown_problem_statements on public.problem_statements;
create trigger trg_lockdown_problem_statements
  before insert or update or delete on public.problem_statements
  for each row execute function public.enforce_lockdown_non_admin();

drop trigger if exists trg_lockdown_judge_scores on public.judge_scores;
create trigger trg_lockdown_judge_scores
  before insert or update or delete on public.judge_scores
  for each row execute function public.enforce_lockdown_non_admin();

drop trigger if exists trg_lockdown_multi_judge_scores on public.multi_judge_scores;
create trigger trg_lockdown_multi_judge_scores
  before insert or update or delete on public.multi_judge_scores
  for each row execute function public.enforce_lockdown_non_admin();

drop trigger if exists trg_lockdown_announcements on public.announcements;
create trigger trg_lockdown_announcements
  before insert or update or delete on public.announcements
  for each row execute function public.enforce_lockdown_non_admin();

drop trigger if exists trg_lockdown_mentor_requests on public.mentor_requests;
create trigger trg_lockdown_mentor_requests
  before insert or update or delete on public.mentor_requests
  for each row execute function public.enforce_lockdown_non_admin();

-- Prevent judging scores or mentor requests from referencing a soft-deleted team
create or replace function public.enforce_active_team_reference()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if exists (
    select 1 from public.teams t
    where t.team_id = new.team_id and t.deleted_at is not null
  ) then
    raise exception 'SOFT_DELETED_TEAM: Operation denied for soft-deleted team %.', new.team_id
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_active_team_reference() from public, anon, authenticated;

drop trigger if exists trg_active_team_judge_scores on public.judge_scores;
create trigger trg_active_team_judge_scores
  before insert or update on public.judge_scores
  for each row execute function public.enforce_active_team_reference();

drop trigger if exists trg_active_team_multi_judge_scores on public.multi_judge_scores;
create trigger trg_active_team_multi_judge_scores
  before insert or update on public.multi_judge_scores
  for each row execute function public.enforce_active_team_reference();

drop trigger if exists trg_active_team_mentor_requests on public.mentor_requests;
create trigger trg_active_team_mentor_requests
  before insert or update on public.mentor_requests
  for each row execute function public.enforce_active_team_reference();

-- Defense-in-depth TRUNCATE protection across core tables
create or replace function public.prevent_core_table_truncate()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if current_user not in ('postgres', 'supabase_admin', 'service_role') then
    raise exception 'TRUNCATE_FORBIDDEN: Truncating % is strictly prohibited.', tg_table_name
      using errcode = '42501';
  end if;
  return null;
end;
$$;

drop trigger if exists trg_no_truncate_teams on public.teams;
create trigger trg_no_truncate_teams before truncate on public.teams
  for each statement execute function public.prevent_core_table_truncate();
drop trigger if exists trg_no_truncate_organizer_access on public.organizer_access;
create trigger trg_no_truncate_organizer_access before truncate on public.organizer_access
  for each statement execute function public.prevent_core_table_truncate();
drop trigger if exists trg_no_truncate_event_config on public.event_config;
create trigger trg_no_truncate_event_config before truncate on public.event_config
  for each statement execute function public.prevent_core_table_truncate();
drop trigger if exists trg_no_truncate_problem_statements on public.problem_statements;
create trigger trg_no_truncate_problem_statements before truncate on public.problem_statements
  for each statement execute function public.prevent_core_table_truncate();
drop trigger if exists trg_no_truncate_judge_scores on public.judge_scores;
create trigger trg_no_truncate_judge_scores before truncate on public.judge_scores
  for each statement execute function public.prevent_core_table_truncate();
drop trigger if exists trg_no_truncate_multi_judge_scores on public.multi_judge_scores;
create trigger trg_no_truncate_multi_judge_scores before truncate on public.multi_judge_scores
  for each statement execute function public.prevent_core_table_truncate();

-- ----------------------------------------------------------------------------
-- 5. Anti-Destruction Guards (Mass Update / Bulk Delete / Last-Admin Lockout)
-- ----------------------------------------------------------------------------
-- Blocks direct PostgREST mass UPDATE (> 50 rows in one SQL statement)
create or replace function public.prevent_mass_team_update()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cnt bigint;
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return null;
  end if;
  select count(*) into v_cnt from new_rows;
  if v_cnt > 50 then
    raise exception 'MASS_UPDATE_BLOCKED: Direct update of % rows exceeds the 50-row safety cap.', v_cnt
      using errcode = '42501';
  end if;
  return null;
end;
$$;

drop trigger if exists trg_prevent_mass_team_update on public.teams;
create trigger trg_prevent_mass_team_update
  after update on public.teams
  referencing new table as new_rows
  for each statement execute function public.prevent_mass_team_update();

-- Blocks direct PostgREST bulk DELETE (> 1 row per statement)
create or replace function public.prevent_bulk_team_delete()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cnt bigint;
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return null;
  end if;
  select count(*) into v_cnt from old_rows;
  if v_cnt > 1 then
    raise exception 'BULK_DELETE_BLOCKED: Cannot delete % teams in a single statement. Use single-team soft_delete_team_registration().', v_cnt
      using errcode = '42501';
  end if;
  return null;
end;
$$;

drop trigger if exists trg_prevent_bulk_team_delete on public.teams;
create trigger trg_prevent_bulk_team_delete
  after delete on public.teams
  referencing old table as old_rows
  for each statement execute function public.prevent_bulk_team_delete();

-- Prevent deleting the last remaining admin row in public.organizer_access
create or replace function public.protect_last_admin_access()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin_count integer;
begin
  if tg_op = 'DELETE' and old.role = 'admin' then
    select count(*) into v_admin_count
    from public.organizer_access
    where role = 'admin' and email <> old.email;
    if v_admin_count = 0 then
      raise exception 'LAST_ADMIN_PROTECTED: Cannot remove the last remaining admin account.'
        using errcode = '42501';
    end if;
  end if;
  if tg_op = 'UPDATE' and old.role = 'admin' and new.role <> 'admin' then
    select count(*) into v_admin_count
    from public.organizer_access
    where role = 'admin' and email <> old.email;
    if v_admin_count = 0 then
      raise exception 'LAST_ADMIN_PROTECTED: Cannot demote the last remaining admin account.'
        using errcode = '42501';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function public.protect_last_admin_access() from public, anon, authenticated;

drop trigger if exists trg_protect_last_admin on public.organizer_access;
create trigger trg_protect_last_admin
  before update or delete on public.organizer_access
  for each row execute function public.protect_last_admin_access();

-- ----------------------------------------------------------------------------
-- 6. Automatic Audit + Security Alert Triggers (Zero Overhead on 500-Team Flow)
-- ----------------------------------------------------------------------------
create or replace function public.audit_organizer_access_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := coalesce(nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', ''))), ''), current_user);
  v_target text := coalesce(new.email, old.email);
  v_action text;
  v_sev text;
  v_details jsonb;
begin
  if tg_op = 'INSERT' then
    v_action := 'PRIVILEGE_GRANTED';
    v_sev := case when new.role = 'admin' then 'critical' else 'high' end;
    v_details := jsonb_build_object('new_role', new.role, 'granted_by', new.granted_by);
  elsif tg_op = 'UPDATE' then
    v_action := 'PRIVILEGE_MODIFIED';
    v_sev := case when new.role = 'admin' or old.role = 'admin' then 'critical' else 'high' end;
    v_details := jsonb_build_object('old_role', old.role, 'new_role', new.role);
  else
    v_action := 'PRIVILEGE_REVOKED';
    v_sev := case when old.role = 'admin' then 'critical' else 'high' end;
    v_details := jsonb_build_object('old_role', old.role);
  end if;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_actor, 'admin', v_action, 'organizer_access', v_target, v_details);

  insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
  values (
    v_sev,
    'privilege_change',
    v_actor,
    'admin',
    'organizer_access',
    v_target,
    v_action || ': ' || v_target,
    v_details
  );

  return coalesce(new, old);
end;
$$;

revoke all on function public.audit_organizer_access_change() from public, anon, authenticated;

drop trigger if exists trg_audit_organizer_access on public.organizer_access;
create trigger trg_audit_organizer_access
  after insert or update or delete on public.organizer_access
  for each row execute function public.audit_organizer_access_change();

-- Alert on sensitive event_config switches
create or replace function public.audit_event_config_security_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := coalesce(nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', ''))), ''), current_user);
  v_changed jsonb := '{}'::jsonb;
begin
  if new.security_lockdown is distinct from old.security_lockdown then
    v_changed := v_changed || jsonb_build_object('security_lockdown', new.security_lockdown);
  end if;
  if new.registration_open is distinct from old.registration_open then
    v_changed := v_changed || jsonb_build_object('registration_open', new.registration_open);
  end if;
  if new.team_portal_enabled is distinct from old.team_portal_enabled then
    v_changed := v_changed || jsonb_build_object('team_portal_enabled', new.team_portal_enabled);
  end if;
  if new.project_submission_enabled is distinct from old.project_submission_enabled then
    v_changed := v_changed || jsonb_build_object('project_submission_enabled', new.project_submission_enabled);
  end if;
  if new.leaderboard_frozen is distinct from old.leaderboard_frozen then
    v_changed := v_changed || jsonb_build_object('leaderboard_frozen', new.leaderboard_frozen);
  end if;

  if v_changed <> '{}'::jsonb then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
    values (
      case when new.security_lockdown is distinct from old.security_lockdown then 'critical' else 'warning' end,
      'config_change',
      v_actor,
      'admin',
      'event_config',
      new.id,
      'Sensitive event_config updated',
      v_changed
    );
  end if;
  return new;
end;
$$;

revoke all on function public.audit_event_config_security_change() from public, anon, authenticated;

drop trigger if exists trg_audit_event_config_security on public.event_config;
create trigger trg_audit_event_config_security
  after update on public.event_config
  for each row execute function public.audit_event_config_security_change();

-- ----------------------------------------------------------------------------
-- 7. Soft-Delete, Restore, Two-Step Permanent Delete & Emergency Lockdown RPCs
-- ----------------------------------------------------------------------------
create or replace function public.soft_delete_team_registration(
  p_team_id text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_reason text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_reason, '')), 240), '');
  v_team public.teams%rowtype;
  v_recent_deletes integer;
begin
  if not public.auth_has_role(array['admin']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'unauthorized_attempt', v_admin, coalesce(public.auth_current_staff_role(), 'non_staff'), 'team', v_team_id, 'Unauthorized soft_delete_team_registration attempt');
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  -- Prevent rapid scripted repeated individual deletions (max 10 per 5 minutes)
  select count(*) into v_recent_deletes
  from public.audit_logs
  where actor_email = v_admin
    and action = 'TEAM_SOFT_DELETED'
    and created_at >= now() - interval '5 minutes';
  if v_recent_deletes >= 10 then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
    values ('critical', 'repeated_deletion_rate_limit', v_admin, 'admin', 'team', v_team_id,
      'Blocked rapid repeated soft deletions', jsonb_build_object('count_5m', v_recent_deletes));
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Safety limit reached (10 soft deletions per 5 minutes). Wait before deleting more.');
  end if;

  update public.teams
  set deleted_at = now(),
      deleted_by = v_admin,
      deletion_reason = v_reason
  where team_id = v_team_id and deleted_at is null
  returning * into v_team;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Active team registration not found.');
  end if;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin, 'admin', 'TEAM_SOFT_DELETED', 'team', v_team.team_id,
    jsonb_build_object('team_name', v_team.team_name, 'reason', v_reason));

  insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
  values ('warning', 'team_soft_deleted', v_admin, 'admin', 'team', v_team.team_id,
    'Team soft-deleted (recoverable): ' || v_team.team_id, jsonb_build_object('reason', v_reason));

  return jsonb_build_object('ok', true, 'teamId', v_team.team_id, 'deletedAt', v_team.deleted_at,
    'message', 'Registration "' || v_team.team_name || '" moved to recoverable trash.');
end;
$$;

revoke all on function public.soft_delete_team_registration(text, text) from public, anon;
grant execute on function public.soft_delete_team_registration(text, text) to authenticated, service_role;

create or replace function public.restore_team_registration(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  update public.teams
  set deleted_at = null,
      deleted_by = null,
      deletion_reason = null
  where team_id = v_team_id and deleted_at is not null
  returning * into v_team;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Soft-deleted registration not found.');
  end if;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin, 'admin', 'TEAM_RESTORED', 'team', v_team.team_id, jsonb_build_object('team_name', v_team.team_name));

  return jsonb_build_object('ok', true, 'teamId', v_team.team_id, 'message', 'Registration restored successfully.');
end;
$$;

revoke all on function public.restore_team_registration(text) from public, anon;
grant execute on function public.restore_team_registration(text) to authenticated, service_role;

-- Harden existing delete_team_registration(text) to require soft-delete FIRST (two-step safeguard)
create or replace function public.delete_team_registration(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
  v_recent_perm integer;
begin
  if not public.auth_has_role(array['admin']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'unauthorized_attempt', v_admin_email, coalesce(public.auth_current_staff_role(), 'non_staff'), 'team', v_team_id, 'Unauthorized delete_team_registration attempt');
    return jsonb_build_object('ok', false, 'message', 'Admin permission required to delete a registration.');
  end if;

  -- Prevent rapid scripted repeated permanent deletions (max 5 per 5 minutes)
  select count(*) into v_recent_perm
  from public.audit_logs
  where actor_email = v_admin_email
    and action = 'TEAM_REGISTRATION_PERMANENTLY_DELETED'
    and created_at >= now() - interval '5 minutes';
  if v_recent_perm >= 5 then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
    values ('critical', 'repeated_deletion_rate_limit', v_admin_email, 'admin', 'team', v_team_id,
      'Blocked rapid repeated permanent deletions', jsonb_build_object('count_5m', v_recent_perm));
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Safety limit reached (5 permanent deletions per 5 minutes).');
  end if;

  if v_team_id = '' then
    return jsonb_build_object('ok', false, 'message', 'Valid Team ID is required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Registration not found.');
  end if;

  if v_team.deleted_at is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'SOFT_DELETE_REQUIRED',
      'message', 'Safety guard: soft-delete this registration first (soft_delete_team_registration) before permanent removal.'
    );
  end if;

  delete from public.multi_judge_scores where team_id = v_team.team_id;
  delete from public.judge_scores where team_id = v_team.team_id;
  delete from public.mentor_requests where team_id = v_team.team_id;
  delete from public.email_dispatch_log where team_id = v_team.team_id;
  delete from public.teams where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin_email, 'admin', 'TEAM_REGISTRATION_PERMANENTLY_DELETED', 'team', v_team.team_id,
    jsonb_build_object('team_name', v_team.team_name, 'leader_email', v_team.leader_email, 'college', v_team.college));

  insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
  values ('critical', 'permanent_deletion', v_admin_email, 'admin', 'team', v_team.team_id,
    'Team permanently deleted: ' || v_team.team_id);

  return jsonb_build_object(
    'ok', true,
    'deletedTeamId', v_team.team_id,
    'paymentUrl', v_team.payment_screenshot_url,
    'idCardUrl', v_team.college_id_card_url,
    'message', 'Registration "' || v_team.team_name || '" (' || v_team.team_id || ') deleted permanently.'
  );
end;
$$;

revoke all on function public.delete_team_registration(text) from public, anon;
grant execute on function public.delete_team_registration(text) to authenticated, service_role;

-- Emergency Security Lockdown toggle RPC (preserves all participant data!)
create or replace function public.set_security_lockdown(
  p_enabled boolean,
  p_reason text default null,
  p_confirm_phrase text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_next boolean := coalesce(p_enabled, false);
  v_phrase text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_confirm_phrase, '')));
  v_reason text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_reason, '')), 240), '');
begin
  if not public.auth_has_role(array['admin']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('critical', 'unauthorized_attempt', v_admin, coalesce(public.auth_current_staff_role(), 'non_staff'), 'event_config', 'default', 'Unauthorized set_security_lockdown attempt');
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  if v_next and v_phrase <> 'LOCKDOWN' then
    return jsonb_build_object('ok', false, 'code', 'CONFIRMATION_REQUIRED', 'message', 'Type LOCKDOWN to activate emergency lockdown.');
  end if;
  if (not v_next) and v_phrase <> 'UNLOCK' then
    return jsonb_build_object('ok', false, 'code', 'CONFIRMATION_REQUIRED', 'message', 'Type UNLOCK to lift emergency lockdown.');
  end if;

  update public.event_config
  set security_lockdown = v_next,
      security_lockdown_reason = case when v_next then v_reason else null end,
      security_lockdown_at = case when v_next then now() else null end,
      security_lockdown_by = case when v_next then v_admin else null end,
      team_portal_enabled = case when v_next then false else team_portal_enabled end,
      project_submission_enabled = case when v_next then false else project_submission_enabled end,
      registration_open = case when v_next then false else registration_open end
  where id = 'default'::text;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin, 'admin',
    case when v_next then 'SECURITY_LOCKDOWN_ENABLED' else 'SECURITY_LOCKDOWN_DISABLED' end,
    'event_config', 'default',
    jsonb_build_object('reason', v_reason));

  return jsonb_build_object(
    'ok', true,
    'securityLockdown', v_next,
    'message', case
      when v_next then 'Emergency security lockdown ENABLED. Participant data preserved; non-admin mutations frozen.'
      else 'Emergency security lockdown DISABLED. Re-enable registration/portal toggles manually when ready.'
    end
  );
end;
$$;

revoke all on function public.set_security_lockdown(boolean, text, text) from public, anon;
grant execute on function public.set_security_lockdown(boolean, text, text) to authenticated, service_role;

-- Admin alert reader + acknowledgment RPCs
create or replace function public.list_security_alerts(
  p_only_unacked boolean default false,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_lim integer := greatest(1, least(coalesce(p_limit, 100), 250));
  v_rows jsonb;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.', 'alerts', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_rows
  from (
    select id, severity, category, actor_email, actor_role, target_type, target_id,
           summary, metadata, acknowledged, acknowledged_by, acknowledged_at, created_at
    from public.security_alerts
    where (not coalesce(p_only_unacked, false)) or acknowledged = false
    order by created_at desc
    limit v_lim
  ) t;

  return jsonb_build_object('ok', true, 'alerts', v_rows);
end;
$$;

revoke all on function public.list_security_alerts(boolean, integer) from public, anon;
grant execute on function public.list_security_alerts(boolean, integer) to authenticated, service_role;

create or replace function public.acknowledge_security_alert(p_alert_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  update public.security_alerts
  set acknowledged = true,
      acknowledged_by = v_admin,
      acknowledged_at = now()
  where id = p_alert_id and acknowledged = false;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Unacknowledged alert not found.');
  end if;
  return jsonb_build_object('ok', true, 'message', 'Alert acknowledged.');
end;
$$;

revoke all on function public.acknowledge_security_alert(uuid) from public, anon;
grant execute on function public.acknowledge_security_alert(uuid) to authenticated, service_role;
