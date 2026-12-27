-- ============================================================================
-- Migration 031: Priority Background Job Queue, Attendance Backup Trigger &
--                Compact System Health RPC
-- ============================================================================
-- Additive, idempotent, non-destructive migration for Postgres 15/16/17.
-- Works on Supabase Free tier (₹0/mo) with zero external queues/Redis needed.
--
-- Adds:
--   1. public.background_jobs — durable generalized priority queue (P0..P3)
--      supporting sheets_sync, receipt_backup, confirmation_email,
--      attendance_backup, and certificate_dispatch with idempotency_key dedup,
--      SKIP LOCKED claiming, aging-based starvation prevention, exponential
--      backoff with jitter, dead-letter tracking, and admin retry.
--   2. trg_enqueue_attendance_backup — automatically queues metadata-only
--      attendance_backup jobs whenever teams.checked_in transitions so Sheets
--      backup NEVER depends solely on browser timers or open tabs.
--   3. public.get_system_health_snapshot() — compact staff-only zero-PII health
--      snapshot aggregating O(1) counters, queue depths, and 24h email status.
--   4. public.requeue_failed_background_jobs() — admin-only manual retry RPC.
-- ============================================================================

-- 1. Generalized Priority Background Jobs Table
--   job_type ownership (prevents duplicate workers / double email dispatch):
--     * 'attendance_backup'    -> ACTIVE: trg_enqueue_attendance_backup -> sync-worker -> Code.gs batchcheckin
--     * 'sheets_sync'          -> RESERVED (handled today by registration_sync_queue -> sync-worker -> Code.gs register)
--     * 'receipt_backup'       -> RESERVED (metadata paths mirrored inside registration_sync_queue -> Code.gs register)
--     * 'confirmation_email'   -> RESERVED (queued/sent idempotently inside Code.gs on register; resend via admin-comms)
--     * 'certificate_dispatch' -> RESERVED (dispatched via send-certificate-email -> CollegeMailer.gs w/ 2-min dedup)
--   Do NOT attach second consumers to reserved types without retiring their existing path first.
create table if not exists public.background_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null
    check (job_type in ('sheets_sync', 'receipt_backup', 'confirmation_email', 'attendance_backup', 'certificate_dispatch')),
  priority smallint not null default 3 check (priority between 0 and 3),
  idempotency_key text not null unique
    check (pg_catalog.length(idempotency_key) between 6 and 160),
  team_id text references public.teams(team_id) on delete cascade,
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

create index if not exists idx_bg_jobs_claim_priority
  on public.background_jobs (priority asc, next_retry_at asc, created_at asc)
  where status in ('pending', 'failed_retryable');

create index if not exists idx_bg_jobs_stale
  on public.background_jobs (locked_at asc)
  where status = 'processing';

create index if not exists idx_bg_jobs_type_status
  on public.background_jobs (job_type, status, updated_at desc);

alter table public.background_jobs enable row level security;
revoke all on public.background_jobs from public, anon, authenticated;
grant all on public.background_jobs to service_role;

-- 2. Automatically queue metadata-only attendance backup jobs on check-in changes
create or replace function public.enqueue_attendance_backup_on_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_idem text;
  v_payload jsonb;
begin
  if new.checked_in is not distinct from old.checked_in then
    return new;
  end if;

  v_idem := 'att:' || new.team_id || ':' || case when coalesce(new.checked_in, false) then '1' else '0' end
            || ':' || coalesce(extract(epoch from new.checkin_time)::bigint::text, '0');

  v_payload := pg_catalog.jsonb_build_object(
    'teamId', new.team_id,
    'teamName', coalesce(new.team_name, ''),
    'leaderName', coalesce(new.leader_name, ''),
    'leaderEmail', coalesce(new.leader_email, ''),
    'leaderPhone', coalesce(new.leader_phone, ''),
    'college', coalesce(new.college, ''),
    'category', coalesce(new.participant_category, 'student'),
    'totalFee', coalesce(new.total_fee, 0),
    'txnId', coalesce(new.txn_id, ''),
    'checkedIn', coalesce(new.checked_in, false),
    'checkinTime', new.checkin_time,
    'verifiedBy', coalesce(new.verified_by, 'Organizer Desk')
  );

  insert into public.background_jobs (job_type, priority, idempotency_key, team_id, status, payload)
  values ('attendance_backup', 3, v_idem, new.team_id, 'pending', v_payload)
  on conflict (idempotency_key) do nothing;

  return new;
end;
$$;

revoke all on function public.enqueue_attendance_backup_on_change() from public, anon, authenticated;

drop trigger if exists trg_enqueue_attendance_backup on public.teams;
create trigger trg_enqueue_attendance_backup
  after update of checked_in on public.teams
  for each row
  execute function public.enqueue_attendance_backup_on_change();

-- 3. Priority + Aging-Fair Atomic Claim RPC (prevents P3 starvation under burst)
create or replace function public.claim_background_jobs(
  p_limit integer default 15,
  p_worker_id text default 'sync-worker',
  p_job_types text[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 15), 50));
  v_worker text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_worker_id), ''), 'sync-worker'), 64);
  v_now timestamptz := pg_catalog.now();
  v_jobs jsonb := '[]'::jsonb;
