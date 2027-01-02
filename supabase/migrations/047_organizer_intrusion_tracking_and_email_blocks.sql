-- Migration 047: Unauthorized Organizer Login Email Reporting & Automatic Spam Blocking
-- Strictly additive & non-destructive. Safe to run on staging first, then production.
--
-- Security guarantees:
--   - Derives offending email strictly from verified `auth.jwt() ->> 'email'` (zero framing/spoofing).
--   - NEVER auto-blocks or lets admin manually block an active email in `public.organizer_access`.
--   - 10-second deduplication prevents accidental double-renders from counting as spam.
--   - Shares full offending email strictly inside admin-only `public.security_alerts` (and private Telegram).
--   - Automatically blocks unknown emails after 3 unauthorized Organizer Desk attempts in 10 minutes (24h block).

-- 1. Server-side blocked emails registry (service_role + admin RPC only)
create table if not exists public.blocked_emails (
  email text primary key,
  reason text not null,
  attempt_count integer not null default 0,
  blocked_by text not null default 'security_guard',
  blocked_at timestamptz not null default now(),
  expires_at timestamptz null,
  active boolean not null default true
);

create index if not exists idx_blocked_emails_active_expires
  on public.blocked_emails (active, expires_at);

alter table public.blocked_emails enable row level security;
revoke all on table public.blocked_emails from public, anon, authenticated;
grant select, insert, update, delete on table public.blocked_emails to service_role;

-- 2. Rolling attempt tracker for unauthorized Organizer Desk login attempts
create table if not exists public.organizer_login_attempts (
  id bigserial primary key,
  email text not null,
  source text not null default 'organizer_google',
  created_at timestamptz not null default now()
);

create index if not exists idx_org_login_attempts_email_created
  on public.organizer_login_attempts (email, created_at desc);

alter table public.organizer_login_attempts enable row level security;
revoke all on table public.organizer_login_attempts from public, anon, authenticated;
grant select, insert, delete on table public.organizer_login_attempts to service_role;

-- 3. Service-role helper used by Edge Functions (prevents attackers enumerating blocked emails)
create or replace function public.is_email_blocked(p_email text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.blocked_emails be
    where be.email = pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')))
      and be.active = true
      and (be.expires_at is null or be.expires_at > now())
  );
$$;

revoke all on function public.is_email_blocked(text) from public, anon, authenticated;
grant execute on function public.is_email_blocked(text) to service_role;

-- 4. Authenticated RPC called when a verified Google user fails Organizer Desk authorization
create or replace function public.report_unauthorized_organizer_attempt(
  p_source text default 'organizer_google'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_source text := case
    when p_source in ('organizer_google', 'otp_exchange', 'organizer_refresh') then p_source
    else 'organizer_google'
  end;
  v_recent_dup boolean := false;
  v_count integer := 0;
  v_blocked boolean := false;
  v_expires timestamptz := null;
  v_threshold integer := 3;
begin
  if v_email = '' or pg_catalog.strpos(v_email, '@') = 0 then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'blocked', false);
  end if;

  if not public.auth_email_is_verified() then
    return jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'blocked', false);
  end if;

  -- Never record or auto-block active authorized organizers/staff
  if exists (
    select 1
    from public.organizer_access oa
    where pg_catalog.lower(pg_catalog.btrim(oa.email)) = v_email
  ) then
    return jsonb_build_object('ok', true, 'isStaff', true, 'blocked', false, 'attemptCount', 0);
  end if;

  -- Already blocked? Return current block status without spamming duplicate critical alerts
  select (be.active = true and (be.expires_at is null or be.expires_at > now())),
         be.expires_at,
         be.attempt_count
  into v_blocked, v_expires, v_count
  from public.blocked_emails be
  where be.email = v_email;

  -- Coalesce React double-mounts / rapid duplicate callbacks within 10s
  select exists (
    select 1
    from public.organizer_login_attempts ola
    where ola.email = v_email
      and ola.created_at >= now() - interval '10 seconds'
  ) into v_recent_dup;

  if not v_recent_dup then
    insert into public.organizer_login_attempts (email, source)
    values (v_email, v_source);
  end if;

  select count(*)::integer into v_count
  from public.organizer_login_attempts ola
  where ola.email = v_email
    and ola.created_at >= now() - interval '10 minutes';

  if v_blocked then
    return jsonb_build_object(
      'ok', true,
      'blocked', true,
      'attemptCount', v_count,
      'blockedUntil', v_expires,
      'remainingBeforeBlock', 0
    );
  end if;

  if v_count >= v_threshold then
    v_expires := now() + interval '24 hours';
    v_blocked := true;

    insert into public.blocked_emails (email, reason, attempt_count, blocked_by, blocked_at, expires_at, active)
    values (
      v_email,
      'Auto-blocked: repeated unauthorized Organizer Desk login attempts (' || v_count || ' in 10m)',
      v_count,
      'security_guard',
      now(),
      v_expires,
      true
    )
    on conflict (email) do update set
      reason = excluded.reason,
      attempt_count = excluded.attempt_count,
      blocked_by = 'security_guard',
      blocked_at = now(),
      expires_at = excluded.expires_at,
      active = true;

    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
    values (
      'critical',
      'email_auto_blocked',
      v_email,
      'unauthorized',
      'organizer_desk',
      v_email,
      'AUTO-BLOCKED email for spamming Organizer Desk login: ' || v_email || ' (' || v_count || ' attempts in 10m)',
      jsonb_build_object('source', v_source, 'attemptCount', v_count, 'blockedUntil', v_expires)
    );

    insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
    values (
      'security_guard',
      'system',
      'EMAIL_AUTO_BLOCKED',
      'blocked_emails',
      v_email,
      jsonb_build_object('source', v_source, 'attemptCount', v_count, 'blockedUntil', v_expires)
    );
  elsif not v_recent_dup then
    insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary, metadata)
    values (
      'high',
      'unknown_organizer_login',
      v_email,
      'unauthorized',
      'organizer_desk',
      v_email,
      'Unknown email tried to login to Organizer Desk: ' || v_email || ' (attempt ' || v_count || '/' || v_threshold || ')',
      jsonb_build_object('source', v_source, 'attemptCount', v_count, 'threshold', v_threshold)
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'blocked', v_blocked,
    'attemptCount', v_count,
    'blockedUntil', v_expires,
    'remainingBeforeBlock', greatest(0, v_threshold - v_count)
  );
