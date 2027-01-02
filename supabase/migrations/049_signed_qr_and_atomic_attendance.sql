-- Migration 049: Server-Signed PII-Free QR Passes & Atomic Attendance RPCs
-- Strictly additive & non-destructive. Safe to run on staging first, then production.
--
-- Security guarantees:
--   1. Private signing key table `public.qr_signing_keys` is inaccessible to anon/authenticated
--      and seeded dynamically via CSPRNG `gen_random_bytes(32)` (no hardcoded keys in repo/APK).
--   2. Signed QR format v3 (`SYN26Q3.<TEAM_ID>.<ISSUED_EPOCH>.<KEY_ID>.<SIG_HEX_32>`) contains
--      ZERO PII (no email, phone, txnId, fee, or member names).
--   3. HMAC-SHA256 verification uses constant-time comparison and checks soft-delete + revocation.
--   4. Attendance check-in, uncheck, and bulk operations run atomically with row locks (`FOR UPDATE`),
--      server-derived actor email (`auth.jwt() ->> 'email'`), RBAC, emergency lockdown, and audit logs.
--   5. Legacy bare `SYN26-XXXX-XXXX` passes remain usable when `p_require_signature = false`
--      for smooth migration of already-emailed passes, flagged as `legacy_team_id`.
--
-- Rollback: `supabase/rollbacks/049_rollback.sql`

-- ----------------------------------------------------------------------------
-- 1. Optional per-team QR revocation timestamp (for compromised/reissued passes)
-- ----------------------------------------------------------------------------
alter table public.teams
  add column if not exists qr_revoked_at timestamptz null;

create or replace function public.protect_qr_revoked_at()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;
  if new.qr_revoked_at is distinct from old.qr_revoked_at
     and coalesce(public.auth_current_staff_role(), '') <> 'admin' then
    raise exception 'COLUMN_FORBIDDEN: qr_revoked_at can only be modified by an administrator or trusted RPC.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_qr_revoked_at on public.teams;
create trigger trg_protect_qr_revoked_at
  before update of qr_revoked_at on public.teams
  for each row execute function public.protect_qr_revoked_at();

-- ----------------------------------------------------------------------------
-- 2. Server-only HMAC signing keys (never exposed to browser or Android APK)
-- ----------------------------------------------------------------------------
create table if not exists public.qr_signing_keys (
  key_id text primary key,
  secret_hex text not null check (pg_catalog.length(secret_hex) >= 64),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  retired_at timestamptz null
);

alter table public.qr_signing_keys enable row level security;
revoke all on table public.qr_signing_keys from public, anon, authenticated;
grant select, insert, update on table public.qr_signing_keys to service_role;

insert into public.qr_signing_keys (key_id, secret_hex, active)
select 'k' || pg_catalog.to_char(now() at time zone 'UTC', 'YYYYMMDD') || '_' || pg_catalog.substr(pg_catalog.encode(gen_random_bytes(4), 'hex'), 1, 6),
       pg_catalog.encode(gen_random_bytes(32), 'hex'),
       true
where not exists (select 1 from public.qr_signing_keys where active = true);

-- Constant-time hex string equality (prevents timing side channels)
create or replace function public.qr_constant_time_eq(p_a text, p_b text)
returns boolean
language plpgsql
immutable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_a text := coalesce(p_a, '');
  v_b text := coalesce(p_b, '');
  v_len integer := pg_catalog.length(v_a);
  v_diff integer := 0;
  v_i integer;
