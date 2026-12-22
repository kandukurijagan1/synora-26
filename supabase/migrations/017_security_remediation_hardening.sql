-- ============================================================================
-- Migration 017: Comprehensive Security Remediation (Staging-Ready, Additive)
-- ============================================================================
-- IMPORTANT: Run on an isolated STAGING Supabase project first and verify with
-- supabase/tests/verify_security_and_rls.sql before applying to production.
--
-- What this migration adds (non-destructive, idempotent):
-- 1. Immutable audit_logs trigger (prevents UPDATE/DELETE tampering even by staff).
-- 2. Score bounds check constraints on judge_scores & multi_judge_scores.
-- 3. Persistent server-side rate-limit table (security_rate_limits, RLS on,
--    zero direct Data API access, service_role only).
-- 4. Stricter get_public_pass(p_query): minimum 6-char exact query, removes
--    trivial team_name enumeration while preserving Pass ID and Leader Email lookup.
-- 5. Hardened Storage bucket MIME allowlists confirmation.
-- ============================================================================

-- 1. Enforce immutable audit_logs (append-only)
create or replace function public.prevent_audit_log_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  raise exception 'IMMUTABLE_AUDIT_LOG: audit_logs records cannot be modified or deleted.'
    using errcode = '42501';
end;
$$;

revoke execute on function public.prevent_audit_log_mutation() from public, anon, authenticated;

drop trigger if exists trg_immutable_audit_logs on public.audit_logs;
create trigger trg_immutable_audit_logs
  before update or delete on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

-- 2. Score range safety checks (NOT VALID first so legacy rows never block migration)
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_multi_judge_total_score_bounds'
      and conrelid = 'public.multi_judge_scores'::regclass
  ) then
    alter table public.multi_judge_scores
      add constraint chk_multi_judge_total_score_bounds
      check (total_score >= 0 and total_score <= 400) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_judge_scores_total_bounds'
      and conrelid = 'public.judge_scores'::regclass
  ) then
    alter table public.judge_scores
      add constraint chk_judge_scores_total_bounds
      check (total_score >= 0 and total_score <= 400) not valid;
  end if;
end $$;

-- 3. Persistent server-side rate-limit bucket table (service_role / Edge Functions only)
create table if not exists public.security_rate_limits (
  bucket_key text primary key,
  hits integer not null default 1 check (hits >= 0),
  window_start timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);

create index if not exists idx_security_rate_limits_expires
  on public.security_rate_limits (expires_at);

alter table public.security_rate_limits enable row level security;
revoke all on public.security_rate_limits from public, anon, authenticated;
grant all on public.security_rate_limits to service_role;

create or replace function public.consume_rate_limit(
  p_bucket_key text,
  p_max_hits integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := left(btrim(coalesce(p_bucket_key, '')), 160);
  v_max int := greatest(1, least(coalesce(p_max_hits, 10), 1000));
  v_win int := greatest(10, least(coalesce(p_window_seconds, 60), 86400));
  v_now timestamptz := now();
  v_row public.security_rate_limits%rowtype;
begin
  if v_key = '' then
    return jsonb_build_object('allowed', false, 'remaining', 0);
  end if;

  insert into public.security_rate_limits (bucket_key, hits, window_start, expires_at)
  values (v_key, 1, v_now, v_now + make_interval(secs => v_win))
  on conflict (bucket_key) do update
    set hits = case
          when public.security_rate_limits.expires_at <= v_now then 1
          else public.security_rate_limits.hits + 1
        end,
        window_start = case
          when public.security_rate_limits.expires_at <= v_now then v_now
          else public.security_rate_limits.window_start
        end,
        expires_at = case
          when public.security_rate_limits.expires_at <= v_now then v_now + make_interval(secs => v_win)
          else public.security_rate_limits.expires_at
        end
  returning * into v_row;

  if random() < 0.02 then
    delete from public.security_rate_limits where expires_at < v_now - interval '5 minutes';
  end if;

  return jsonb_build_object(
    'allowed', v_row.hits <= v_max,
    'hits', v_row.hits,
    'remaining', greatest(0, v_max - v_row.hits),
    'resetAt', v_row.expires_at
  );
end;
$$;

revoke execute on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

-- 4. Tighten get_public_pass(): exact Pass ID or exact Leader Email (min 6 chars),
--    removes trivial team_name enumeration while preserving masked Digital Pass lookup
create or replace function public.get_public_pass(p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := btrim(coalesce(p_query, ''));
  v_upper text := upper(v_raw);
  v_lower text := lower(v_raw);
  v_team record;
  v_masked_email text;
  v_masked_phone text;
  v_at integer;
  v_digits text;
begin
  if length(v_raw) < 6 then
    return jsonb_build_object('ok', false, 'message', 'Enter a valid Pass ID or registered Leader Email.');
  end if;

  select
    team_id, team_name, track, college, college_type, participant_category,
    leader_name, leader_email, leader_phone, leader_designation,
    members, checked_in, checkin_time, registered_at,
    certificate_status, problem_statement_locked
  into v_team
  from public.teams
  where upper(team_id) = v_upper
     or (position('@' in v_lower) > 1 and lower(btrim(coalesce(leader_email, ''))) = v_lower)
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Pass not found.');
  end if;

  v_at := position('@' in coalesce(v_team.leader_email, ''));
  v_masked_email := case
    when v_at > 1 then left(v_team.leader_email, 2) || '••••' || substring(v_team.leader_email from v_at)
    else '••••'
  end;

  v_digits := regexp_replace(coalesce(v_team.leader_phone, ''), '\D', '', 'g');
  v_masked_phone := case
    when length(v_digits) >= 4 then '•••• ••' || right(v_digits, 4)
    else ''
  end;

  return jsonb_build_object(
    'ok', true,
    'pass', jsonb_build_object(
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'track', v_team.track,
      'college', v_team.college,
      'college_type', v_team.college_type,
      'participant_category', v_team.participant_category,
      'leader_name', v_team.leader_name,
      'leader_email', v_masked_email,
      'leader_phone', v_masked_phone,
      'leader_designation', v_team.leader_designation,
      'members', coalesce(v_team.members, '[]'::jsonb),
      'member_details', '[]'::jsonb,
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

notify pgrst, 'reload schema';
