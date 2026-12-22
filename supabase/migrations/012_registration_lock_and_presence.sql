-- ============================================================================
-- MIGRATION 012: SERVER-SIDE REGISTRATION LOCK & LIVE ACTIVE USERS PRESENCE
--
-- 1. Enforces event_config.registration_open = true directly inside Postgres
--    for non-staff INSERTs into public.teams (both BEFORE INSERT trigger for a
--    clear error message and updated RLS policy). Admins/coordinators/service
--    role retain manual insert capability.
--
-- 2. Adds zero-WebSocket live presence tracking (public.active_sessions) so
--    Admins can see which logged-in Google accounts are currently on the site
--    and which registration step they are on (especially Step 4: Payment)
--    before closing registrations.
--    - Direct table access is completely locked down by RLS.
--    - Authenticated users can only update/clear THEIR OWN row via RPC.
--    - Only Admins (role = 'admin') can read active sessions via RPC.
-- ============================================================================

alter table public.event_config
  add column if not exists registration_open boolean not null default true;

-- 1. Enforce registration_open on INSERT into public.teams
create or replace function public.enforce_registration_open()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_open boolean := true;
  v_is_staff boolean := false;
begin
  -- Allow server/service_role or SQL Editor migrations/seeds
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;

  v_is_staff := public.auth_has_role(array['admin', 'coordinator']);
  if v_is_staff then
    return new;
  end if;

  select coalesce(registration_open, true)
    into v_open
    from public.event_config
    where id = 'default';

  if not coalesce(v_open, true) then
    raise exception 'REGISTRATIONS_CLOSED: Registrations are officially closed by the organizer. No new submissions are accepted.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_registration_open on public.teams;
create trigger trg_enforce_registration_open
  before insert on public.teams
  for each row
  execute function public.enforce_registration_open();

drop policy if exists "Verified leader register pending team" on public.teams;
create policy "Verified leader register pending team"
on public.teams
for insert
to authenticated
with check (
  coalesce(checked_in, false) = false
  and coalesce(problem_statement_locked, false) = false
  and coalesce(certificate_status, 'pending') = 'pending'
  and submitted_at is null
  and lower(trim(coalesce(leader_email, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
  and (
    public.auth_has_role(array['admin', 'coordinator'])
    or coalesce((select registration_open from public.event_config where id = 'default'), true) = true
  )
);

-- 2. Live Active Users Presence Table (Zero WebSockets — safe for 500+ users)
create table if not exists public.active_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  current_view text not null default 'home',
  registration_step smallint check (registration_step is null or (registration_step between 1 and 5)),
  last_seen_at timestamptz not null default now()
);

create index if not exists idx_active_sessions_last_seen
  on public.active_sessions (last_seen_at desc);

alter table public.active_sessions enable row level security;

-- Lock down direct table access completely (RPC-only)
revoke all on table public.active_sessions from public, anon, authenticated;

-- Authenticated user heartbeat (reads identity strictly from auth.jwt() — no spoofing)
create or replace function public.heartbeat_active_session(
  p_current_view text default 'home',
  p_registration_step int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_name text := left(trim(coalesce(
    auth.jwt() -> 'user_metadata' ->> 'full_name',
    auth.jwt() -> 'user_metadata' ->> 'name',
    split_part(v_email, '@', 1)
  )), 80);
  v_view text := lower(trim(coalesce(p_current_view, 'home')));
  v_step smallint := null;
begin
  if v_uid is null or v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED');
  end if;

  if v_view not in ('home', 'register', 'team', 'pass', 'organizer', 'stage') then
    v_view := 'home';
  end if;

  if p_registration_step is not null and p_registration_step between 1 and 5 then
    v_step := p_registration_step::smallint;
  end if;

  insert into public.active_sessions (user_id, email, full_name, current_view, registration_step, last_seen_at)
  values (v_uid, v_email, v_name, v_view, v_step, now())
  on conflict (user_id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        current_view = excluded.current_view,
        registration_step = excluded.registration_step,
        last_seen_at = now();

  -- Opportunistic lightweight cleanup (avoids write storms under 500 concurrent users)
  if random() < 0.05 then
    delete from public.active_sessions
    where last_seen_at < now() - interval '20 minutes';
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.heartbeat_active_session(text, int) from public, anon;
grant execute on function public.heartbeat_active_session(text, int) to authenticated, service_role;

-- Clear caller's presence row on sign-out
create or replace function public.clear_my_active_session()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is not null then
    delete from public.active_sessions where user_id = v_uid;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.clear_my_active_session() from public, anon;
grant execute on function public.clear_my_active_session() to authenticated, service_role;

-- Admin-only live presence snapshot with team registration status join
create or replace function public.get_active_sessions(p_window_seconds int default 180)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_window int := greatest(30, least(coalesce(p_window_seconds, 180), 1800));
  v_sessions jsonb := '[]'::jsonb;
  v_summary jsonb := '{}'::jsonb;
begin
  if not public.auth_has_role(array['admin']) then
    raise exception 'UNAUTHORIZED: Only Admin can view active logged-in sessions.'
      using errcode = '42501';
  end if;

  with recent as (
    select
      s.user_id,
      s.email,
      s.full_name,
      s.current_view,
      s.registration_step,
      s.last_seen_at,
      greatest(0, floor(extract(epoch from (now() - s.last_seen_at)))::int) as seconds_ago,
      t.team_id,
      t.team_name,
      t.total_fee,
      t.txn_id,
      t.college_type,
      (t.team_id is not null) as is_registered
    from public.active_sessions s
    left join lateral (
      select tm.team_id, tm.team_name, tm.total_fee, tm.txn_id, tm.college_type
      from public.teams tm
      where lower(trim(coalesce(tm.leader_email, ''))) = lower(trim(s.email))
      order by tm.registered_at desc nulls last
      limit 1
    ) t on true
    where s.last_seen_at >= now() - make_interval(secs => v_window)
    order by
      -- Pin unregistered users on Step 4 (Payment) or Step 5 (Final Submit) at the top
      case
        when t.team_id is null and s.current_view = 'register' and coalesce(s.registration_step, 0) >= 4 then 0
        when t.team_id is null and s.current_view = 'register' then 1
        when t.team_id is null then 2
        else 3
      end asc,
      s.last_seen_at desc
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'userId', user_id,
      'email', email,
      'fullName', full_name,
      'currentView', current_view,
      'registrationStep', registration_step,
      'lastSeenAt', last_seen_at,
      'secondsAgo', seconds_ago,
      'isRegistered', is_registered,
      'teamId', team_id,
      'teamName', team_name,
      'totalFee', total_fee,
      'txnId', txn_id,
      'collegeType', college_type
    )), '[]'::jsonb),
    jsonb_build_object(
      'totalActive', count(*),
      'inRegistration', count(*) filter (where current_view = 'register' and not is_registered),
      'onPaymentStep', count(*) filter (where current_view = 'register' and not is_registered and coalesce(registration_step, 0) >= 4),
      'unregisteredActive', count(*) filter (where not is_registered),
      'alreadyRegistered', count(*) filter (where is_registered)
    )
  into v_sessions, v_summary
  from recent;

  return jsonb_build_object(
    'ok', true,
    'windowSeconds', v_window,
    'checkedAt', now(),
    'summary', v_summary,
    'sessions', v_sessions
  );
end;
$$;

revoke execute on function public.get_active_sessions(int) from public, anon;
grant execute on function public.get_active_sessions(int) to authenticated, service_role;

notify pgrst, 'reload schema';