end;
$$;

revoke all on function public.report_unauthorized_organizer_attempt(text) from public, anon;
grant execute on function public.report_unauthorized_organizer_attempt(text) to authenticated, service_role;

-- 5. Admin-only Blocked Emails management RPCs
create or replace function public.list_blocked_emails()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_rows jsonb;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.', 'entries', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_rows
  from (
    select email, reason, attempt_count, blocked_by, blocked_at, expires_at, active
    from public.blocked_emails
    order by active desc, blocked_at desc
    limit 200
  ) t;

  return jsonb_build_object('ok', true, 'entries', v_rows);
end;
$$;

revoke all on function public.list_blocked_emails() from public, anon;
grant execute on function public.list_blocked_emails() to authenticated, service_role;

create or replace function public.admin_block_email(
  p_email text,
  p_reason text default null,
  p_hours integer default 24
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_target text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_reason text := coalesce(nullif(pg_catalog.btrim(coalesce(p_reason, '')), ''), 'Blocked manually by Chief Organizer');
  v_expires timestamptz := case
    when p_hours is null or p_hours <= 0 then null
    else now() + make_interval(hours => least(p_hours, 8760))
  end;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;
  if v_target = '' or pg_catalog.strpos(v_target, '@') = 0 then
    return jsonb_build_object('ok', false, 'message', 'Enter a valid email address.');
  end if;
  if exists (
    select 1 from public.organizer_access oa where pg_catalog.lower(pg_catalog.btrim(oa.email)) = v_target
  ) then
    return jsonb_build_object('ok', false, 'message', 'Cannot block an active authorized organizer. Revoke access first.');
  end if;

  insert into public.blocked_emails (email, reason, attempt_count, blocked_by, blocked_at, expires_at, active)
  values (v_target, pg_catalog.left(v_reason, 240), 1, v_admin, now(), v_expires, true)
  on conflict (email) do update set
    reason = excluded.reason,
    blocked_by = excluded.blocked_by,
    blocked_at = now(),
    expires_at = excluded.expires_at,
    active = true;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin, 'admin', 'EMAIL_BLOCKED', 'blocked_emails', v_target, jsonb_build_object('reason', v_reason, 'expiresAt', v_expires));

  insert into public.security_alerts (severity, category, actor_email, actor_role, target_type, target_id, summary)
  values ('high', 'email_auto_blocked', v_target, 'unauthorized', 'blocked_emails', v_target, 'Email manually blocked by admin: ' || v_target);

  return jsonb_build_object('ok', true, 'message', 'Blocked ' || v_target || '.');
end;
$$;

revoke all on function public.admin_block_email(text, text, integer) from public, anon;
grant execute on function public.admin_block_email(text, text, integer) to authenticated, service_role;

create or replace function public.admin_unblock_email(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_target text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  update public.blocked_emails set active = false where email = v_target;
  delete from public.organizer_login_attempts where email = v_target;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_admin, 'admin', 'EMAIL_UNBLOCKED', 'blocked_emails', v_target, '{}'::jsonb);

  return jsonb_build_object('ok', true, 'message', 'Unblocked ' || v_target || '.');
end;
$$;

revoke all on function public.admin_unblock_email(text) from public, anon;
grant execute on function public.admin_unblock_email(text) to authenticated, service_role;

notify pgrst, 'reload schema';
