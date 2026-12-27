-- ============================================================================
-- Migration 030: Production Scalability — Durable Sync Queue, O(1) Gate
--                Counters, Idempotency Keys, Index Alignment & Lock Reduction
-- ============================================================================
-- Additive, idempotent, non-destructive migration for Postgres 15/16/17.
-- Target: 300+ genuinely concurrent active users (500 safety margin).
--
-- What this migration adds / fixes:
--   1. public.registration_sync_queue — durable DB-backed background queue for
--      non-blocking Google Sheets / Drive / confirmation email backup sync.
--      Metadata-only payload (ZERO Base64 blobs, ZERO passwords/hashes).
--      Includes FOR UPDATE SKIP LOCKED claim, stale-job reclaim, exponential
--      backoff with jitter, permanent vs transient classification, staff stats
--      RPC, and admin requeue RPC.
--   2. public.teams.idempotency_key — partial unique index preventing duplicate
--      registrations across retries, double-clicks, and dropped responses.
--      (NOTE: Do NOT add a unique index on lower(btrim(leader_email)) yet
--       while legacy test rows share a single email; see commented DDL below.)
--   3. public.registration_counters — O(1) atomic team/delegate counter table
--      maintained via trigger so get_registration_gate_status() and
--      enforce_registration_open() stop full-scanning public.teams.
--   4. Refactored enforce_registration_open() — performs cheap validation,
--      rate limiting, per-leader advisory lock, and duplicate-leader check
--      BEFORE taking event_config FOR NO KEY UPDATE, cutting global lock hold
--      time sharply while preserving 100% atomic cap/deadline/open enforcement.
--      Removes redundant is_registration_currently_open() call from the teams
--      INSERT RLS policy (the BEFORE INSERT trigger always enforces it).
--   5. Expression-index alignment & concurrent UTR race fix:
--        * prevent_duplicate_utr(), check_utr_available(), and
--          update_my_registered_team() split OR into two index-friendly EXISTS
--          clauses without coalesce() wrapping normalize_utr(), plus
--          per-UTR pg_advisory_xact_lock() to close cross-column UTR races.
--        * storage.objects "Authenticated upload submissions" policy aligned to
--          lower(btrim(coalesce(t.leader_email, ''))) for idx_teams_leader_email_norm.
--        * lock_team_problem_statement_google() uses PK team_id and bare
--          problem_statement_locked = true / problem_statement_code = v_ps.code.
--        * get_problem_statement_usage() uses bare problem_statement_locked = true.
--   6. Hot-row contention fixes:
--        * consume_rate_limit() bounded cleanup uses FOR UPDATE SKIP LOCKED.
--        * get_public_pass() shards global ceiling across 8 buckets (8x less
--          single-row lock contention) and checks PK team_id = v_upper first.
--        * heartbeat_active_session() skips no-op UPDATEs within 30s when view
--          and metadata are unchanged, and bounds cleanup with SKIP LOCKED.
--        * sync_judge_scores_from_multi() takes per-team advisory lock so
--          concurrent judge saves cannot overwrite judge_scores with stale avg.
--        * submit_team_feedback() removes redundant pre-INSERT EXISTS check.
--   7. Index hygiene: adds idx_email_log_status_created and
--      idx_audit_logs_action_created; drops redundant idx_teams_member_details_gin,
--      idx_multi_judge_team, and idx_user_pings_broadcast_exp.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Durable Background Queue for Google Sheets / Email Backup Sync
-- ----------------------------------------------------------------------------
create table if not exists public.registration_sync_queue (
  id uuid primary key default gen_random_uuid(),
  team_id text not null unique references public.teams(team_id) on delete cascade,
  job_type text not null default 'registration_mirror'
    check (job_type in ('registration_mirror')),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'succeeded', 'failed_retryable', 'dead_letter')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 50),
  next_retry_at timestamptz not null default pg_catalog.now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  last_error_class text
    check (last_error_class is null or last_error_class in ('transient', 'permanent', 'rate_limited', 'timeout')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  completed_at timestamptz
);

create index if not exists idx_reg_sync_queue_claim
  on public.registration_sync_queue (next_retry_at asc, created_at asc)
  where status in ('pending', 'failed_retryable');

create index if not exists idx_reg_sync_queue_stale
  on public.registration_sync_queue (locked_at asc)
  where status = 'processing';

create index if not exists idx_reg_sync_queue_status_updated
  on public.registration_sync_queue (status, updated_at desc);

alter table public.registration_sync_queue enable row level security;
revoke all on public.registration_sync_queue from public, anon, authenticated;
grant all on public.registration_sync_queue to service_role;

-- Enqueue metadata-only backup sync automatically inside the teams INSERT txn
-- (never blocks registration on Google Apps Script availability or quotas).
create or replace function public.enqueue_registration_sync_on_insert()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_payload jsonb;
begin
  v_payload := pg_catalog.jsonb_build_object(
    'teamId', new.team_id,
    'teamName', coalesce(new.team_name, ''),
    'track', coalesce(new.track, ''),
    'college', coalesce(new.college, ''),
    'collegeType', coalesce(new.college_type, 'external'),
    'participantCategory', coalesce(new.participant_category, 'student'),
    'leaderName', coalesce(new.leader_name, ''),
    'leaderEmail', coalesce(new.leader_email, ''),
    'leaderPhone', coalesce(new.leader_phone, ''),
    'leaderDesignation', coalesce(new.leader_designation, ''),
    'members', case when pg_catalog.jsonb_typeof(new.members) = 'array' then new.members else '[]'::jsonb end,
    'memberDetails', case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then new.member_details else '[]'::jsonb end,
    'totalFee', coalesce(new.total_fee, 0),
    'txnId', coalesce(new.txn_id, ''),
    'internalRegNo', coalesce(new.internal_reg_no, ''),
    'paymentScreenshotUrl', coalesce(new.payment_screenshot_url, ''),
    'collegeIdCardUrl', coalesce(new.college_id_card_url, ''),
    'collegeIdCardName', coalesce(new.college_id_card_name, ''),
    'registeredAt', coalesce(new.registered_at, pg_catalog.now())
  );

  insert into public.registration_sync_queue (team_id, job_type, status, payload)
  values (new.team_id, 'registration_mirror', 'pending', v_payload)
  on conflict (team_id) do nothing;

  return new;
end;
$$;

revoke all on function public.enqueue_registration_sync_on_insert() from public, anon, authenticated;

drop trigger if exists trg_enqueue_registration_sync on public.teams;
create trigger trg_enqueue_registration_sync
  after insert on public.teams
  for each row
  execute function public.enqueue_registration_sync_on_insert();

-- Claim due jobs safely across concurrent workers (SKIP LOCKED + stale reclaim)
create or replace function public.claim_registration_sync_jobs(
  p_limit integer default 10,
  p_worker_id text default 'sync-worker'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 50));
  v_worker text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_worker_id), ''), 'sync-worker'), 64);
  v_now timestamptz := pg_catalog.now();
  v_jobs jsonb := '[]'::jsonb;
begin
  -- Reclaim crashed/timed-out workers older than 5 minutes
  update public.registration_sync_queue
  set
    status = case when attempts >= max_attempts then 'dead_letter' else 'failed_retryable' end,
    locked_at = null,
    locked_by = null,
    last_error = coalesce(last_error, 'Worker lock expired after 5 minutes; reclaimed.'),
    last_error_class = coalesce(last_error_class, 'timeout'),
    next_retry_at = v_now + interval '30 seconds',
    updated_at = v_now
  where status = 'processing'
    and locked_at < v_now - interval '5 minutes';

  with picked as (
    select q.id
    from public.registration_sync_queue q
    where q.status in ('pending', 'failed_retryable')
      and q.next_retry_at <= v_now
      and q.attempts < q.max_attempts
    order by q.next_retry_at asc, q.created_at asc
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.registration_sync_queue q
    set
      status = 'processing',
      attempts = q.attempts + 1,
      locked_at = v_now,
      locked_by = v_worker,
      updated_at = v_now
    from picked p
    where q.id = p.id
    returning q.*
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', c.id,
        'teamId', c.team_id,
        'jobType', c.job_type,
        'attempts', c.attempts,
        'maxAttempts', c.max_attempts,
        'payload', c.payload,
        'createdAt', c.created_at
      )
      order by c.created_at asc
    ),
    '[]'::jsonb
  )
  into v_jobs
  from claimed c;

  return v_jobs;
