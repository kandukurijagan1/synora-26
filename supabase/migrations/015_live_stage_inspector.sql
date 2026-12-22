-- ============================================================================
-- MIGRATION 015: PRIVACY-SAFE LIVE STAGE & PAGE INSPECTOR
-- Tracks exact page/section, registration sub-step, dwell time, device type,
-- and boolean progress checklist flags (NO keystrokes, NO screenshots, NO raw
-- unsubmitted text) so organizers can see where a user is stuck and guide them.
-- Still ZERO WebSockets & ZERO extra polling (piggybacked on heartbeat!).
-- ============================================================================

alter table public.active_sessions
  add column if not exists active_section text;

alter table public.active_sessions
  add column if not exists stage_meta jsonb not null default '{}'::jsonb;

alter table public.active_sessions
  add column if not exists stage_entered_at timestamptz not null default now();

drop function if exists public.heartbeat_active_session(text, int);

create or replace function public.heartbeat_active_session(
  p_current_view text default 'home',
  p_registration_step int default null,
  p_active_section text default null,
  p_stage_meta jsonb default null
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
  v_section text := nullif(left(regexp_replace(lower(trim(coalesce(p_active_section, ''))), '[^a-z0-9_-]', '', 'g'), 48), '');
  v_meta jsonb := '{}'::jsonb;
  v_is_registered boolean := false;
  v_is_staff boolean := false;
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

  -- Strictly bound stage_meta to compact JSON object (max 1024 bytes)
  if p_stage_meta is not null and jsonb_typeof(p_stage_meta) = 'object' and octet_length(p_stage_meta::text) <= 1024 then
    v_meta := p_stage_meta;
  end if;

  insert into public.active_sessions (
    user_id, email, full_name, current_view, registration_step,
    active_section, stage_meta, stage_entered_at, last_seen_at
  )
  values (
    v_uid, v_email, v_name, v_view, v_step,
    v_section, v_meta, now(), now()
  )
  on conflict (user_id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        current_view = excluded.current_view,
        registration_step = excluded.registration_step,
        active_section = excluded.active_section,
        stage_meta = excluded.stage_meta,
        -- Reset stage dwell timer ONLY when the user actually moved to a new view/step/section
        stage_entered_at = case
          when public.active_sessions.current_view is distinct from excluded.current_view
            or public.active_sessions.registration_step is distinct from excluded.registration_step
            or public.active_sessions.active_section is distinct from excluded.active_section
          then now()
          else public.active_sessions.stage_entered_at
        end,
        last_seen_at = now();

  select exists (
    select 1 from public.teams tm
    where lower(trim(coalesce(tm.leader_email, ''))) = v_email
  ) into v_is_registered;

  select exists (
    select 1 from public.organizer_access oa
    where lower(trim(coalesce(oa.email, ''))) = v_email
  ) or v_view = 'organizer' into v_is_staff;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'targetEmail', p.target_email,
    'targetAudience', p.target_audience,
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
      and (
        (p.target_audience = 'email' and lower(p.target_email) = v_email)
        or (p.target_audience = 'all' and p.target_email is null)
        or (p.target_audience = 'unregistered' and p.target_email is null and not v_is_registered and not v_is_staff)
        or (p.target_audience = 'payment_step' and p.target_email is null and not v_is_registered and not v_is_staff and v_view = 'register' and coalesce(v_step, 0) >= 4)
      )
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

revoke execute on function public.heartbeat_active_session(text, int, text, jsonb) from public, anon;
grant execute on function public.heartbeat_active_session(text, int, text, jsonb) to authenticated, service_role;

-- Update get_active_sessions (preserving fast Hash Left Join!) to include stage inspector fields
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
      s.active_section,
      s.stage_meta,
      s.stage_entered_at,
      greatest(0, floor(extract(epoch from (now() - coalesce(s.stage_entered_at, s.last_seen_at))))::int) as stage_seconds,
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
      'activeSection', active_section,
      'stageMeta', coalesce(stage_meta, '{}'::jsonb),
      'stageEnteredAt', stage_entered_at,
      'stageSeconds', stage_seconds,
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
