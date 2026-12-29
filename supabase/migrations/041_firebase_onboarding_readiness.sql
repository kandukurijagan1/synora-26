-- ============================================================================
-- Migration 041: Pre-Event Firebase Auth Onboarding & Readiness Tracking
-- ============================================================================
-- Additive, backwards-compatible, non-destructive migration (Postgres 15/16/17).
--
-- Purpose:
--   1. Allow registered Team Leaders to verify Google/Firebase authentication
--      and obtain their `role: 'authenticated'` claim DAYS BEFORE event day,
--      completely independently of `team_portal_enabled`, `checked_in`, and
--      problem statement selection controls.
--   2. Track server-verified per-team onboarding readiness (`completed`,
--      `pending`, `failed`) without letting unauthenticated or spoofed clients
--      mark arbitrary teams complete or fail.
--   3. Expose an admin/coordinator-only RPC `get_auth_onboarding_readiness()`
--      powering the Organizer Desk Auth Readiness dashboard.
--
-- Rollback: `supabase/rollbacks/041_rollback.sql`
-- ============================================================================

create table if not exists public.auth_onboarding_status (
  team_id text primary key references public.teams(team_id) on delete cascade,
  leader_email text not null,
  provider text not null default 'firebase'
    check (provider = any (array['firebase'::text, 'supabase'::text, 'cognito'::text])),
  auth_sub text,
  status text not null default 'pending'
    check (status = any (array['pending'::text, 'completed'::text, 'failed'::text])),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_error text,
  last_attempt_at timestamptz,
  onboarded_at timestamptz,
  updated_at timestamptz not null default pg_catalog.now()
);

create index if not exists idx_auth_onboarding_status_status
  on public.auth_onboarding_status (status, updated_at desc);

create index if not exists idx_auth_onboarding_status_email_norm
  on public.auth_onboarding_status (pg_catalog.lower(pg_catalog.btrim(leader_email)));

alter table public.auth_onboarding_status enable row level security;

-- Lock down direct REST access completely; access flows solely through audited RPCs
revoke all on table public.auth_onboarding_status from public, anon, authenticated;
grant all on table public.auth_onboarding_status to service_role;

-- ----------------------------------------------------------------------------
-- 1. Server-only writer invoked by `firebase-claim-role` Edge Function via
--    service_role after cryptographically verifying the caller's Firebase JWT.
--    Never regresses an already 'completed' team back to 'failed'.
-- ----------------------------------------------------------------------------
create or replace function public.record_auth_onboarding_server(
  p_email text,
  p_auth_sub text,
  p_provider text,
  p_status text,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_sub text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_auth_sub, '')), 128), '');
  v_provider text := case
    when pg_catalog.lower(pg_catalog.btrim(coalesce(p_provider, ''))) in ('firebase', 'supabase', 'cognito')
      then pg_catalog.lower(pg_catalog.btrim(p_provider))
    else 'firebase'
  end;
  v_status text := case
    when pg_catalog.lower(pg_catalog.btrim(coalesce(p_status, ''))) in ('completed', 'failed', 'pending')
      then pg_catalog.lower(pg_catalog.btrim(p_status))
    else 'pending'
  end;
  v_error text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_error, '')), 240), '');
  v_updated integer := 0;
begin
  if v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'updated', 0);
  end if;

  insert into public.auth_onboarding_status (
    team_id,
    leader_email,
    provider,
    auth_sub,
    status,
    attempt_count,
    last_error,
    last_attempt_at,
    onboarded_at,
    updated_at
  )
  select
    t.team_id,
    v_email,
    v_provider,
    v_sub,
    v_status,
    1,
    case when v_status = 'completed' then null else v_error end,
    pg_catalog.now(),
    case when v_status = 'completed' then pg_catalog.now() else null end,
    pg_catalog.now()
  from public.teams t
  where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  on conflict (team_id) do update set
    leader_email = excluded.leader_email,
    provider = case
      when auth_onboarding_status.status = 'completed' and excluded.status = 'failed'
        then auth_onboarding_status.provider
      else excluded.provider
    end,
    auth_sub = coalesce(excluded.auth_sub, auth_onboarding_status.auth_sub),
    status = case
      when auth_onboarding_status.status = 'completed' and excluded.status = 'failed'
        then 'completed'
      else excluded.status
    end,
    attempt_count = auth_onboarding_status.attempt_count + 1,
    last_error = case
      when excluded.status = 'completed' then null
      when auth_onboarding_status.status = 'completed' then null
      else excluded.last_error
    end,
    last_attempt_at = pg_catalog.now(),
    onboarded_at = case
      when excluded.status = 'completed'
        then coalesce(auth_onboarding_status.onboarded_at, pg_catalog.now())
      else auth_onboarding_status.onboarded_at
    end,
    updated_at = pg_catalog.now();

  get diagnostics v_updated = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'updated', v_updated);