end;
$$;

revoke execute on function public.claim_registration_sync_jobs(integer, text) from public, anon, authenticated;
grant execute on function public.claim_registration_sync_jobs(integer, text) to service_role;

-- Complete a claimed job with exponential backoff + jitter on retryable failure
create or replace function public.complete_registration_sync_job(
  p_job_id uuid,
  p_ok boolean,
  p_error text default null,
  p_error_class text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_row public.registration_sync_queue%rowtype;
  v_class text := case
    when p_error_class in ('transient', 'permanent', 'rate_limited', 'timeout') then p_error_class
    else 'transient'
  end;
  v_base_sec numeric;
  v_jitter_sec numeric;
  v_next_status text;
  v_next_retry timestamptz;
begin
  select * into v_row
  from public.registration_sync_queue
  where id = p_job_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  if coalesce(p_ok, false) then
    update public.registration_sync_queue
    set
      status = 'succeeded',
      locked_at = null,
      locked_by = null,
      last_error = null,
      last_error_class = null,
      completed_at = v_now,
      updated_at = v_now
    where id = p_job_id;
    return pg_catalog.jsonb_build_object('ok', true, 'status', 'succeeded');
  end if;

  if v_class = 'permanent' or v_row.attempts >= v_row.max_attempts then
    v_next_status := 'dead_letter';
    v_next_retry := v_row.next_retry_at;
  else
    v_next_status := 'failed_retryable';
    v_base_sec := least(3600, 15 * power(2, least(greatest(v_row.attempts - 1, 0), 8)));
    if v_class = 'rate_limited' then
      v_base_sec := greatest(v_base_sec, 60);
    end if;
    v_jitter_sec := pg_catalog.random() * least(30, v_base_sec * 0.25);
    v_next_retry := v_now + pg_catalog.make_interval(secs => (v_base_sec + v_jitter_sec));
  end if;

  update public.registration_sync_queue
  set
    status = v_next_status,
    locked_at = null,
    locked_by = null,
    last_error = pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_error), ''), 'Sync failed'), 500),
    last_error_class = v_class,
    next_retry_at = v_next_retry,
    updated_at = v_now
  where id = p_job_id;

  return pg_catalog.jsonb_build_object('ok', true, 'status', v_next_status, 'nextRetryAt', v_next_retry);
end;
$$;

revoke execute on function public.complete_registration_sync_job(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.complete_registration_sync_job(uuid, boolean, text, text) to service_role;

-- Staff-only monitoring summary (zero participant PII)
create or replace function public.get_registration_sync_queue_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_counts jsonb;
  v_oldest_sec integer := 0;
  v_recent jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;

  select pg_catalog.jsonb_build_object(
    'pending', pg_catalog.count(*) filter (where status = 'pending')::integer,
    'processing', pg_catalog.count(*) filter (where status = 'processing')::integer,
    'succeeded', pg_catalog.count(*) filter (where status = 'succeeded')::integer,
    'failedRetryable', pg_catalog.count(*) filter (where status = 'failed_retryable')::integer,
    'deadLetter', pg_catalog.count(*) filter (where status = 'dead_letter')::integer,
    'total', pg_catalog.count(*)::integer
  ),
  coalesce(
    extract(epoch from (pg_catalog.now() - min(created_at) filter (where status in ('pending', 'failed_retryable', 'processing'))))::integer,
    0
  )
  into v_counts, v_oldest_sec
  from public.registration_sync_queue;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'teamId', f.team_id,
        'status', f.status,
        'attempts', f.attempts,
        'maxAttempts', f.max_attempts,
        'lastErrorClass', f.last_error_class,
        'lastError', f.last_error,
        'nextRetryAt', f.next_retry_at,
        'updatedAt', f.updated_at
      )
      order by f.updated_at desc
    ),
    '[]'::jsonb
  )
  into v_recent
  from (
    select team_id, status, attempts, max_attempts, last_error_class, last_error, next_retry_at, updated_at
    from public.registration_sync_queue
    where status in ('failed_retryable', 'dead_letter')
    order by updated_at desc
    limit 10
  ) f;

  return v_counts || pg_catalog.jsonb_build_object(
    'ok', true,
    'oldestPendingAgeSec', greatest(0, v_oldest_sec),
    'recentFailures', v_recent
  );
end;
$$;

revoke execute on function public.get_registration_sync_queue_stats() from public, anon;
grant execute on function public.get_registration_sync_queue_stats() to authenticated, service_role;

-- Admin-only manual retry trigger for failed/dead-letter jobs (or backfill)
create or replace function public.requeue_failed_sync_jobs(p_team_ids text[] default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_requeued integer := 0;
  v_now timestamptz := pg_catalog.now();
  v_ids text[];
begin
  if not public.auth_has_role(array['admin'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin role required.');
  end if;

  if p_team_ids is not null and pg_catalog.array_length(p_team_ids, 1) > 0 then
    select pg_catalog.array_agg(distinct pg_catalog.upper(pg_catalog.btrim(x)))
    into v_ids
    from unnest(p_team_ids) as x
    where pg_catalog.btrim(coalesce(x, '')) <> '';

    update public.registration_sync_queue
    set
      status = 'pending',
      attempts = 0,
      locked_at = null,
      locked_by = null,
      next_retry_at = v_now,
      last_error = null,
      last_error_class = null,
      updated_at = v_now
    where team_id = any(v_ids)
      and status in ('failed_retryable', 'dead_letter');
    get diagnostics v_requeued = row_count;
  else
    update public.registration_sync_queue
    set
      status = 'pending',
      attempts = 0,
      locked_at = null,
      locked_by = null,
      next_retry_at = v_now,
      last_error = null,
      last_error_class = null,
      updated_at = v_now
    where status in ('failed_retryable', 'dead_letter');
    get diagnostics v_requeued = row_count;
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'requeued', v_requeued);
end;
$$;

revoke execute on function public.requeue_failed_sync_jobs(text[]) from public, anon;
grant execute on function public.requeue_failed_sync_jobs(text[]) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Idempotency Key on public.teams (safe duplicate-retry guard)
-- ----------------------------------------------------------------------------
alter table public.teams
  add column if not exists idempotency_key text;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'chk_teams_idempotency_key_len'
      and conrelid = 'public.teams'::regclass
  ) then
    alter table public.teams
      add constraint chk_teams_idempotency_key_len
      check (
        idempotency_key is null
        or (
          pg_catalog.length(idempotency_key) between 12 and 128
          and idempotency_key ~ '^[A-Za-z0-9._:-]+$'
        )
      );
  end if;
end $$;

create unique index if not exists idx_teams_idempotency_key_unique
  on public.teams (idempotency_key)
  where idempotency_key is not null;

-- POST-TEST-DATA-CLEANUP OPTIONAL CONSTRAINT (DO NOT RUN while legacy test
-- rows share leader_email; run manually after deleting duplicate test rows):
-- create unique index concurrently if not exists idx_teams_leader_email_unique
--   on public.teams (pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))))
--   where leader_email is not null and pg_catalog.btrim(leader_email) <> '';

-- ----------------------------------------------------------------------------
-- 3. O(1) Registration Counters + Fast Gate Status RPC
-- ----------------------------------------------------------------------------
create table if not exists public.registration_counters (
  id text primary key check (id = 'default'),
  total_teams integer not null default 0 check (total_teams >= 0),
  total_delegates integer not null default 0 check (total_delegates >= 0),
  updated_at timestamptz not null default pg_catalog.now()
);

alter table public.registration_counters enable row level security;
revoke all on public.registration_counters from public, anon, authenticated;
grant all on public.registration_counters to service_role;

insert into public.registration_counters (id, total_teams, total_delegates, updated_at)
select
  'default',
  pg_catalog.count(*)::integer,
  coalesce(sum(1 + greatest(
    case when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members) else 0 end,
    case when pg_catalog.jsonb_typeof(t.member_details) = 'array' then pg_catalog.jsonb_array_length(t.member_details) else 0 end
  )), 0)::integer,
  pg_catalog.now()
from public.teams t
on conflict (id) do update set
  total_teams = excluded.total_teams,
  total_delegates = excluded.total_delegates,
  updated_at = excluded.updated_at;

