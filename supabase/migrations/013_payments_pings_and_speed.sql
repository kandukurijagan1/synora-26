-- ============================================================================
-- MIGRATION 013:
--   1. Duplicate-UTR Hard Lock + Admin Payment Verification Workflow
--   2. Targeted Admin-to-User Live Pings & Closing Countdown Broadcasts
--      (Piggybacked onto heartbeat_active_session — ZERO extra polling!)
--   3. High-Speed Postgres Indexes for 500+ Concurrent Users on Free Tier
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PAYMENT VERIFICATION COLUMNS & DUPLICATE-UTR HARD LOCK
-- ----------------------------------------------------------------------------
alter table public.teams
  add column if not exists payment_status text not null default 'pending'
    check (payment_status in ('pending', 'verified', 'rejected'));

alter table public.teams
  add column if not exists payment_note text;

alter table public.teams
  add column if not exists payment_verified_by text;

alter table public.teams
  add column if not exists payment_verified_at timestamptz;

-- Internal SIMATS delegates pay ₹0; mark existing internal rows verified
update public.teams
set payment_status = 'verified'
where college_type = 'internal'
  and payment_status = 'pending';

-- Normalized UTR helper (strips spaces/dashes/symbols, uppercases)
create or replace function public.normalize_utr(p_txn_id text)
returns text
language sql
immutable
as $$
  select upper(regexp_replace(trim(coalesce(p_txn_id, '')), '[^A-Za-z0-9]', '', 'g'));
$$;

-- Trigger blocks duplicate UTRs on new INSERTs or changed txn_id on UPDATEs
-- (Preserves legacy test rows cleanly while enforcing uniqueness going forward.)
create or replace function public.prevent_duplicate_utr()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_norm text;
  v_conflict boolean := false;
begin
  -- Only enforce for external paid teams that are not rejected
  if coalesce(new.college_type, 'external') = 'internal'
     or coalesce(new.payment_status, 'pending') = 'rejected' then
    return new;
  end if;

  v_norm := public.normalize_utr(new.txn_id);
  if length(v_norm) < 6 then
    return new;
  end if;

  -- On UPDATE, skip if normalized txn_id & active status didn't change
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
      and public.normalize_utr(t.txn_id) = v_norm
  ) into v_conflict;

  if v_conflict then
    raise exception 'DUPLICATE_UTR: This UPI Transaction / UTR ID has already been submitted by another team. Please enter your own unique transaction ID.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_prevent_duplicate_utr on public.teams;
create trigger trg_prevent_duplicate_utr
  before insert or update of txn_id, college_type, payment_status on public.teams
  for each row
  execute function public.prevent_duplicate_utr();

