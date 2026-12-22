-- ============================================================================
-- Migration 017: Comprehensive Security Remediation (Staging-Ready, Additive)
-- ============================================================================
-- IMPORTANT:
--   - Do NOT apply directly to production before verifying on an isolated
--     STAGING Supabase project with supabase/tests/verify_security_and_rls.sql.
--   - This migration does NOT modify storage.buckets or storage.objects.
--     Bucket privacy, file-size limits, and MIME allowlists are configured in
--     migrations 001/002 and Supabase Storage Dashboard (verified separately).
--
-- Controls added / hardened (idempotent, non-destructive):
-- 1. Immutable public.audit_logs protection: BEFORE UPDATE/DELETE (row-level)
--    AND BEFORE TRUNCATE (statement-level) triggers.
--    Note: table owners, superusers, or roles able to disable triggers or set
--    session_replication_role = replica can still bypass trigger protection.
-- 2. Score bounds CHECK constraints matched to the live judging_rubrics total
--    (4 active criteria x 25 max_score x weight 1 = 100 max). Added NOT VALID
--    first, pre-checked against existing rows, then VALIDATED only if clean.
-- 3. Persistent server-side rate limiter (public.security_rate_limits +
--    public.consume_rate_limit) using SHA-256 collision-resistant bucket keys,
--    atomic INSERT ... ON CONFLICT upsert, bounded expired-row cleanup, RLS ON,
--    zero direct Data API access (service_role / internal SECURITY DEFINER only).
-- 4. Privacy-minimized, rate-limited public.get_public_pass(p_query):
--      * Exact Pass ID lookup ONLY (blocks unauthenticated email/name probing).
--      * Omits raw members array, member_details, leader_name, leader_email,
--        leader_phone, and leader_designation (returns member_count only).
--      * Keeps personal participant data behind authenticated leader/staff RPCs.
--      * Enforces persistent per-IP, per-Pass-ID, and global rate limits via
--        public.consume_rate_limit().
-- 5. All SECURITY DEFINER functions pin search_path = pg_catalog, public, pg_temp,
--    schema-qualify application tables and pg_catalog helpers, and revoke PUBLIC
--    EXECUTE explicitly.
-- ============================================================================

-- 1. Immutable audit_logs (append-only for application/API roles)
-- Limitation: database owners, superusers, and roles capable of disabling
-- triggers or changing session_replication_role can still bypass triggers.
-- Ship logs to external WORM storage if stronger compliance guarantees are needed.
create or replace function public.prevent_audit_log_mutation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  raise exception 'IMMUTABLE_AUDIT_LOG: audit_logs records cannot be modified, deleted, or truncated.'
    using errcode = '42501';
end;
$$;

revoke execute on function public.prevent_audit_log_mutation() from public, anon, authenticated;

drop trigger if exists trg_immutable_audit_logs on public.audit_logs;
create trigger trg_immutable_audit_logs
  before update or delete on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

drop trigger if exists trg_immutable_audit_logs_truncate on public.audit_logs;
create trigger trg_immutable_audit_logs_truncate
  before truncate on public.audit_logs
  for each statement execute function public.prevent_audit_log_mutation();

-- 2. Score bounds constraints matched to actual judging_rubrics (4 x 25 = 100 max)
-- Legacy rows are checked before VALIDATE CONSTRAINT so migrations fail safely
-- with a clear notice instead of silently skipping validation or crashing mid-DDL.
do $$
declare
  v_rubric_max numeric := 100;
  v_bad_multi integer := 0;
  v_bad_single integer := 0;
begin
  select pg_catalog.coalesce(sum(r.max_score * r.weight), 100)
    into v_rubric_max
    from public.judging_rubrics r
    where r.active = true;

  if v_rubric_max <> 100 then
    raise notice 'NOTICE: Active judging_rubrics weighted sum is %, while constraints check 0..100. Adjust max ceiling before applying if custom weights exceed 100.', v_rubric_max;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'chk_multi_judge_total_score_bounds'
      and conrelid = 'public.multi_judge_scores'::regclass
  ) then
    alter table public.multi_judge_scores
      add constraint chk_multi_judge_total_score_bounds
      check (total_score >= 0 and total_score <= 100) not valid;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'chk_judge_scores_total_bounds'
      and conrelid = 'public.judge_scores'::regclass
  ) then
    alter table public.judge_scores
      add constraint chk_judge_scores_total_bounds
      check (total_score >= 0 and total_score <= 100) not valid;
  end if;

  select count(*) into v_bad_multi
    from public.multi_judge_scores
    where total_score < 0 or total_score > 100;
  if v_bad_multi = 0 then
    alter table public.multi_judge_scores validate constraint chk_multi_judge_total_score_bounds;
  else
    raise notice 'NOTICE: % legacy row(s) in public.multi_judge_scores fall outside 0..100; constraint left NOT VALID.', v_bad_multi;
  end if;

  select count(*) into v_bad_single
    from public.judge_scores
    where total_score < 0 or total_score > 100;
  if v_bad_single = 0 then
    alter table public.judge_scores validate constraint chk_judge_scores_total_bounds;
  else
    raise notice 'NOTICE: % legacy row(s) in public.judge_scores fall outside 0..100; constraint left NOT VALID.', v_bad_single;
  end if;