create or replace function public.maintain_registration_counters()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_del integer := 0;
  v_new_del integer := 0;
  v_team_delta integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_del := 1 + greatest(
      case when pg_catalog.jsonb_typeof(old.members) = 'array' then pg_catalog.jsonb_array_length(old.members) else 0 end,
      case when pg_catalog.jsonb_typeof(old.member_details) = 'array' then pg_catalog.jsonb_array_length(old.member_details) else 0 end
    );
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_del := 1 + greatest(
      case when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members) else 0 end,
      case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details) else 0 end
    );
  end if;

  if tg_op = 'INSERT' then
    v_team_delta := 1;
  elsif tg_op = 'DELETE' then
    v_team_delta := -1;
  elsif v_old_del = v_new_del then
    return null;
  end if;

  insert into public.registration_counters (id, total_teams, total_delegates, updated_at)
  values ('default', greatest(0, v_team_delta), greatest(0, v_new_del - v_old_del), pg_catalog.now())
  on conflict (id) do update set
    total_teams = greatest(0, public.registration_counters.total_teams + v_team_delta),
    total_delegates = greatest(0, public.registration_counters.total_delegates + (v_new_del - v_old_del)),
    updated_at = pg_catalog.now();

  return null;
end;
$$;

revoke all on function public.maintain_registration_counters() from public, anon, authenticated;

drop trigger if exists trg_maintain_registration_counters on public.teams;
create trigger trg_maintain_registration_counters
  after insert or delete or update of members, member_details on public.teams
  for each row
  execute function public.maintain_registration_counters();

create or replace function public.get_registration_gate_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cfg record;
  v_now timestamptz := pg_catalog.now();
  v_current_teams integer := 0;
  v_current_delegates integer := 0;
  v_reason text := 'OPEN';
  v_open boolean := true;
  v_default_msg text := '';
begin
  select
    ec.registration_open,
    ec.registration_opens_at,
    ec.registration_closes_at,
    ec.max_teams,
    ec.max_delegates,
    coalesce(ec.registration_lock_mode, 'normal') as lock_mode,
    nullif(pg_catalog.btrim(coalesce(ec.registration_closed_message, '')), '') as custom_msg
  into v_cfg
  from public.event_config ec
  where ec.id = 'default'
  limit 1;

  if not found or v_cfg.registration_open is null then
    return pg_catalog.jsonb_build_object(
      'open', false,
      'reason', 'CONFIG_MISSING',
      'lockMode', 'emergency_lock',
      'opensAt', null,
      'closesAt', null,
      'maxTeams', null,
      'currentTeams', 0,
      'teamsRemaining', 0,
      'maxDelegates', null,
      'currentDelegates', 0,
      'seatsRemaining', 0,
      'message', 'Registrations are temporarily unavailable while configuration is verified.',
      'serverTime', v_now
    );
  end if;

  -- O(1) counter read instead of full-table scan on public.teams
  select rc.total_teams, rc.total_delegates
  into v_current_teams, v_current_delegates
  from public.registration_counters rc
  where rc.id = 'default';

  if not found then
    select
      pg_catalog.count(*)::integer,
      coalesce(sum(1 + greatest(
        case when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members) else 0 end,
        case when pg_catalog.jsonb_typeof(t.member_details) = 'array' then pg_catalog.jsonb_array_length(t.member_details) else 0 end
      )), 0)::integer
    into v_current_teams, v_current_delegates
    from public.teams t;
  end if;

  if v_cfg.lock_mode = 'emergency_lock' then
    v_open := false;
    v_reason := 'EMERGENCY_LOCK';
    v_default_msg := 'Registrations are under an immediate organizer lock. No new submissions are accepted.';
  elsif v_cfg.registration_open = false then
    v_open := false;
    v_reason := 'MANUALLY_CLOSED';
    v_default_msg := 'Registrations are officially closed by the organizer. No new submissions are accepted.';
  elsif v_cfg.registration_opens_at is not null and v_now < v_cfg.registration_opens_at then
    v_open := false;
    v_reason := 'NOT_YET_OPEN';
    v_default_msg := 'Registrations have not opened yet. Please check back at the scheduled opening time.';
  elsif v_cfg.registration_closes_at is not null and v_now >= v_cfg.registration_closes_at then
    v_open := false;
    v_reason := 'DEADLINE_PASSED';
    v_default_msg := 'The registration deadline has passed. No new submissions are accepted.';
  elsif v_cfg.max_teams is not null and v_current_teams >= v_cfg.max_teams then
    v_open := false;
    v_reason := 'TEAM_CAP_REACHED';
    v_default_msg := 'Maximum team capacity has been reached and registrations are now closed.';
  elsif v_cfg.max_delegates is not null and v_current_delegates >= v_cfg.max_delegates then
    v_open := false;
    v_reason := 'SEAT_CAP_REACHED';
    v_default_msg := 'Maximum venue delegate capacity has been reached and registrations are now closed.';
  end if;

  return pg_catalog.jsonb_build_object(
    'open', v_open,
    'reason', v_reason,
    'lockMode', v_cfg.lock_mode,
    'opensAt', v_cfg.registration_opens_at,
    'closesAt', v_cfg.registration_closes_at,
    'maxTeams', v_cfg.max_teams,
    'currentTeams', v_current_teams,
    'teamsRemaining', case
      when v_cfg.max_teams is null then null
      else greatest(0, v_cfg.max_teams - v_current_teams)
    end,
    'maxDelegates', v_cfg.max_delegates,
    'currentDelegates', v_current_delegates,
    'seatsRemaining', case
      when v_cfg.max_delegates is null then null
      else greatest(0, v_cfg.max_delegates - v_current_delegates)
    end,
    'message', case
      when v_open then 'Registrations are open.'
      else coalesce(v_cfg.custom_msg, v_default_msg)
    end,
    'serverTime', v_now
  );
end;
$$;

revoke execute on function public.get_registration_gate_status() from public;
grant execute on function public.get_registration_gate_status() to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Minimize Global Lock Hold Time in enforce_registration_open()
-- ----------------------------------------------------------------------------
create or replace function public.enforce_registration_open()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_role text := coalesce(auth.role(), '');
  v_uid uuid := auth.uid();
  v_jwt_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_admin boolean := false;
  v_is_coordinator boolean := false;
  v_cfg record;
  v_now timestamptz := pg_catalog.now();
  v_current_teams integer := 0;
  v_current_delegates integer := 0;
  v_new_codelegates integer := 0;
  v_new_headcount integer := 1;
  v_reason text := 'OPEN';
  v_msg text := '';
  v_rl jsonb;
  v_unit_fee numeric := 0;
  v_min_fee numeric := 0;
  v_leader_email_norm text := pg_catalog.lower(pg_catalog.btrim(coalesce(new.leader_email, '')));
  v_dup_leader boolean := false;
