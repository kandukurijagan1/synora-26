-- ============================================================================
-- Migration 023: Ultra-Low Data Footprint & Campus Wi-Fi Rate-Limit Tuning
-- ============================================================================
-- Additive, idempotent migration (run in Supabase SQL Editor).
--   1. Clears redundant inline Base64 blobs from public.teams whenever the
--      file already exists in private Supabase Storage (*_url is populated),
--      cutting Postgres table/TOAST size dramatically.
--   2. Tunes get_public_pass() rate limits for shared venue/campus Wi-Fi NAT
--      (pass_ip: 60 -> 600/min, pass_global: 1000 -> 3000/min) while keeping
--      strict per-Pass-ID throttling (pass_q: 15/min) and exact-ID minimization.
--   3. Adds staff-only public.get_teams_compact_summary() RPC (~120 bytes JSON)
--      for instant KPI totals without transferring full team rows.
-- ============================================================================

-- 1. Strip redundant inline Base64 blobs once Storage URLs exist
update public.teams
set payment_screenshot_base64 = null
where payment_screenshot_base64 is not null
  and nullif(pg_catalog.btrim(coalesce(payment_screenshot_url, '')), '') is not null;

update public.teams
set college_id_card_base64 = null
where college_id_card_base64 is not null
  and nullif(pg_catalog.btrim(coalesce(college_id_card_url, '')), '') is not null;

-- 2. Campus-Wi-Fi friendly, privacy-minimized public Pass ID lookup
create or replace function public.get_public_pass(p_query text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_raw text := pg_catalog.btrim(coalesce(p_query, ''));
  v_upper text := pg_catalog.upper(v_raw);
  v_headers jsonb := '{}'::jsonb;
  v_ip text := '';
  v_ip_limit jsonb;
  v_q_limit jsonb;
  v_global_limit jsonb;
  v_team record;
  v_member_count integer := 0;
begin
  begin
    v_headers := coalesce(pg_catalog.current_setting('request.headers', true), '{}')::jsonb;
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  v_ip := pg_catalog.btrim(
    pg_catalog.split_part(
      coalesce(v_headers ->> 'cf-connecting-ip', v_headers ->> 'x-forwarded-for', ''),
      ',',
      1
    )
  );

  -- Global safety ceiling tuned for 500+ venue attendees (3,000 lookups/min)
  v_global_limit := public.consume_rate_limit('pass_global:all', 3000, 60);
  if coalesce((v_global_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'message', 'Pass lookup is temporarily busy. Please wait a minute and try again.'
    );
  end if;

  -- Campus Wi-Fi / NAT friendly per-IP limit (600 lookups/min per shared IP)
  if v_ip <> '' then
    v_ip_limit := public.consume_rate_limit('pass_ip:' || v_ip, 600, 60);
    if coalesce((v_ip_limit ->> 'allowed')::boolean, false) is not true then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'RATE_LIMITED',
        'message', 'Too many pass lookups from this network. Please wait a minute and try again.'
      );
    end if;
  end if;

  -- Accept exact Pass ID format ONLY (blocks email/name probing via public RPC)
  if v_upper !~ '^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$' and v_upper !~ '^SYN-[A-Z0-9-]{3,20}$' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PASS_ID',
      'message', 'Enter your exact Pass ID (e.g. SYN26-XXXX-XXXX). Sign in with Google to look up your team by email.'
    );
  end if;

  -- Strict per-Pass-ID limit prevents brute-force/hammering of any single ticket
  v_q_limit := public.consume_rate_limit('pass_q:' || v_upper, 15, 60);
  if coalesce((v_q_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'message', 'Too many lookups for this Pass ID. Please wait a minute and try again.'
    );
  end if;

  select
    t.team_id,
    t.team_name,
    t.track,
    t.college,
    t.college_type,
    t.participant_category,
    t.members,
    t.checked_in,
    t.checkin_time,
    t.registered_at,
    t.certificate_status,
    t.problem_statement_locked
  into v_team
  from public.teams t
  where pg_catalog.upper(t.team_id) = v_upper
  order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
  limit 1;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Pass not found.');
  end if;

  v_member_count := 1 + case
    when pg_catalog.jsonb_typeof(v_team.members) = 'array'
      then pg_catalog.jsonb_array_length(v_team.members)
    else 0
  end;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'pass', pg_catalog.jsonb_build_object(
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'track', v_team.track,
      'college', v_team.college,
      'college_type', v_team.college_type,
      'participant_category', v_team.participant_category,
      'leader_name', 'Registered Team Leader',
      'leader_email', '',
      'leader_phone', '',
      'leader_designation', '',
      'members', '[]'::jsonb,
      'member_details', '[]'::jsonb,
      'member_count', v_member_count,
      'checked_in', coalesce(v_team.checked_in, false),
      'checkin_time', v_team.checkin_time,
      'registered_at', v_team.registered_at,
      'certificate_status', v_team.certificate_status,
      'problem_statement_locked', coalesce(v_team.problem_statement_locked, false),
      'is_public_minimized', true
    )
  );
end;
$$;

revoke execute on function public.get_public_pass(text) from public;
grant execute on function public.get_public_pass(text) to anon, authenticated, service_role;

-- 3. Ultra-compact (~120 bytes) staff KPI summary RPC
create or replace function public.get_teams_compact_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_res jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text, 'reception'::text, 'judge'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;

  select pg_catalog.jsonb_build_object(
    'ok', true,
    'totalTeams', pg_catalog.count(*)::integer,
    'totalDelegates', coalesce(sum(1 + case
      when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members)
      else 0
    end), 0)::integer,
    'checkedInTeams', pg_catalog.count(*) filter (where coalesce(t.checked_in, false) = true)::integer,
    'lockedPsTeams', pg_catalog.count(*) filter (where coalesce(t.problem_statement_locked, false) = true)::integer,
    'pendingPayments', pg_catalog.count(*) filter (
      where pg_catalog.lower(coalesce(t.college_type, 'external')) <> 'internal'
        and coalesce(t.payment_status, 'pending') = 'pending'
    )::integer,
    'verifiedPayments', pg_catalog.count(*) filter (
      where coalesce(t.payment_status, 'pending') = 'verified'
    )::integer
  )
  into v_res
  from public.teams t;

  return v_res;
end;
$$;

revoke execute on function public.get_teams_compact_summary() from public, anon;
grant execute on function public.get_teams_compact_summary() to authenticated, service_role;

analyze public.teams;
notify pgrst, 'reload schema';

-- Optional read-only storage check (run separately if desired):
-- select
--   pg_size_pretty(pg_total_relation_size('public.teams')) as total_size,
--   pg_size_pretty(pg_relation_size('public.teams')) as heap_size,
--   count(*) filter (where payment_screenshot_base64 is not null) as rows_with_receipt_b64,
--   count(*) filter (where college_id_card_base64 is not null) as rows_with_id_b64
-- from public.teams;