end;
$$;

revoke execute on function public.record_auth_onboarding_server(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_auth_onboarding_server(text, text, text, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- 2. Authenticated Team Leader self-verification RPC (`#onboard`).
--    Works COMPLETELY INDEPENDENTLY of `team_portal_enabled`,
--    `project_submission_enabled`, `checked_in`, and problem statements.
--    Returns minimal non-sensitive team confirmation only.
-- ----------------------------------------------------------------------------
create or replace function public.confirm_my_auth_onboarding()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_raw_sub text := pg_catalog.btrim(coalesce(auth.jwt() ->> 'sub', ''));
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_iss text := coalesce(auth.jwt() ->> 'iss', '');
  v_provider text;
  v_team record;
  v_member_team record;
  v_onboarded_at timestamptz;
begin
  if v_uid is null or v_raw_sub = '' or v_email = '' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'UNAUTHENTICATED',
      'message', 'Please sign in with Google first.'
    );
  end if;

  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'EMAIL_NOT_VERIFIED',
      'message', 'A verified Google email address is required.'
    );
  end if;

  v_provider := case
    when v_iss like 'https://securetoken.google.com/%' then 'firebase'
    when v_iss like '%cognito-idp.%' then 'cognito'
    else 'supabase'
  end;

  select t.team_id, t.team_name, t.track, t.checked_in
  into v_team
  from public.teams t
  where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
  limit 1;

  if not found then
    select t.team_id, t.team_name
    into v_member_team
    from public.teams t
    where public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'TEAMMATE_NOT_ALLOWED',
        'provider', v_provider,
        'email', v_email,
        'teamId', v_member_team.team_id,
        'teamName', v_member_team.team_name,
        'message', 'Signed in as a team member of "' || v_member_team.team_name || '" (' || v_member_team.team_id || '). Only the registered Team Leader needs to complete pre-event login verification.'
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'provider', v_provider,
      'email', v_email,
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Google account used during registration.'
    );
  end if;

  insert into public.auth_onboarding_status (
    team_id,
    leader_email,
    provider,
    auth_sub,
    status,
    attempt_count,
    last_error,
    last_attempt_at,
    onboarded_at,
    updated_at
  )
  select
    t.team_id,
    v_email,
    v_provider,
    pg_catalog.left(v_raw_sub, 128),
    'completed',
    1,
    null,
    pg_catalog.now(),
    pg_catalog.now(),
    pg_catalog.now()
  from public.teams t
  where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  on conflict (team_id) do update set
    leader_email = excluded.leader_email,
    provider = excluded.provider,
    auth_sub = excluded.auth_sub,
    status = 'completed',
    attempt_count = auth_onboarding_status.attempt_count + 1,
    last_error = null,
    last_attempt_at = pg_catalog.now(),
    onboarded_at = coalesce(auth_onboarding_status.onboarded_at, pg_catalog.now()),
    updated_at = pg_catalog.now();

  select os.onboarded_at into v_onboarded_at
  from public.auth_onboarding_status os
  where os.team_id = v_team.team_id;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'status', 'completed',
    'provider', v_provider,
    'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'rawSub', v_raw_sub, 'email', v_email),
    'team', pg_catalog.jsonb_build_object(
      'teamId', v_team.team_id,
      'teamName', v_team.team_name,
      'track', coalesce(v_team.track, ''),
      'checkedIn', coalesce(v_team.checked_in, false),
      'onboardedAt', v_onboarded_at
    ),
    'message', 'Your Team Leader Google login is verified and ready for event day!'
  );
end;
$$;