begin
  if v_role = 'service_role'
     or (v_role = '' and current_user in ('postgres', 'supabase_admin')) then
    return new;
  end if;

  if v_uid is null or v_jwt_email = '' then
    raise exception 'UNAUTHENTICATED: Verified Google sign-in is required to register.'
      using errcode = '42501';
  end if;

  -- Perform lock-free validation BEFORE taking event_config FOR NO KEY UPDATE
  v_new_codelegates := greatest(
    case when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members) else 0 end,
    case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details) else 0 end
  );
  if v_new_codelegates > 3 then
    raise exception 'INVALID_TEAM_SIZE: A team may have at most 4 delegates (1 leader + 3 co-delegates).'
      using errcode = '22023';
  end if;
  v_new_headcount := 1 + v_new_codelegates;

  v_is_admin := public.auth_has_role(array['admin'::text]);
  v_is_coordinator := public.auth_has_role(array['coordinator'::text]);

  if not v_is_admin and not v_is_coordinator then
    if v_leader_email_norm = '' or v_leader_email_norm <> v_jwt_email then
      raise exception 'LEADER_EMAIL_MISMATCH: Team Leader email must match your verified Google account.'
        using errcode = '42501';
    end if;

    if coalesce(pg_catalog.upper(pg_catalog.btrim(new.team_id)), '') !~ '^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$' then
      raise exception 'INVALID_TEAM_ID: Invalid registration Pass ID format.'
        using errcode = '22023';
    end if;
    new.team_id := pg_catalog.upper(pg_catalog.btrim(new.team_id));

    if pg_catalog.lower(coalesce(new.college_type, 'external')) <> 'internal'
       and pg_catalog.length(public.normalize_utr(coalesce(new.txn_id, ''))) < 6 then
      raise exception 'INVALID_UTR: Valid UPI Transaction / UTR ID (min 6 characters) is required for external registrations.'
        using errcode = '22023';
    end if;

    if pg_catalog.to_regprocedure('public.consume_rate_limit(text,integer,integer)') is not null then
      v_rl := public.consume_rate_limit('reg_uid:' || v_uid::text, 5, 300);
      if coalesce((v_rl ->> 'allowed')::boolean, false) is not true then
        raise exception 'RATE_LIMITED: Too many registration attempts from this account. Please wait a few minutes and try again.'
          using errcode = '42501';
      end if;
    end if;

    -- Per-leader advisory lock prevents double-submit race with zero cross-team contention
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('leader_reg_' || v_leader_email_norm));

    select exists (
      select 1
      from public.teams t
      where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_leader_email_norm
    ) into v_dup_leader;

    if v_dup_leader then
      raise exception 'DUPLICATE_LEADER: A team is already registered with this Google account.'
        using errcode = '23505';
    end if;
  end if;

  -- Short critical section: serialize gate & capacity check against O(1) counters
  select
    ec.registration_open,
    ec.registration_opens_at,
    ec.registration_closes_at,
    ec.max_teams,
    ec.max_delegates,
    coalesce(ec.registration_lock_mode, 'normal') as lock_mode,
    coalesce(ec.student_fee, 200) as student_fee,
    coalesce(ec.faculty_fee, 500) as faculty_fee,
    nullif(pg_catalog.btrim(coalesce(ec.registration_closed_message, '')), '') as custom_msg
  into v_cfg
  from public.event_config ec
  where ec.id = 'default'
  for no key update;

  if not found or v_cfg.registration_open is null then
    raise exception 'REGISTRATIONS_CLOSED:CONFIG_MISSING: Registrations are temporarily unavailable while configuration is verified.'
      using errcode = '42501';
  end if;

  if v_cfg.lock_mode = 'emergency_lock' then
    v_reason := 'EMERGENCY_LOCK';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations are under an immediate organizer lock. No new submissions are accepted.');
  elsif v_cfg.registration_open = false then
    v_reason := 'MANUALLY_CLOSED';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations are officially closed by the organizer. No new submissions are accepted.');
  elsif v_cfg.registration_opens_at is not null and v_now < v_cfg.registration_opens_at then
    v_reason := 'NOT_YET_OPEN';
    v_msg := coalesce(v_cfg.custom_msg, 'Registrations have not opened yet.');
  elsif v_cfg.registration_closes_at is not null and v_now >= v_cfg.registration_closes_at then
    v_reason := 'DEADLINE_PASSED';
    v_msg := coalesce(v_cfg.custom_msg, 'The registration deadline has passed. No new submissions are accepted.');
  end if;

  if v_reason = 'OPEN' and (v_cfg.max_teams is not null or v_cfg.max_delegates is not null) then
    select rc.total_teams, rc.total_delegates
    into v_current_teams, v_current_delegates
    from public.registration_counters rc
    where rc.id = 'default';

    if not found then
      select
        pg_catalog.count(*)::integer,
        coalesce(sum(1 + greatest(
          case when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members) else 0 end,
          case when pg_catalog.jsonb_typeof(t.member_details) = 'array' then pg_catalog.jsonb_array_length(t.member_details) else 0 end
        )), 0)::integer
      into v_current_teams, v_current_delegates
      from public.teams t;
    end if;

    if v_cfg.max_teams is not null and v_current_teams >= v_cfg.max_teams then
      v_reason := 'TEAM_CAP_REACHED';
      v_msg := coalesce(v_cfg.custom_msg, 'Maximum team capacity has been reached and registrations are now closed.');
    elsif v_cfg.max_delegates is not null and (v_current_delegates + v_new_headcount) > v_cfg.max_delegates then
      v_reason := 'SEAT_CAP_REACHED';
      v_msg := coalesce(
        v_cfg.custom_msg,
        'Not enough venue seats remain for a team of ' || v_new_headcount::text || ' delegate(s).'
      );
    end if;
  end if;

  if v_is_admin then
    if v_reason <> 'OPEN' and pg_catalog.to_regclass('public.audit_logs') is not null then
      insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
      values (
        v_jwt_email,
        'admin',
        case when v_reason = 'EMERGENCY_LOCK' then 'REGISTRATION_EMERGENCY_OVERRIDE' else 'REGISTRATION_STAFF_OVERRIDE' end,
        'team',
        coalesce(new.team_id, 'UNKNOWN'),
        pg_catalog.jsonb_build_object(
          'reason', v_reason,
          'leader_email', v_leader_email_norm,
          'headcount', v_new_headcount
        )
      );
    end if;
    return new;
  end if;

  if v_is_coordinator then
    if v_reason <> 'OPEN' then
      raise exception 'REGISTRATIONS_CLOSED:%: %', v_reason, v_msg
        using errcode = '42501';
    end if;
    return new;
  end if;

  if v_reason <> 'OPEN' then
    raise exception 'REGISTRATIONS_CLOSED:%: %', v_reason, v_msg
      using errcode = '42501';
  end if;

  -- Force safe initial workflow columns regardless of browser payload
  new.leader_email := v_jwt_email;
  new.checked_in := false;
  new.checkin_time := null;
  new.verified_by := null;
  new.problem_statement := null;
  new.problem_statement_code := null;
  new.problem_statement_locked := false;
  new.problem_statement_locked_at := null;
  new.certificate_status := 'pending';
  new.certificate_emailed_at := null;
  new.submitted_at := null;
  new.submission_repo_url := null;
  new.submission_demo_url := null;
  new.submission_deck_url := null;
  new.submission_summary := null;
  new.submission_tech_stack := null;
  new.submission_edit_unlocked := false;
  new.registration_edit_unlocked := false;
  new.addon_fee_amount := 0;
  new.addon_txn_id := null;
  new.addon_payment_screenshot_url := null;
  if new.payment_screenshot_url is not null
     and (new.payment_screenshot_url like '%..%' or new.payment_screenshot_url !~ ('^receipts/' || new.team_id || '/[A-Za-z0-9._-]+$')) then
    new.payment_screenshot_url := null;
  end if;
  if new.college_id_card_url is not null
     and (new.college_id_card_url like '%..%' or new.college_id_card_url !~ ('^id-cards/' || new.team_id || '/[A-Za-z0-9._-]+$')) then
    new.college_id_card_url := null;
  end if;

  if pg_catalog.lower(coalesce(new.college_type, 'external')) = 'internal' then
    new.college_type := 'internal';
    new.total_fee := 0;
    new.payment_status := 'pending';
  else
    new.college_type := 'external';
    v_unit_fee := case
      when pg_catalog.lower(coalesce(new.participant_category, 'student')) = 'faculty'
        then greatest(0, v_cfg.faculty_fee)
      else greatest(0, v_cfg.student_fee)
    end;
    v_min_fee := v_unit_fee * v_new_headcount;
    if coalesce(new.total_fee, 0) < v_min_fee then
      raise exception 'INVALID_FEE: Expected registration fee of at least Rs % for % delegate(s).', v_min_fee, v_new_headcount
        using errcode = '22023';
    end if;
    new.payment_status := 'pending';
  end if;

  return new;
end;
$$;

revoke execute on function public.enforce_registration_open() from public, anon, authenticated;

-- Drop redundant gate check from INSERT RLS policy (trg_enforce_registration_open
-- always executes atomically for every non-service_role INSERT including coordinator).
drop policy if exists "Authorized staff or verified leader insert team" on public.teams;
create policy "Authorized staff or verified leader insert team"
  on public.teams
  for insert
  to authenticated
  with check (
    public.auth_has_role(array['admin'::text])
    or public.auth_has_role(array['coordinator'::text])
    or (
      coalesce(checked_in, false) = false
      and coalesce(problem_statement_locked, false) = false
      and coalesce(certificate_status, 'pending'::text) = 'pending'::text
      and submitted_at is null
      and coalesce(registration_edit_unlocked, false) = false
      and coalesce(addon_fee_amount, 0) = 0
      and coalesce(payment_status, 'pending'::text) = 'pending'::text
      and (
        pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''::text)))
        = pg_catalog.lower(pg_catalog.btrim(coalesce((select auth.jwt()) ->> 'email', ''::text)))
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 5. Expression-Index Alignment & Cross-Column Concurrent UTR Race Fix
-- ----------------------------------------------------------------------------
create or replace function public.prevent_duplicate_utr()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_norm text;
  v_conflict boolean := false;