begin
  if v_len = 0 or v_len <> pg_catalog.length(v_b) then
    return false;
  end if;
  for v_i in 1..v_len loop
    v_diff := v_diff | (pg_catalog.ascii(pg_catalog.substr(v_a, v_i, 1)) # pg_catalog.ascii(pg_catalog.substr(v_b, v_i, 1)));
  end loop;
  return v_diff = 0;
end;
$$;

revoke all on function public.qr_constant_time_eq(text, text) from public, anon, authenticated;

-- Internal HMAC-SHA256 signer (never callable by clients)
create or replace function public.qr_compute_signature(
  p_key_id text,
  p_team_id text,
  p_issued_epoch bigint
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_secret_hex text;
  v_msg text;
begin
  select k.secret_hex into v_secret_hex
  from public.qr_signing_keys k
  where k.key_id = p_key_id
    and k.active = true
  limit 1;

  if v_secret_hex is null then
    return null;
  end if;

  v_msg := 'SYN26|v3|' || pg_catalog.upper(pg_catalog.btrim(p_team_id))
        || '|' || p_issued_epoch::text
        || '|' || p_key_id;

  return pg_catalog.substr(
    pg_catalog.encode(
      hmac(pg_catalog.convert_to(v_msg, 'UTF8'), pg_catalog.decode(v_secret_hex, 'hex'), 'sha256'),
      'hex'
    ),
    1,
    32
  );
end;
$$;

revoke all on function public.qr_compute_signature(text, text, bigint) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Issue Signed PII-Free QR Pass (Team Leader / Member / Active Staff)
-- ----------------------------------------------------------------------------
create or replace function public.issue_signed_qr_pass(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_is_staff boolean := public.auth_has_role(array['admin', 'coordinator', 'reception', 'verifier']);
  v_team record;
  v_is_owner boolean := false;
  v_key_id text;
  v_epoch bigint;
  v_sig text;
  v_payload text;
begin
  if v_email = '' or not public.auth_email_is_verified() then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Verified Google sign-in required.');
  end if;
  if v_team_id = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TEAM', 'message', 'Valid teamId is required.');
  end if;

  select t.team_id, t.leader_email, t.member_details, t.deleted_at, t.qr_revoked_at
  into v_team
  from public.teams t
  where t.team_id = v_team_id
  limit 1;

  if not found or v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Active team registration not found.');
  end if;

  v_is_owner := (pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) = v_email)
    or (public.extract_lower_emails(v_team.member_details) @> array[v_email]);

  if not v_is_staff and not v_is_owner then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'unauthorized_qr_issue', v_email, coalesce(public.auth_current_staff_role(), 'participant'),
            'teams', v_team_id, 'Blocked cross-team issue_signed_qr_pass request.');
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'You are not authorized to issue a pass for this team.');
  end if;

  select k.key_id into v_key_id
  from public.qr_signing_keys k
  where k.active = true
  order by k.created_at desc
  limit 1;

  if v_key_id is null then
    return jsonb_build_object('ok', false, 'code', 'KEY_UNAVAILABLE', 'message', 'Signing key unavailable.');
  end if;

  v_epoch := pg_catalog.floor(extract(epoch from now()))::bigint;
  v_sig := public.qr_compute_signature(v_key_id, v_team.team_id, v_epoch);
  if v_sig is null then
    return jsonb_build_object('ok', false, 'code', 'SIGN_FAILED', 'message', 'Unable to sign pass.');
  end if;

  v_payload := 'SYN26Q3.' || v_team.team_id || '.' || v_epoch::text || '.' || v_key_id || '.' || v_sig;

  return jsonb_build_object(
    'ok', true,
    'version', 3,
    'teamId', v_team.team_id,
    'keyId', v_key_id,
    'issuedAt', v_epoch,
    'payload', v_payload
  );
end;
$$;