end $$;

-- 3. Persistent server-side rate-limit bucket table (service_role & internal RPCs only)
create table if not exists public.security_rate_limits (
  bucket_key text primary key check (bucket_key ~ '^[a-z0-9_]+:[0-9a-f]{64}$'),
  hits integer not null default 1 check (hits >= 0),
  window_start timestamptz not null default pg_catalog.now(),
  expires_at timestamptz not null default (pg_catalog.now() + interval '15 minutes')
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
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_raw text := pg_catalog.left(pg_catalog.btrim(coalesce(p_bucket_key, '')), 256);
  v_prefix text;
  v_key text;
  v_max integer := greatest(1, least(coalesce(p_max_hits, 10), 10000));
  v_win integer := greatest(10, least(coalesce(p_window_seconds, 60), 86400));
  v_now timestamptz := pg_catalog.now();
  v_row public.security_rate_limits%rowtype;
begin
  if v_raw = '' then
    return pg_catalog.jsonb_build_object('allowed', false, 'hits', 0, 'remaining', 0);
  end if;

  -- Preserve only a sanitized short namespace prefix; SHA-256 hash the full input
  -- so raw IPs/Pass IDs are never stored and collisions/key-length attacks are prevented.
  v_prefix := pg_catalog.left(
    pg_catalog.regexp_replace(
      pg_catalog.lower(coalesce(nullif(pg_catalog.split_part(v_raw, ':', 1), ''), 'rl')),
      '[^a-z0-9_]',
      '_',
      'g'
    ),
    24
  );
  v_key := v_prefix || ':' || pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_raw, 'UTF8')),
    'hex'
  );

  -- Atomic upsert guarantees exact hit counts under concurrent requests (PK row lock)
  insert into public.security_rate_limits as rl (bucket_key, hits, window_start, expires_at)
  values (v_key, 1, v_now, v_now + pg_catalog.make_interval(secs => v_win))
  on conflict (bucket_key) do update
    set hits = case
          when rl.expires_at <= v_now then 1
          else rl.hits + 1
        end,
        window_start = case
          when rl.expires_at <= v_now then v_now
          else rl.window_start
        end,
        expires_at = case
          when rl.expires_at <= v_now then v_now + pg_catalog.make_interval(secs => v_win)
          else rl.expires_at
        end
  returning * into v_row;

  -- Bounded opportunistic cleanup (never holds long locks on large bursts)
  if pg_catalog.random() < 0.02 then
    delete from public.security_rate_limits
    where bucket_key in (
      select s.bucket_key
      from public.security_rate_limits s
      where s.expires_at < v_now - interval '5 minutes'
      order by s.expires_at asc
      limit 500
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'allowed', v_row.hits <= v_max,
    'hits', v_row.hits,
    'remaining', greatest(0, v_max - v_row.hits),
    'resetAt', v_row.expires_at
  );
end;
$$;

revoke execute on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

-- 4. Privacy-minimized, persistently rate-limited public Pass ID lookup
-- Note: Must be VOLATILE (not STABLE) because it writes to security_rate_limits
-- via public.consume_rate_limit(). Raw members, emails, phones, names, txn IDs,
-- and documents are NEVER returned to unauthenticated callers.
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
  -- Read forwarded client IP best-effort from PostgREST request headers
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

  -- Global safety ceiling (high enough for 500 legitimate venue check-ins/min)
  v_global_limit := public.consume_rate_limit('pass_global:all', 1000, 60);
  if coalesce((v_global_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'message', 'Pass lookup is temporarily busy. Please wait a minute and try again.'
    );
  end if;

  if v_ip <> '' then
    v_ip_limit := public.consume_rate_limit('pass_ip:' || v_ip, 60, 60);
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

  -- Minimum public digital pass payload only (NO raw members, NO names/emails/phones/txn IDs)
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

-- 5. Confirm existing ownership & privilege expectations notice:
-- In Supabase migrations, functions are owned by the migration runner role
-- (typically postgres). Confirm after staging apply via:
--   SELECT proname, pg_get_userbyid(proowner), prosecdef, proconfig
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public'
--     AND proname IN ('prevent_audit_log_mutation','consume_rate_limit','get_public_pass');

notify pgrst, 'reload schema';