begin
  if coalesce(new.college_type, 'external') = 'internal'
     or coalesce(new.payment_status, 'pending') = 'rejected' then
    return new;
  end if;

  v_norm := public.normalize_utr(new.txn_id);
  if pg_catalog.length(v_norm) < 6 then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if public.normalize_utr(old.txn_id) = v_norm
       and coalesce(old.payment_status, 'pending') <> 'rejected'
       and coalesce(old.college_type, 'external') <> 'internal' then
      return new;
    end if;
  end if;

  -- Serialize concurrent inserts/updates claiming the same UTR across txn_id and addon_txn_id
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('utr_' || v_norm));

  -- Split OR into two index-friendly EXISTS queries matching idx_teams_norm_txn_id
  -- and idx_teams_norm_addon_txn_id exactly (no coalesce wrapper around normalize_utr).
  select exists (
    select 1
    from public.teams t
    where t.team_id <> new.team_id
      and coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and t.txn_id is not null
      and public.normalize_utr(t.txn_id) = v_norm
  ) or exists (
    select 1
    from public.teams t
    where t.team_id <> new.team_id
      and coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and t.addon_txn_id is not null
      and pg_catalog.btrim(t.addon_txn_id) <> ''
      and public.normalize_utr(t.addon_txn_id) = v_norm
  ) into v_conflict;

  if v_conflict then
    raise exception 'DUPLICATE_UTR: This UPI Transaction / UTR ID has already been submitted by another team. Please enter your own unique transaction ID.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

create or replace function public.check_utr_available(p_txn_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_norm text := public.normalize_utr(p_txn_id);
  v_exists boolean := false;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED: Please sign in with Google before verifying a UTR.'
      using errcode = '42501';
  end if;

  if pg_catalog.length(v_norm) < 6 then
    return pg_catalog.jsonb_build_object('available', false, 'reason', 'Enter a valid UTR / Transaction ID (at least 6 characters).');
  end if;

  select exists (
    select 1
    from public.teams t
    where coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and t.txn_id is not null
      and public.normalize_utr(t.txn_id) = v_norm
  ) or exists (
    select 1
    from public.teams t
    where coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and t.addon_txn_id is not null
      and pg_catalog.btrim(t.addon_txn_id) <> ''
      and public.normalize_utr(t.addon_txn_id) = v_norm
  ) into v_exists;

  if v_exists then
    return pg_catalog.jsonb_build_object(
      'available', false,
      'reason', 'This UPI Transaction / UTR ID is already used by another team. Please double-check your payment receipt.'
    );
  end if;

  return pg_catalog.jsonb_build_object('available', true);
end;
$$;

-- Also lock and index-align addon UTR validation inside update_my_registered_team
create or replace function public.update_my_registered_team(
  p_team_id text,
  p_team_name text,
  p_college text,
  p_college_type text,
  p_participant_category text,
  p_leader_name text,
  p_leader_phone text,
  p_leader_designation text,
  p_members jsonb,
  p_member_details jsonb,
  p_txn_id text default null,
  p_internal_reg_no text default null,
  p_addon_txn_id text default null,
  p_addon_payment_screenshot_url text default null,
  p_college_id_card_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
  v_team_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_team_name, '')), 120);
  v_college text := pg_catalog.left(pg_catalog.btrim(coalesce(p_college, '')), 160);
  v_college_type text := case when pg_catalog.lower(pg_catalog.btrim(coalesce(p_college_type, ''))) = 'internal' then 'internal' else 'external' end;
  v_prev_college_type text;
  v_cat text := case when pg_catalog.lower(pg_catalog.btrim(coalesce(p_participant_category, ''))) = 'faculty' then 'faculty' else 'student' end;
  v_leader_name text := pg_catalog.left(pg_catalog.btrim(coalesce(p_leader_name, '')), 120);
  v_leader_phone text := pg_catalog.left(pg_catalog.regexp_replace(coalesce(p_leader_phone, ''), '[^0-9+ ]', '', 'g'), 20);
  v_leader_phone_10 text := pg_catalog.right(pg_catalog.regexp_replace(coalesce(p_leader_phone, ''), '\D', '', 'g'), 10);
  v_leader_desig text := pg_catalog.left(pg_catalog.btrim(coalesce(p_leader_designation, '')), 100);
  v_txn text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_txn_id, '')), 80), '');
  v_txn_norm text := '';
  v_reg_no text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_internal_reg_no, '')), 60), '');
  v_addon_txn text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_addon_txn_id, '')), 80), '');
  v_addon_txn_norm text := '';
  v_addon_url text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_addon_payment_screenshot_url, '')), 300), '');
  v_id_card_url text := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_college_id_card_url, '')), 300), '');
  v_new_members jsonb;
  v_new_details jsonb;
  v_details_len integer := 0;
  v_members_len integer := 0;
  v_prev_codelegate_count integer := 0;
  v_new_codelegate_count integer := 0;
  v_prev_delegate_count integer := 1;
  v_new_delegate_count integer := 1;
  v_student_fee integer := 200;
  v_faculty_fee integer := 500;
  v_unit_fee integer := 200;
  v_prev_fee integer := 0;
  v_new_total_fee integer := 0;
  v_extra_fee integer := 0;
  v_next_payment_status text;
  v_next_history jsonb;
  v_next_addon_fee integer := 0;
  v_dup_exists boolean := false;
  v_member_rec jsonb;
  v_m_name text;
  v_m_email text;
  v_m_phone_10 text;
  v_seen_emails text[] := array[]::text[];
  v_seen_phones text[] := array[]::text[];