revoke all on function public.issue_signed_qr_pass(text) from public, anon;
grant execute on function public.issue_signed_qr_pass(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Revoke Older QR Passes (Admin / Coordinator / Owning Team Leader)
-- ----------------------------------------------------------------------------
create or replace function public.revoke_team_qr_pass(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_is_staff boolean := public.auth_has_role(array['admin', 'coordinator']);
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team record;
begin
  if v_actor = '' or not public.auth_email_is_verified() then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Verified sign-in required.');
  end if;

  select t.team_id, t.leader_email, t.deleted_at
  into v_team
  from public.teams t
  where t.team_id = v_team_id
  for update;

  if not found or v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Active team not found.');
  end if;

  if not v_is_staff and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_actor then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Forbidden.');
  end if;

  update public.teams
  set qr_revoked_at = now()
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_actor, coalesce(v_role, 'team_leader'), 'QR_PASS_REVOKED', 'teams', v_team.team_id, '{}'::jsonb);

  return jsonb_build_object('ok', true, 'teamId', v_team.team_id, 'revokedAt', now());
end;
$$;

revoke all on function public.revoke_team_qr_pass(text) from public, anon;
grant execute on function public.revoke_team_qr_pass(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. Verify Signed QR Pass (Active Staff Only)
-- ----------------------------------------------------------------------------
create or replace function public.verify_signed_qr_pass(p_qr_payload text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_raw text := pg_catalog.btrim(coalesce(p_qr_payload, ''));
  v_parts text[];
  v_team_id text;
  v_epoch bigint;
  v_key_id text;
  v_sig text;
  v_expected text;
  v_team record;
begin
  if not public.auth_has_role(array['admin', 'coordinator', 'reception', 'verifier', 'judge']) then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'FORBIDDEN', 'message', 'Staff access required.');
  end if;

  if v_raw not like 'SYN26Q3.%' then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'NOT_SIGNED_V3', 'message', 'QR payload is not a server-signed v3 pass.');
  end if;

  v_parts := pg_catalog.string_to_array(v_raw, '.');
  if pg_catalog.array_length(v_parts, 1) <> 5 then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'MALFORMED_PASS', 'message', 'Malformed signed QR payload.');
  end if;

  v_team_id := pg_catalog.upper(pg_catalog.btrim(v_parts[2]));
  if v_parts[3] !~ '^[0-9]{10,12}$' then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'INVALID_TIMESTAMP', 'message', 'Invalid pass timestamp.');
  end if;
  v_epoch := v_parts[3]::bigint;
  v_key_id := v_parts[4];
  v_sig := pg_catalog.lower(v_parts[5]);

  if v_team_id !~ '^SYN(?:26)?-[A-Z0-9-]{3,20}$' or v_sig !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'MALFORMED_PASS', 'message', 'Malformed signed QR fields.');
  end if;

  v_expected := public.qr_compute_signature(v_key_id, v_team_id, v_epoch);
  if v_expected is null or not public.qr_constant_time_eq(v_sig, v_expected) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'forged_qr_pass', nullif(v_actor, ''), coalesce(v_role, 'staff'), 'teams', v_team_id,
            'Rejected forged or tampered v3 QR signature during verification.');
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'INVALID_SIGNATURE', 'message', 'Pass signature verification failed (forged or modified pass).');
  end if;

  select t.team_id, t.team_name, t.college, t.college_type, t.participant_category,
         t.leader_name, t.checked_in, t.checkin_time, t.verified_by,
         t.payment_status, t.certificate_status, t.deleted_at, t.qr_revoked_at
  into v_team
  from public.teams t
  where t.team_id = v_team_id
  limit 1;

  if not found or v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'NOT_FOUND', 'message', 'Team registration not found or deleted.');
  end if;

  if v_team.qr_revoked_at is not null and v_epoch < pg_catalog.floor(extract(epoch from v_team.qr_revoked_at))::bigint then
    return jsonb_build_object('ok', false, 'valid', false, 'code', 'PASS_REVOKED', 'message', 'This QR pass has been revoked. Ask the team to refresh their Digital Pass.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'valid', true,
    'verificationMethod', 'hmac_sha256_v3',
    'teamId', v_team.team_id,
    'checkedIn', coalesce(v_team.checked_in, false),
    'checkinTime', v_team.checkin_time,
    'verifiedBy', v_team.verified_by,
    'team', pg_catalog.to_jsonb(v_team)
  );
end;
$$;

revoke all on function public.verify_signed_qr_pass(text) from public, anon;
grant execute on function public.verify_signed_qr_pass(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. Atomic Attendance Check-In / Uncheck / Bulk RPCs (Authoritative Backend)
-- ----------------------------------------------------------------------------
create or replace function public.record_attendance_atomic(
  p_qr_or_team_id text,
  p_require_signature boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_raw text := pg_catalog.btrim(coalesce(p_qr_or_team_id, ''));
  v_team_id text;
  v_method text := 'legacy_team_id';
  v_verify_res jsonb;
  v_team public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin', 'coordinator', 'reception']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'unauthorized_attendance', nullif(v_actor, ''), coalesce(v_role, 'non_staff'), 'teams', null,
            'Blocked unauthorized record_attendance_atomic attempt.');
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Reception, Coordinator, or Admin access required.');
  end if;

  if public.is_security_lockdown_active() and not v_is_admin then
    return jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency lockdown is active.');
  end if;

  if v_raw like 'SYN26Q3.%' then
    v_verify_res := public.verify_signed_qr_pass(v_raw);
    if coalesce((v_verify_res ->> 'valid')::boolean, false) is not true then
      return v_verify_res;
    end if;
    v_team_id := v_verify_res ->> 'teamId';
    v_method := 'hmac_sha256_v3';
  else
    if coalesce(p_require_signature, false) then
      return jsonb_build_object('ok', false, 'code', 'SIGNATURE_REQUIRED', 'message', 'A server-signed v3 QR pass is required.');
    end if;
    v_team_id := pg_catalog.upper(v_raw);
    if v_team_id !~ '^SYN(?:26)?-[A-Z0-9-]{3,20}$' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_PASS', 'message', 'Invalid Pass ID format.');
    end if;
  end if;

  select * into v_team
  from public.teams t
  where t.team_id = v_team_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team registration not found.');
  end if;
  if v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'SOFT_DELETED', 'message', 'Cannot check in a soft-deleted registration.');
  end if;

  if coalesce(v_team.checked_in, false) = true then
    return jsonb_build_object(
      'ok', true,
      'alreadyCheckedIn', true,
      'serverVerified', true,
      'verificationMethod', v_method,
      'teamId', v_team.team_id,
      'checkinTime', v_team.checkin_time,
      'verifiedBy', v_team.verified_by,
      'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'
    );
  end if;

  update public.teams
  set checked_in = true,
      checkin_time = now(),
      verified_by = nullif(v_actor, ''),
      certificate_status = case when certificate_status = 'issued' then 'issued' else 'eligible' end
  where team_id = v_team.team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_actor, coalesce(v_role, 'staff'), 'ATTENDANCE_CHECKIN', 'teams', v_team.team_id,
          jsonb_build_object('verificationMethod', v_method));

  return jsonb_build_object(
    'ok', true,
    'alreadyCheckedIn', false,
    'serverVerified', true,
    'verificationMethod', v_method,
    'teamId', v_team.team_id,
    'checkinTime', v_team.checkin_time,
    'verifiedBy', v_team.verified_by,
    'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'
  );