-- Fast non-leaking UTR availability pre-check (for Step 4 instant feedback)
create or replace function public.check_utr_available(p_txn_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_norm text := public.normalize_utr(p_txn_id);
  v_exists boolean := false;
begin
  if length(v_norm) < 6 then
    return jsonb_build_object('available', false, 'reason', 'Enter a valid UTR / Transaction ID (at least 6 characters).');
  end if;

  select exists (
    select 1
    from public.teams t
    where coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and public.normalize_utr(t.txn_id) = v_norm
  ) into v_exists;

  if v_exists then
    return jsonb_build_object(
      'available', false,
      'reason', 'This UPI Transaction / UTR ID is already used by another team. Please double-check your payment receipt.'
    );
  end if;

  return jsonb_build_object('available', true);
end;
$$;

revoke execute on function public.check_utr_available(text) from public;
grant execute on function public.check_utr_available(text) to anon, authenticated, service_role;

-- Admin / Coordinator / Verifier payment verification RPC
create or replace function public.set_team_payment_status(
  p_team_id text,
  p_status text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_clean_status text := lower(trim(coalesce(p_status, '')));
  v_clean_note text := nullif(left(trim(coalesce(p_note, '')), 240), '');
  v_updated public.teams%rowtype;
begin
  if not public.auth_has_role(array['admin', 'verifier', 'coordinator']) then
    raise exception 'UNAUTHORIZED: Only authorized staff can verify or reject payments.'
      using errcode = '42501';
  end if;

  if v_clean_status not in ('pending', 'verified', 'rejected') then
    return jsonb_build_object('ok', false, 'message', 'Invalid payment status.');
  end if;

  update public.teams
  set payment_status = v_clean_status,
      payment_note = v_clean_note,
      payment_verified_by = case when v_clean_status = 'pending' then null else v_actor end,
      payment_verified_at = case when v_clean_status = 'pending' then null else now() end
  where upper(team_id) = upper(trim(coalesce(p_team_id, '')))
  returning * into v_updated;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  -- Optional best-effort audit trail
  begin
    insert into public.audit_logs (actor_email, action, target_type, target_id, details)
    values (
      v_actor,
      'PAYMENT_' || upper(v_clean_status),
      'team',
      v_updated.team_id,
      jsonb_build_object('note', v_clean_note, 'txn_id', v_updated.txn_id)
    );
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'ok', true,
    'teamId', v_updated.team_id,
    'paymentStatus', v_updated.payment_status,
    'paymentNote', v_updated.payment_note,
    'paymentVerifiedBy', v_updated.payment_verified_by,
    'paymentVerifiedAt', v_updated.payment_verified_at
  );
end;
$$;

revoke execute on function public.set_team_payment_status(text, text, text) from public, anon;
grant execute on function public.set_team_payment_status(text, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. TARGETED LIVE PINGS & CLOSING COUNTDOWN BROADCASTS
-- ----------------------------------------------------------------------------
create table if not exists public.user_pings (
  id uuid primary key default gen_random_uuid(),
  target_email text,
  title text not null,
  message text not null,
  level text not null default 'warning' check (level in ('info', 'warning', 'urgent')),
  created_by text not null,
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  created_at timestamptz not null default now()
);

create table if not exists public.user_ping_dismissals (
  ping_id uuid not null references public.user_pings(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  dismissed_at timestamptz not null default now(),
  primary key (ping_id, user_id)
);

alter table public.user_pings enable row level security;
alter table public.user_ping_dismissals enable row level security;
revoke all on table public.user_pings from public, anon, authenticated;
revoke all on table public.user_ping_dismissals from public, anon, authenticated;

-- Admin sends either a targeted ping (specific email) or broadcast (null/empty email)
create or replace function public.send_user_ping(
  p_target_email text default null,
  p_title text default 'Notice from Organizers',
  p_message text default '',
  p_level text default 'warning',
  p_ttl_minutes int default 15
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_target text := nullif(lower(trim(coalesce(p_target_email, ''))), '');
  v_title text := left(trim(coalesce(p_title, 'Notice from Organizers')), 80);
  v_msg text := left(trim(coalesce(p_message, '')), 400);
  v_level text := lower(trim(coalesce(p_level, 'warning')));
  v_ttl int := greatest(1, least(coalesce(p_ttl_minutes, 15), 120));
  v_row public.user_pings%rowtype;
begin
  if not public.auth_has_role(array['admin']) then
    raise exception 'UNAUTHORIZED: Only Admin can send live pings.'
      using errcode = '42501';
  end if;

  if v_msg = '' then
    return jsonb_build_object('ok', false, 'message', 'Message cannot be empty.');
  end if;

  if v_level not in ('info', 'warning', 'urgent') then
    v_level := 'warning';
  end if;

  insert into public.user_pings (target_email, title, message, level, created_by, expires_at)
  values (v_target, v_title, v_msg, v_level, v_actor, now() + make_interval(mins => v_ttl))
  returning * into v_row;

  -- Lightweight opportunistic cleanup
  if random() < 0.25 then
    delete from public.user_pings where expires_at < now() - interval '2 hours';
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'targetEmail', v_row.target_email,
    'expiresAt', v_row.expires_at
  );
end;
$$;

revoke execute on function public.send_user_ping(text, text, text, text, int) from public, anon;
grant execute on function public.send_user_ping(text, text, text, text, int) to authenticated, service_role;

-- Authenticated user dismisses a ping permanently for their account
create or replace function public.dismiss_user_ping(p_ping_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return jsonb_build_object('ok', false);
  end if;

  insert into public.user_ping_dismissals (ping_id, user_id)
  values (p_ping_id, v_uid)
  on conflict (ping_id, user_id) do nothing;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.dismiss_user_ping(uuid) from public, anon;
grant execute on function public.dismiss_user_ping(uuid) to authenticated, service_role;

-- Upgrade heartbeat_active_session to ALSO return active undismissed pings
-- (Piggybacking saves an entire round-trip per user under 500 concurrent users!)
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
  v_pings jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'pings', '[]'::jsonb);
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'targetEmail', p.target_email,
    'title', p.title,
    'message', p.message,
    'level', p.level,
    'expiresAt', p.expires_at,
    'createdAt', p.created_at
  ) order by p.created_at desc), '[]'::jsonb)
  into v_pings
  from (
    select p.*
    from public.user_pings p
    where p.expires_at > now()
      and (p.target_email is null or lower(p.target_email) = v_email)
      and not exists (
        select 1
        from public.user_ping_dismissals d
        where d.ping_id = p.id and d.user_id = v_uid
      )
    order by p.created_at desc
    limit 3
  ) p;

  if random() < 0.05 then
    delete from public.active_sessions
    where last_seen_at < now() - interval '20 minutes';
  end if;

  return jsonb_build_object('ok', true, 'pings', v_pings);
end;
$$;

revoke execute on function public.heartbeat_active_session(text, int) from public, anon;
grant execute on function public.heartbeat_active_session(text, int) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. HIGH-SPEED POSTGRES INDEXES FOR 500+ CONCURRENT USERS
-- ----------------------------------------------------------------------------
create index if not exists idx_teams_norm_txn_id
  on public.teams (public.normalize_utr(txn_id))
  where coalesce(college_type, 'external') <> 'internal'
    and coalesce(payment_status, 'pending') <> 'rejected'
    and txn_id is not null;

create index if not exists idx_teams_registered_at_desc
  on public.teams (registered_at desc nulls last);

create index if not exists idx_teams_payment_status
  on public.teams (payment_status);

create index if not exists idx_teams_member_details_gin
  on public.teams using gin (member_details jsonb_path_ops);

create index if not exists idx_user_pings_target_exp
  on public.user_pings (lower(target_email), expires_at desc)
  where target_email is not null;

create index if not exists idx_user_pings_broadcast_exp
  on public.user_pings (expires_at desc)
  where target_email is null;

analyze public.teams;
analyze public.active_sessions;
analyze public.user_pings;

-- Optimize get_active_sessions: replace 600x lateral seq scans with 1 hash join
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

  with latest_teams as (
    select distinct on (lower(trim(coalesce(tm.leader_email, ''))))
      lower(trim(coalesce(tm.leader_email, ''))) as norm_email,
      tm.team_id,
      tm.team_name,
      tm.total_fee,
      tm.txn_id,
      tm.college_type
    from public.teams tm
    where tm.leader_email is not null
    order by lower(trim(coalesce(tm.leader_email, ''))), tm.registered_at desc nulls last
  ),
  recent as (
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
    left join latest_teams t
      on t.norm_email = lower(trim(s.email))
    where s.last_seen_at >= now() - make_interval(secs => v_window)
    order by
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