begin
  if v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where team_id = v_team_id
  for update;

  if not found then
    select * into v_team
    from public.teams
    where pg_catalog.upper(team_id) = v_team_id
    for update;
  end if;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team record not found.');
  end if;

  if pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Forbidden: only the registered Team Leader can modify this team.');
  end if;

  if not coalesce(v_team.registration_edit_unlocked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Registration is locked. Please request Admin permission to edit your details.');
  end if;

  v_prev_college_type := pg_catalog.lower(coalesce(v_team.college_type, 'external'));
  if v_prev_college_type = 'external' and v_college_type = 'internal' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'message', 'Changing from External to SIMATS Internal requires Admin verification. Please contact the Organizer Desk with your SIMATS ID card.'
    );
  end if;

  if pg_catalog.length(v_team_name) < 2 or pg_catalog.length(v_college) < 2 or pg_catalog.length(v_leader_name) < 2 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team name, college, and leader name must be at least 2 characters.');
  end if;

  if pg_catalog.length(v_leader_phone_10) < 10 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit leader mobile number.');
  end if;

  v_new_members := case when pg_catalog.jsonb_typeof(p_members) = 'array' then p_members else coalesce(v_team.members, '[]'::jsonb) end;
  v_new_details := case when pg_catalog.jsonb_typeof(p_member_details) = 'array' then p_member_details else coalesce(v_team.member_details, '[]'::jsonb) end;
  v_details_len := case when pg_catalog.jsonb_typeof(v_new_details) = 'array' then pg_catalog.jsonb_array_length(v_new_details) else 0 end;
  v_members_len := case when pg_catalog.jsonb_typeof(v_new_members) = 'array' then pg_catalog.jsonb_array_length(v_new_members) else 0 end;
  v_new_codelegate_count := greatest(v_details_len, v_members_len);

  if v_new_codelegate_count > 3 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'A team can have at most 4 members (1 leader + 3 co-delegates).');
  end if;

  v_seen_emails := array[v_email];
  v_seen_phones := array[v_leader_phone_10];

  if pg_catalog.jsonb_typeof(v_new_details) = 'array' then
    for v_member_rec in select * from pg_catalog.jsonb_array_elements(v_new_details) loop
      v_m_name := pg_catalog.btrim(coalesce(v_member_rec ->> 'name', ''));
      v_m_email := pg_catalog.lower(pg_catalog.btrim(coalesce(v_member_rec ->> 'email', '')));
      v_m_phone_10 := pg_catalog.right(pg_catalog.regexp_replace(coalesce(v_member_rec ->> 'phone', ''), '\D', '', 'g'), 10);

      if pg_catalog.length(v_m_name) < 2 then
        return pg_catalog.jsonb_build_object('ok', false, 'message', 'Every team member must have a valid full name (min 2 characters).');
      end if;
      if v_m_email <> '' then
        if v_m_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'One of the member email addresses is invalid.');
        end if;
        if v_m_email = any(v_seen_emails) then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'Duplicate email detected within the team. Each member must use a unique email.');
        end if;
        v_seen_emails := pg_catalog.array_append(v_seen_emails, v_m_email);
      end if;
      if v_m_phone_10 <> '' then
        if pg_catalog.length(v_m_phone_10) < 10 then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'One of the member mobile numbers is invalid (10 digits required).');
        end if;
        if v_m_phone_10 = any(v_seen_phones) then
          return pg_catalog.jsonb_build_object('ok', false, 'message', 'Duplicate phone number detected within the team.');
        end if;
        v_seen_phones := pg_catalog.array_append(v_seen_phones, v_m_phone_10);
      end if;
    end loop;
  end if;

  select
    greatest(0, coalesce(ec.student_fee, 200)),
    greatest(0, coalesce(ec.faculty_fee, 500))
  into v_student_fee, v_faculty_fee
  from public.event_config ec
  where ec.id = 'default'
  limit 1;

  v_prev_codelegate_count := greatest(
    case when pg_catalog.jsonb_typeof(v_team.member_details) = 'array' then pg_catalog.jsonb_array_length(v_team.member_details) else 0 end,
    case when pg_catalog.jsonb_typeof(v_team.members) = 'array' then pg_catalog.jsonb_array_length(v_team.members) else 0 end
  );
  v_prev_delegate_count := 1 + v_prev_codelegate_count;
  v_new_delegate_count := 1 + v_new_codelegate_count;
  v_unit_fee := case when v_cat = 'faculty' then v_faculty_fee else v_student_fee end;

  v_prev_fee := case
    when v_prev_college_type = 'internal' then 0
    when coalesce(v_team.total_fee, 0) > 0 then v_team.total_fee
    else v_prev_delegate_count * (
      case when pg_catalog.lower(coalesce(v_team.participant_category, 'student')) = 'faculty' then v_faculty_fee else v_student_fee end
    )
  end;
  v_new_total_fee := case
    when v_college_type = 'internal' then 0
    else v_new_delegate_count * v_unit_fee
  end;
  v_extra_fee := greatest(0, v_new_total_fee - v_prev_fee);

  if v_id_card_url is not null then
    if v_id_card_url like '%..%' or v_id_card_url !~ ('^id-cards/' || v_team.team_id || '/[A-Za-z0-9._-]+$') then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'Invalid College ID card storage path.');
    end if;
  end if;

  v_next_payment_status := coalesce(v_team.payment_status, 'pending');
  v_next_addon_fee := greatest(0, coalesce(v_team.addon_fee_amount, 0));
  v_next_history := case when pg_catalog.jsonb_typeof(v_team.payment_history) = 'array' then v_team.payment_history else '[]'::jsonb end;

  if v_extra_fee > 0 then
    if v_addon_txn is null or pg_catalog.length(v_addon_txn) < 6 then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Additional fee of Rs ' || v_extra_fee::text || ' requires a valid new UPI Ref / UTR ID (min 6 characters).'
      );
    end if;

    v_addon_txn_norm := public.normalize_utr(v_addon_txn);
    if pg_catalog.length(v_addon_txn_norm) < 6 then
      return pg_catalog.jsonb_build_object('ok', false, 'message', 'Invalid add-on UTR format.');
    end if;

    if v_addon_txn_norm = public.normalize_utr(coalesce(v_team.txn_id, ''))
       or v_addon_txn_norm = public.normalize_utr(coalesce(v_team.addon_txn_id, '')) then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Add-on payment must use a NEW transaction / UTR ID (cannot reuse your previous payment reference).'
      );
    end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('utr_' || v_addon_txn_norm));

    select exists (
      select 1
      from public.teams t
      where t.team_id <> v_team.team_id
        and coalesce(t.college_type, 'external') <> 'internal'
        and coalesce(t.payment_status, 'pending') <> 'rejected'
        and t.txn_id is not null
        and public.normalize_utr(t.txn_id) = v_addon_txn_norm
    ) or exists (
      select 1
      from public.teams t
      where t.team_id <> v_team.team_id
        and t.addon_txn_id is not null
        and pg_catalog.btrim(t.addon_txn_id) <> ''
        and public.normalize_utr(t.addon_txn_id) = v_addon_txn_norm
    ) into v_dup_exists;

    if v_dup_exists then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'DUPLICATE_UTR: This add-on UTR / transaction ID is already registered by another team.'
      );
    end if;

    if v_addon_url is null or v_addon_url like '%..%' or v_addon_url !~ ('^addons/' || v_team.team_id || '/[A-Za-z0-9._-]+$') then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'message', 'Please upload the payment screenshot / PDF for the additional Rs ' || v_extra_fee::text || ' payment.'
      );
    end if;

    v_next_addon_fee := v_next_addon_fee + v_extra_fee;
    v_next_payment_status := 'pending';
    v_next_history := v_next_history || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'recordedAt', pg_catalog.now(),
        'kind', 'addon',
        'prevMembers', v_prev_delegate_count,
        'newMembers', v_new_delegate_count,
        'prevFee', v_prev_fee,
        'newFee', v_new_total_fee,
        'extraFee', v_extra_fee,
        'txnId', v_addon_txn,
        'receiptUrl', v_addon_url
      )
    );
  end if;

  if v_extra_fee = 0 and v_college_type = 'external' and v_txn is not null then
    v_txn_norm := public.normalize_utr(v_txn);
    if v_txn_norm <> public.normalize_utr(coalesce(v_team.txn_id, '')) then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('utr_' || v_txn_norm));

      select exists (
        select 1
        from public.teams t
        where t.team_id <> v_team.team_id
          and coalesce(t.college_type, 'external') <> 'internal'
          and coalesce(t.payment_status, 'pending') <> 'rejected'
          and t.txn_id is not null
          and public.normalize_utr(t.txn_id) = v_txn_norm
      ) or exists (
        select 1
        from public.teams t
        where t.team_id <> v_team.team_id
          and t.addon_txn_id is not null
          and pg_catalog.btrim(t.addon_txn_id) <> ''
          and public.normalize_utr(t.addon_txn_id) = v_txn_norm
      ) into v_dup_exists;

      if v_dup_exists then
        return pg_catalog.jsonb_build_object('ok', false, 'message', 'DUPLICATE_UTR: This UTR / transaction ID is already registered by another team.');
      end if;
      if coalesce(v_team.payment_status, 'pending') = 'rejected' then
        v_next_payment_status := 'pending';
      end if;
    end if;
  end if;

  update public.teams
  set
    team_name = v_team_name,
    college = v_college,
    college_type = v_college_type,
    participant_category = v_cat,
    leader_name = v_leader_name,
    leader_phone = v_leader_phone,
    leader_designation = v_leader_desig,
    members = v_new_members,
    member_details = v_new_details,
    txn_id = case when v_extra_fee = 0 then coalesce(v_txn, txn_id) else txn_id end,
    internal_reg_no = case when v_college_type = 'internal' then coalesce(v_reg_no, internal_reg_no) else internal_reg_no end,
    total_fee = case when v_college_type = 'internal' then 0 else v_new_total_fee end,
    addon_fee_amount = v_next_addon_fee,
    addon_txn_id = case when v_extra_fee > 0 then v_addon_txn else addon_txn_id end,
    addon_payment_screenshot_url = case when v_extra_fee > 0 then v_addon_url else addon_payment_screenshot_url end,
    payment_history = v_next_history,
    payment_status = v_next_payment_status,
    college_id_card_url = coalesce(v_id_card_url, college_id_card_url),
    registration_edit_unlocked = false
  where team_id = v_team.team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    'team_leader',
    case when v_extra_fee > 0 then 'TEAM_REGISTRATION_ADDON_PAYMENT' else 'TEAM_REGISTRATION_EDITED' end,
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object(
      'team_name', v_team_name,
      'prev_members', v_prev_delegate_count,
      'new_members', v_new_delegate_count,
      'prev_fee', v_prev_fee,
      'new_fee', v_new_total_fee,
      'extra_fee', v_extra_fee,
      'addon_txn_id', case when v_extra_fee > 0 then v_addon_txn else null end,
      're_locked', true
    )
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'extraFee', v_extra_fee,
    'prevFee', v_prev_fee,
    'newTotalFee', case when v_college_type = 'internal' then 0 else v_new_total_fee end,
    'paymentVerificationRequired', (v_extra_fee > 0),
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
    'message', case
      when v_extra_fee > 0 then
        'Updated team (' || v_new_delegate_count::text || ' delegates), saved your additional Rs ' || v_extra_fee::text || ' payment proof for Admin verification, and re-locked registration.'
      else
        'Team details updated and registration re-locked.'
    end
  );