revoke execute on function public.confirm_my_auth_onboarding() from public, anon;
grant execute on function public.confirm_my_auth_onboarding() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Admin/Coordinator Auth Readiness Dashboard RPC
-- ----------------------------------------------------------------------------
create or replace function public.get_auth_onboarding_readiness(
  p_status text default 'all',
  p_search text default '',
  p_limit integer default 200,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_status_filter text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_status, 'all')));
  v_search text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_search, '')));
  v_limit integer := greatest(1, least(500, coalesce(p_limit, 200)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total_teams integer := 0;
  v_completed integer := 0;
  v_failed integer := 0;
  v_pending integer := 0;
  v_fb_completed integer := 0;
  v_checked_in integer := 0;
  v_total_filtered integer := 0;
  v_ps_count integer := 0;
  v_ps_active_slots integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'FORBIDDEN',
      'message', 'Organizer admin or coordinator access required.'
    );
  end if;

  select
    pg_catalog.count(*)::int,
    pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'completed')::int,
    pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'failed')::int,
    pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'pending')::int,
    pg_catalog.count(*) filter (where os.status = 'completed' and os.provider = 'firebase')::int,
    pg_catalog.count(*) filter (where coalesce(t.checked_in, false) = true)::int
  into
    v_total_teams,
    v_completed,
    v_failed,
    v_pending,
    v_fb_completed,
    v_checked_in
  from public.teams t
  left join public.auth_onboarding_status os on os.team_id = t.team_id;

  select
    pg_catalog.count(*) filter (where ps.active = true)::int,
    coalesce(pg_catalog.sum(ps.max_teams) filter (where ps.active = true), 0)::int
  into v_ps_count, v_ps_active_slots
  from public.problem_statements ps;

  with filtered as (
    select
      t.team_id,
      t.team_name,
      t.leader_name,
      pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) as leader_email,
      coalesce(t.checked_in, false) as checked_in,
      coalesce(os.status, 'pending') as status,
      os.provider,
      coalesce(os.attempt_count, 0) as attempt_count,
      os.last_error,
      os.last_attempt_at,
      os.onboarded_at,
      os.updated_at
    from public.teams t
    left join public.auth_onboarding_status os on os.team_id = t.team_id
    where (
      v_status_filter = 'all'
      or coalesce(os.status, 'pending') = v_status_filter
    )
    and (
      v_search = ''
      or pg_catalog.lower(t.team_id) like '%' || v_search || '%'
      or pg_catalog.lower(coalesce(t.team_name, '')) like '%' || v_search || '%'
      or pg_catalog.lower(coalesce(t.leader_name, '')) like '%' || v_search || '%'
      or pg_catalog.lower(coalesce(t.leader_email, '')) like '%' || v_search || '%'
    )
  )
  select
    (select pg_catalog.count(*)::int from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'teamId', f.team_id,
          'teamName', f.team_name,
          'leaderName', f.leader_name,
          'leaderEmail', f.leader_email,
          'checkedIn', f.checked_in,
          'status', f.status,
          'provider', f.provider,
          'attemptCount', f.attempt_count,
          'lastError', f.last_error,
          'lastAttemptAt', f.last_attempt_at,
          'onboardedAt', f.onboarded_at
        )
        order by
          case f.status when 'failed' then 0 when 'pending' then 1 else 2 end asc,
          coalesce(f.last_attempt_at, f.updated_at) desc nulls last,
          f.team_id asc
      )
      from (
        select * from filtered
        order by
          case status when 'failed' then 0 when 'pending' then 1 else 2 end asc,
          coalesce(last_attempt_at, updated_at) desc nulls last,
          team_id asc
        limit v_limit
        offset v_offset
      ) f
    ), '[]'::jsonb)
  into v_total_filtered, v_items;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'checkedAt', pg_catalog.now(),
    'summary', pg_catalog.jsonb_build_object(
      'totalTeams', v_total_teams,
      'completedCount', v_completed,
      'pendingCount', v_pending,
      'failedCount', v_failed,
      'firebaseCompletedCount', v_fb_completed,
      'checkedInCount', v_checked_in,
      'completionRatePct', case
        when v_total_teams > 0 then pg_catalog.round((v_completed::numeric / v_total_teams::numeric) * 100, 1)
        else 0
      end
    ),
    'problemStatements', pg_catalog.jsonb_build_object(
      'activeCount', v_ps_count,
      'activeSlots', v_ps_active_slots
    ),
    'totalFiltered', v_total_filtered,
    'teams', v_items
  );
end;
$$;

revoke execute on function public.get_auth_onboarding_readiness(text, text, integer, integer) from public, anon;
grant execute on function public.get_auth_onboarding_readiness(text, text, integer, integer) to authenticated, service_role;

notify pgrst, 'reload schema';
