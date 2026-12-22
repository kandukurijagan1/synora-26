-- ============================================================================
-- MIGRATION 014: AUDIENCE-TARGETED LIVE MESSAGING
-- Supports sending ONE message row to:
--   - 'email'        : one specific individual user (target_email)
--   - 'unregistered' : ALL signed-in non-staff users who haven't registered yet
--   - 'payment_step' : ONLY unregistered non-staff users on Step 4/5
--   - 'all'          : everyone currently signed in
-- Zero extra round-trips — still piggybacked on heartbeat_active_session!
-- ============================================================================

alter table public.user_pings
  add column if not exists target_audience text not null default 'all'
    check (target_audience in ('all', 'unregistered', 'payment_step', 'email'));

update public.user_pings
set target_audience = 'email'
where target_email is not null
  and target_audience = 'all';

create index if not exists idx_user_pings_audience_exp
  on public.user_pings (target_audience, expires_at desc)
  where target_email is null;

-- Drop old 5-arg overload so PostgREST resolves cleanly without ambiguity
drop function if exists public.send_user_ping(text, text, text, text, int);

create or replace function public.send_user_ping(
  p_target_email text default null,
  p_title text default 'Notice from Organizers',
  p_message text default '',
  p_level text default 'warning',
  p_ttl_minutes int default 15,
  p_target_audience text default null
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
  v_audience text := lower(trim(coalesce(p_target_audience, '')));
  v_row public.user_pings%rowtype;
begin
  if not public.auth_has_role(array['admin']) then
    raise exception 'UNAUTHORIZED: Only Admin can send live messages.'
      using errcode = '42501';
  end if;

  if v_msg = '' then
    return jsonb_build_object('ok', false, 'message', 'Message cannot be empty.');
  end if;

  if v_level not in ('info', 'warning', 'urgent') then
    v_level := 'warning';
  end if;

  if v_target is not null then
    v_audience := 'email';
  elsif v_audience not in ('all', 'unregistered', 'payment_step') then
    v_audience := 'all';
  end if;

  insert into public.user_pings (target_email, target_audience, title, message, level, created_by, expires_at)
  values (v_target, v_audience, v_title, v_msg, v_level, v_actor, now() + make_interval(mins => v_ttl))
  returning * into v_row;

  if random() < 0.25 then
    delete from public.user_pings where expires_at < now() - interval '2 hours';
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'targetEmail', v_row.target_email,
    'targetAudience', v_row.target_audience,
    'expiresAt', v_row.expires_at
  );
end;
$$;

revoke execute on function public.send_user_ping(text, text, text, text, int, text) from public, anon;
grant execute on function public.send_user_ping(text, text, text, text, int, text) to authenticated, service_role;

-- Update heartbeat_active_session to evaluate target_audience server-side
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

  insert into public.active_sessions (user_id, email, full_name, current_view, registration_step, last_seen_at)
  values (v_uid, v_email, v_name, v_view, v_step, now())
  on conflict (user_id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        current_view = excluded.current_view,
        registration_step = excluded.registration_step,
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

revoke execute on function public.heartbeat_active_session(text, int) from public, anon;
grant execute on function public.heartbeat_active_session(text, int) to authenticated, service_role;

notify pgrst, 'reload schema';