end;
$$;

-- Align storage.objects submissions INSERT policy with idx_teams_leader_email_norm
drop policy if exists "Authenticated upload submissions" on storage.objects;
create policy "Authenticated upload submissions"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'submissions'::text
    and (
      public.auth_has_role(array['admin'::text, 'coordinator'::text])
      or (
        exists (
          select 1
          from public.event_config ec
          where ec.id = 'default'
            and coalesce(ec.project_submission_enabled, false) = true
        )
        and exists (
          select 1
          from public.teams t
          where lower(btrim(coalesce(t.leader_email, ''))) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
            and coalesce(t.checked_in, false) = true
            and objects.name like (t.team_id || '/%')
        )
      )
    )
  );

-- Align PS lock & usage RPCs with PK team_id and idx_teams_ps_locked_code
create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_ps record;
  v_used integer;
begin
  if v_email = '' and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));

  select * into v_ps
  from public.problem_statements
  where pg_catalog.upper(code) = v_ps_code and active = true
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select pg_catalog.count(*)::int into v_used
  from public.teams
  where problem_statement_locked = true
    and problem_statement_code = v_ps.code;

  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = pg_catalog.now()
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'google_oauth')
  );

  return pg_catalog.jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$$;

create or replace function public.get_problem_statement_usage()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  with locked as (
    select
      upper(trim(coalesce(nullif(problem_statement_code, ''), split_part(coalesce(problem_statement, ''), ':', 1)))) as ps_code,
      trim(coalesce(problem_statement, '')) as ps_label
    from public.teams
    where problem_statement_locked = true
  ),
  by_code as (
    select ps_code as k, count(*)::int as c
    from locked
    where ps_code <> ''
    group by ps_code
  ),
  by_label as (
    select ps_label as k, count(*)::int as c
    from locked
    where ps_label <> ''
    group by ps_label
  )
  select coalesce(jsonb_object_agg(k, c), '{}'::jsonb)
  from (
    select k, c from by_code
    union all
    select k, c from by_label
  ) combined;
$$;