end;
$$;

revoke all on function public.record_attendance_atomic(text, boolean) from public, anon;
grant execute on function public.record_attendance_atomic(text, boolean) to authenticated, service_role;

create or replace function public.unmark_attendance_atomic(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin', 'coordinator', 'reception']) then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
    values ('high', 'unauthorized_attendance', nullif(v_actor, ''), coalesce(v_role, 'non_staff'), 'teams', nullif(v_team_id, ''),
            'Blocked unauthorized unmark_attendance_atomic attempt.');
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Reception, Coordinator, or Admin access required.');
  end if;

  if public.is_security_lockdown_active() and not v_is_admin then
    return jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency lockdown is active.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.');
  end if;
  if v_team.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'SOFT_DELETED', 'message', 'Cannot modify attendance of a deleted team.');
  end if;

  update public.teams
  set checked_in = false,
      checkin_time = null,
      verified_by = null,
      certificate_status = case when certificate_status = 'issued' then 'issued' else 'pending' end
  where team_id = v_team.team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_actor, coalesce(v_role, 'staff'), 'ATTENDANCE_UNCHECK', 'teams', v_team.team_id, '{}'::jsonb);

  return jsonb_build_object(
    'ok', true,
    'serverVerified', true,
    'teamId', v_team.team_id,
    'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'
  );
end;
$$;

revoke all on function public.unmark_attendance_atomic(text) from public, anon;
grant execute on function public.unmark_attendance_atomic(text) to authenticated, service_role;

create or replace function public.bulk_set_attendance_atomic(
  p_team_ids text[],
  p_checked_in boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_actor text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_role text := public.auth_current_staff_role();
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_clean_ids text[];
  v_count integer := 0;
begin
  if not public.auth_has_role(array['admin', 'coordinator', 'reception']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Reception, Coordinator, or Admin access required.');
  end if;
  if public.is_security_lockdown_active() and not v_is_admin then
    return jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency lockdown is active.');
  end if;

  select coalesce(array_agg(distinct pg_catalog.upper(pg_catalog.btrim(id))), array[]::text[])
  into v_clean_ids
  from unnest(coalesce(p_team_ids, array[]::text[])) as id
  where pg_catalog.btrim(coalesce(id, '')) <> '';

  if coalesce(pg_catalog.array_length(v_clean_ids, 1), 0) = 0 then
    return jsonb_build_object('ok', true, 'count', 0);
  end if;
  if pg_catalog.array_length(v_clean_ids, 1) > 50 then
    return jsonb_build_object('ok', false, 'code', 'BATCH_TOO_LARGE', 'message', 'Maximum 50 teams per atomic batch.');
  end if;

  if p_checked_in then
    update public.teams
    set checked_in = true,
        checkin_time = coalesce(checkin_time, now()),
        verified_by = coalesce(verified_by, nullif(v_actor, '')),
        certificate_status = case when certificate_status = 'issued' then 'issued' else 'eligible' end
    where team_id = any(v_clean_ids)
      and deleted_at is null;
  else
    update public.teams
    set checked_in = false,
        checkin_time = null,
        verified_by = null,
        certificate_status = case when certificate_status = 'issued' then 'issued' else 'pending' end
    where team_id = any(v_clean_ids)
      and deleted_at is null;
  end if;
  get diagnostics v_count = row_count;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_actor,
    coalesce(v_role, 'staff'),
    case when p_checked_in then 'ATTENDANCE_BULK_CHECKIN' else 'ATTENDANCE_BULK_UNCHECK' end,
    'teams',
    'batch',
    jsonb_build_object('count', v_count, 'requested', pg_catalog.array_length(v_clean_ids, 1))
  );

  return jsonb_build_object('ok', true, 'serverVerified', true, 'count', v_count);
end;
$$;

revoke all on function public.bulk_set_attendance_atomic(text[], boolean) from public, anon;
grant execute on function public.bulk_set_attendance_atomic(text[], boolean) to authenticated, service_role;

-- Update posture check note: `qr_signing_keys` has RLS enabled & 0 anon grants.
notify pgrst, 'reload schema';