begin
  -- Reclaim crashed workers older than 5 minutes
  update public.background_jobs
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

  -- Effective priority promotes jobs waiting > 10 minutes by up to 2 levels (starvation prevention)
  with picked as (
    select j.id
    from public.background_jobs j
    where j.status in ('pending', 'failed_retryable')
      and j.next_retry_at <= v_now
      and j.attempts < j.max_attempts
      and (p_job_types is null or pg_catalog.array_length(p_job_types, 1) is null or j.job_type = any(p_job_types))
    order by
      greatest(0, j.priority - case when j.created_at < v_now - interval '10 minutes' then 2 else 0 end) asc,
      j.next_retry_at asc,
      j.created_at asc
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.background_jobs j
    set
      status = 'processing',
      attempts = j.attempts + 1,
      locked_at = v_now,
      locked_by = v_worker,
      updated_at = v_now
    from picked p
    where j.id = p.id
    returning j.*
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', c.id,
        'jobType', c.job_type,
        'priority', c.priority,
        'teamId', c.team_id,
        'attempts', c.attempts,
        'maxAttempts', c.max_attempts,
        'payload', c.payload,
        'createdAt', c.created_at
      )
      order by c.priority asc, c.created_at asc
    ),
    '[]'::jsonb
  )
  into v_jobs
  from claimed c;

  return v_jobs;
end;
$$;

revoke execute on function public.claim_background_jobs(integer, text, text[]) from public, anon, authenticated;
grant execute on function public.claim_background_jobs(integer, text, text[]) to service_role;

create or replace function public.complete_background_job(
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
  v_row public.background_jobs%rowtype;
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
  from public.background_jobs
  where id = p_job_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  if coalesce(p_ok, false) then
    update public.background_jobs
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

  update public.background_jobs
  set
    status = v_next_status,
    locked_at = null,
    locked_by = null,
    last_error = pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_error), ''), 'Job failed'), 500),
    last_error_class = v_class,
    next_retry_at = v_next_retry,
    updated_at = v_now
  where id = p_job_id;

  return pg_catalog.jsonb_build_object('ok', true, 'status', v_next_status, 'nextRetryAt', v_next_retry);
end;
$$;

revoke execute on function public.complete_background_job(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.complete_background_job(uuid, boolean, text, text) to service_role;

-- 4. Admin Retry RPC for Failed / Dead-Letter Background Jobs
create or replace function public.requeue_failed_background_jobs(p_job_ids uuid[] default null)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_requeued integer := 0;
  v_now timestamptz := pg_catalog.now();
begin
  if not public.auth_has_role(array['admin'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin role required.');
  end if;

  if p_job_ids is not null and pg_catalog.array_length(p_job_ids, 1) > 0 then
    update public.background_jobs
    set
      status = 'pending',
      attempts = 0,
      locked_at = null,
      locked_by = null,
      next_retry_at = v_now,
      last_error = null,
      last_error_class = null,
      updated_at = v_now
    where id = any(p_job_ids)
      and status in ('failed_retryable', 'dead_letter');
    get diagnostics v_requeued = row_count;
  else
    update public.background_jobs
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

revoke execute on function public.requeue_failed_background_jobs(uuid[]) from public, anon;
grant execute on function public.requeue_failed_background_jobs(uuid[]) to authenticated, service_role;

-- 5. Staff-Only Compact System Health Snapshot RPC (zero participant PII)
create or replace function public.get_system_health_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_total_teams integer := 0;
  v_total_delegates integer := 0;
  v_sync_stats jsonb := '{}'::jsonb;
  v_bg_stats jsonb := '{}'::jsonb;
  v_email_stats jsonb := pg_catalog.jsonb_build_object('sent', 0, 'failed', 0);
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;

  select rc.total_teams, rc.total_delegates
  into v_total_teams, v_total_delegates
  from public.registration_counters rc
  where rc.id = 'default';

  select pg_catalog.jsonb_build_object(
    'pending', pg_catalog.count(*) filter (where status = 'pending')::integer,
    'processing', pg_catalog.count(*) filter (where status = 'processing')::integer,
    'succeeded', pg_catalog.count(*) filter (where status = 'succeeded')::integer,
    'failedRetryable', pg_catalog.count(*) filter (where status = 'failed_retryable')::integer,
    'deadLetter', pg_catalog.count(*) filter (where status = 'dead_letter')::integer
  )
  into v_sync_stats
  from public.registration_sync_queue;

  select pg_catalog.jsonb_build_object(
    'pending', pg_catalog.count(*) filter (where status = 'pending')::integer,
    'processing', pg_catalog.count(*) filter (where status = 'processing')::integer,
    'succeeded', pg_catalog.count(*) filter (where status = 'succeeded')::integer,
    'failedRetryable', pg_catalog.count(*) filter (where status = 'failed_retryable')::integer,
    'deadLetter', pg_catalog.count(*) filter (where status = 'dead_letter')::integer
  )
  into v_bg_stats
  from public.background_jobs;

  if pg_catalog.to_regclass('public.email_dispatch_log') is not null then
    select pg_catalog.jsonb_build_object(
      'sent', pg_catalog.count(*) filter (where status = 'sent')::integer,
      'failed', pg_catalog.count(*) filter (where status = 'failed')::integer
    )
    into v_email_stats
    from public.email_dispatch_log
    where created_at >= pg_catalog.now() - interval '24 hours';
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'checkedAt', pg_catalog.now(),
    'totalTeams', coalesce(v_total_teams, 0),
    'totalDelegates', coalesce(v_total_delegates, 0),
    'syncQueue', coalesce(v_sync_stats, '{}'::jsonb),
    'backgroundJobs', coalesce(v_bg_stats, '{}'::jsonb),
    'emailLast24h', coalesce(v_email_stats, '{}'::jsonb)
  );
end;
$$;

revoke execute on function public.get_system_health_snapshot() from public, anon;
grant execute on function public.get_system_health_snapshot() to authenticated, service_role;

analyze public.background_jobs;
notify pgrst, 'reload schema';