-- ----------------------------------------------------------------------------
-- 6. Hot-Row Contention & Concurrent Trigger Safety Fixes
-- ----------------------------------------------------------------------------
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

  insert into public.security_rate_limits as rl (bucket_key, hits, window_start, expires_at)
  values (v_key, 1, v_now, v_now + pg_catalog.make_interval(secs => v_win))
  on conflict (bucket_key) do update
    set hits = case when rl.expires_at <= v_now then 1 else rl.hits + 1 end,
        window_start = case when rl.expires_at <= v_now then v_now else rl.window_start end,
        expires_at = case when rl.expires_at <= v_now then v_now + pg_catalog.make_interval(secs => v_win) else rl.expires_at end
  returning * into v_row;

  if pg_catalog.random() < 0.02 then
    delete from public.security_rate_limits
    where bucket_key in (
      select s.bucket_key
      from public.security_rate_limits s
      where s.expires_at < v_now - interval '5 minutes'
      order by s.expires_at asc
      limit 500
      for update skip locked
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

-- Sharded global rate-limit bucket (8 shards x 375 = 3,000/min) + PK lookup first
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
  v_shard integer := pg_catalog.floor(pg_catalog.random() * 8)::integer;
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

  v_global_limit := public.consume_rate_limit('pass_global:' || v_shard::text, 375, 60);
  if coalesce((v_global_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'message', 'Pass lookup is temporarily busy. Please wait a minute and try again.'
    );
  end if;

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
    t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
    t.members, t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
    t.problem_statement_locked
  into v_team
  from public.teams t
  where t.team_id = v_upper
  limit 1;

  if not found then
    select
      t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
      t.members, t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
      t.problem_statement_locked
    into v_team
    from public.teams t
    where pg_catalog.upper(t.team_id) = v_upper
    order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
    limit 1;
  end if;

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

-- Skip redundant non-HOT active_sessions UPDATEs within 30s + bounded SKIP LOCKED cleanup
create or replace function public.heartbeat_active_session(
  p_current_view text default 'home',
  p_registration_step integer default null,
  p_active_section text default null,
  p_stage_meta jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_name text := pg_catalog.left(pg_catalog.btrim(coalesce(
    auth.jwt() -> 'user_metadata' ->> 'full_name',
    auth.jwt() -> 'user_metadata' ->> 'name',
    pg_catalog.split_part(v_email, '@', 1)
  )), 80);
  v_view text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_current_view, 'home')));
  v_step smallint := null;
  v_section text := nullif(pg_catalog.left(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(coalesce(p_active_section, ''))), '[^a-z0-9_-]', '', 'g'), 48), '');
  v_meta jsonb := '{}'::jsonb;
  v_is_registered boolean := false;
  v_is_staff boolean := false;
  v_pings jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'pings', '[]'::jsonb);
  end if;

  if v_view not in ('home', 'register', 'team', 'pass', 'organizer', 'stage') then
    v_view := 'home';
  end if;

  if p_registration_step is not null and p_registration_step between 1 and 5 then
    v_step := p_registration_step::smallint;
  end if;

  if p_stage_meta is not null and pg_catalog.jsonb_typeof(p_stage_meta) = 'object' and pg_catalog.octet_length(p_stage_meta::text) <= 1024 then
    v_meta := p_stage_meta;
  end if;

  insert into public.active_sessions (
    user_id, email, full_name, current_view, registration_step,
    active_section, stage_meta, stage_entered_at, last_seen_at
  )
  values (
    v_uid, v_email, v_name, v_view, v_step,
    v_section, v_meta, pg_catalog.now(), pg_catalog.now()
  )
  on conflict (user_id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        current_view = excluded.current_view,
        registration_step = excluded.registration_step,
        active_section = excluded.active_section,
        stage_meta = excluded.stage_meta,
        stage_entered_at = case
          when public.active_sessions.current_view is distinct from excluded.current_view
            or public.active_sessions.registration_step is distinct from excluded.registration_step
            or public.active_sessions.active_section is distinct from excluded.active_section
          then pg_catalog.now()
          else public.active_sessions.stage_entered_at
        end,
        last_seen_at = pg_catalog.now()
    where public.active_sessions.last_seen_at < pg_catalog.now() - interval '30 seconds'
       or public.active_sessions.current_view is distinct from excluded.current_view
       or public.active_sessions.registration_step is distinct from excluded.registration_step
       or public.active_sessions.active_section is distinct from excluded.active_section
       or public.active_sessions.stage_meta is distinct from excluded.stage_meta;

  select exists (
    select 1 from public.teams tm
    where pg_catalog.lower(pg_catalog.btrim(coalesce(tm.leader_email, ''))) = v_email
  ) into v_is_registered;

  select exists (
    select 1 from public.organizer_access oa
    where oa.email = v_email
  ) or v_view = 'organizer' into v_is_staff;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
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
    where p.expires_at > pg_catalog.now()
      and (
        (p.target_audience = 'email' and pg_catalog.lower(p.target_email) = v_email)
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

  if pg_catalog.random() < 0.02 then
    delete from public.active_sessions
    where user_id in (
      select s.user_id
      from public.active_sessions s
      where s.last_seen_at < pg_catalog.now() - interval '20 minutes'
      order by s.last_seen_at asc
      limit 500
      for update skip locked
    );
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'pings', v_pings);
end;
$$;

-- Serialize concurrent judge score syncs per team (prevents stale avg overwrite)
create or replace function public.sync_judge_scores_from_multi()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_team_id text;
  v_cnt integer := 0;
  v_innov numeric := 0;
  v_exec numeric := 0;
  v_pitch numeric := 0;
  v_impact numeric := 0;
begin
  v_team_id := case when tg_op = 'DELETE' then old.team_id else new.team_id end;
  if v_team_id is null or pg_catalog.btrim(v_team_id) = '' then
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sync_js_' || v_team_id));

  select
    pg_catalog.count(*)::int,
    least(25, greatest(0, round(coalesce(avg(innovation), 0)::numeric, 1))),
    least(25, greatest(0, round(coalesce(avg(execution), 0)::numeric, 1))),
    least(25, greatest(0, round(coalesce(avg(presentation), 0)::numeric, 1))),
    least(25, greatest(0, round(coalesce(avg(impact), 0)::numeric, 1)))
  into v_cnt, v_innov, v_exec, v_pitch, v_impact
  from public.multi_judge_scores
  where team_id = v_team_id;

  if v_cnt = 0 then
    delete from public.judge_scores where team_id = v_team_id;
  else
    insert into public.judge_scores (
      team_id, innovation, execution, presentation, impact, judge_email, remarks, updated_at
    )
    values (
      v_team_id,
      v_innov,
      v_exec,
      v_pitch,
      v_impact,
      v_cnt::text || ' Judge(s)',
      'Synced from ' || v_cnt::text || ' evaluation(s)',
      pg_catalog.now()
    )
    on conflict (team_id) do update set
      innovation = excluded.innovation,
      execution = excluded.execution,
      presentation = excluded.presentation,
      impact = excluded.impact,
      judge_email = excluded.judge_email,
      remarks = excluded.remarks,
      updated_at = excluded.updated_at;
  end if;

  return null;
end;
$$;

revoke all on function public.sync_judge_scores_from_multi() from public, anon, authenticated;

-- Remove redundant pre-INSERT EXISTS in submit_team_feedback (ON CONFLICT handles atomically)
create or replace function public.submit_team_feedback(
  p_event_overall integer,
  p_content_quality integer,
  p_hands_on integer,
  p_mentorship integer,
  p_organization integer,
  p_website_overall integer,
  p_registration_ease integer,
  p_digital_pass integer,
  p_portal_speed integer,
  p_nps_score integer,
  p_would_recommend boolean,
  p_favorite_part text default null,
  p_website_issues text default null,
  p_event_suggestions text default null,
  p_future_topics text[] default array[]::text[],
  p_testimonial_consent boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_uid uuid := auth.uid();
  v_team record;
  v_favorite text := pg_catalog.left(pg_catalog.btrim(coalesce(p_favorite_part, '')), 600);
  v_issues text := pg_catalog.left(pg_catalog.btrim(coalesce(p_website_issues, '')), 800);
  v_suggestions text := pg_catalog.left(pg_catalog.btrim(coalesce(p_event_suggestions, '')), 1000);
  v_topics text[] := array[]::text[];
  v_row public.event_feedback;
begin
  if v_email = '' or v_uid is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'UNAUTHENTICATED',
      'message', 'Please sign in with your Team Leader Google account first.'
    );
  end if;

  select t.team_id, t.team_name, t.checked_in
    into v_team
    from public.teams t
    where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
    order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
    limit 1;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'TEAM_NOT_FOUND',
      'message', 'Only the registered Team Leader can submit official team feedback.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'NOT_CHECKED_IN',
      'message', 'Attendance check-in must be completed at the venue before submitting feedback.'
    );
  end if;

  if p_event_overall is null or p_event_overall not between 1 and 5
     or p_content_quality is null or p_content_quality not between 1 and 5
     or p_hands_on is null or p_hands_on not between 1 and 5
     or p_mentorship is null or p_mentorship not between 1 and 5
     or p_organization is null or p_organization not between 1 and 5
     or p_website_overall is null or p_website_overall not between 1 and 5
     or p_registration_ease is null or p_registration_ease not between 1 and 5
     or p_digital_pass is null or p_digital_pass not between 1 and 5
     or p_portal_speed is null or p_portal_speed not between 1 and 5 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'INVALID_RATING',
      'message', 'Please rate all event and website items from 1 to 5 stars.'
    );
  end if;

  if p_nps_score is null or p_nps_score not between 0 and 10 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'INVALID_NPS',
      'message', 'Please select a recommendation score from 0 to 10.'
    );
  end if;

  if pg_catalog.length(v_favorite) < 10 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGHLIGHT_TOO_SHORT',
      'message', 'Please share at least a short sentence (10+ characters) on what stood out most.'
    );
  end if;

  if p_future_topics is not null then
    select coalesce(pg_catalog.array_agg(clean_topic), array[]::text[])
      into v_topics
      from (
        select distinct pg_catalog.left(pg_catalog.btrim(x), 60) as clean_topic
        from unnest(p_future_topics) as x
        where pg_catalog.length(pg_catalog.btrim(coalesce(x, ''))) between 2 and 60
        limit 6
      ) s;
  end if;

  insert into public.event_feedback (
    team_id, submitted_by_email, submitted_by_user_id,
    event_overall_rating, content_quality_rating, hands_on_rating, mentorship_rating, organization_rating,
    website_overall_rating, registration_ease_rating, digital_pass_rating, portal_speed_rating,
    nps_score, would_recommend, favorite_part, website_issues, event_suggestions, future_topics,
    testimonial_consent, updated_at
  ) values (
    v_team.team_id, v_email, v_uid,
    p_event_overall::smallint, p_content_quality::smallint, p_hands_on::smallint, p_mentorship::smallint, p_organization::smallint,
    p_website_overall::smallint, p_registration_ease::smallint, p_digital_pass::smallint, p_portal_speed::smallint,
    p_nps_score::smallint, coalesce(p_would_recommend, true), v_favorite, nullif(v_issues, ''), nullif(v_suggestions, ''),
    v_topics, coalesce(p_testimonial_consent, false), pg_catalog.now()
  )
  on conflict (team_id) do nothing
  returning * into v_row;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_SUBMITTED',
      'message', 'Feedback has already been submitted for your team and cannot be submitted again.'
    );
  end if;

  if pg_catalog.to_regclass('public.audit_logs') is not null then
    insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
    values (
      v_email,
      'team_leader',
      'FEEDBACK_SUBMITTED',
      'team',
      v_team.team_id,
      pg_catalog.jsonb_build_object(
        'eventOverall', v_row.event_overall_rating,
        'websiteOverall', v_row.website_overall_rating,
        'nps', v_row.nps_score
      )
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'alreadySubmitted', false,
    'message', 'Feedback submitted! Thank you — your certificates are now unlocked.',
    'feedback', pg_catalog.jsonb_build_object(
      'teamId', v_row.team_id,
      'eventOverallRating', v_row.event_overall_rating,
      'contentQualityRating', v_row.content_quality_rating,
      'handsOnRating', v_row.hands_on_rating,
      'mentorshipRating', v_row.mentorship_rating,
      'organizationRating', v_row.organization_rating,
      'websiteOverallRating', v_row.website_overall_rating,
      'registrationEaseRating', v_row.registration_ease_rating,
      'digitalPassRating', v_row.digital_pass_rating,
      'portalSpeedRating', v_row.portal_speed_rating,
      'npsScore', v_row.nps_score,
      'wouldRecommend', v_row.would_recommend,
      'favoritePart', v_row.favorite_part,
      'websiteIssues', v_row.website_issues,
      'eventSuggestions', v_row.event_suggestions,
      'futureTopics', v_row.future_topics,
      'testimonialConsent', v_row.testimonial_consent,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
end;
$$;

revoke execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) from public, anon;
grant execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. Evidence-Based Index Hygiene
-- ----------------------------------------------------------------------------
drop index if exists public.idx_teams_member_details_gin;
drop index if exists public.idx_multi_judge_team;
drop index if exists public.idx_user_pings_broadcast_exp;

do $$
begin
  if to_regclass('public.email_dispatch_log') is not null then
    execute 'create index if not exists idx_email_log_status_created on public.email_dispatch_log (status, created_at desc)';
    execute 'analyze public.email_dispatch_log';
  end if;
  if to_regclass('public.audit_logs') is not null then
    execute 'create index if not exists idx_audit_logs_action_created on public.audit_logs (action, created_at desc)';
    execute 'analyze public.audit_logs';
  end if;
end $$;

analyze public.teams;
analyze public.registration_counters;
analyze public.registration_sync_queue;
analyze public.active_sessions;
analyze public.security_rate_limits;
analyze public.multi_judge_scores;

notify pgrst, 'reload schema';
