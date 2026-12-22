-- ============================================================================
-- MIGRATION 002: SECURITY HARDENING & STRICT PRODUCTION RLS
-- Reversible, idempotent migration — preserves ALL existing teams & scores.
--
-- PREREQUISITE BEFORE RUNNING IN PRODUCTION:
--   1. Enable Google OAuth Provider in Supabase Dashboard -> Authentication -> Providers
--   2. Confirm your primary admin email exists in `public.organizer_access` with role = 'admin'
--   3. Redeploy `send-certificate-email` Edge Function WITH JWT verification enabled
--
-- DO NOT run the password-cleanup UPDATE at the bottom until you confirm every
-- active team has a populated `team_password_hash`.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Ensure latest columns, RLS enabled on all 11 tables & performance indexes
alter table public.teams
  add column if not exists submission_edit_unlocked boolean default false;

alter table public.event_config
  add column if not exists submission_deadline text default '';

-- Functional & partial indexes to prevent sequential scans under 500+ concurrent users
create index if not exists idx_teams_team_id_upper on public.teams (upper(team_id));
create index if not exists idx_teams_team_name_lower on public.teams (lower(team_name));
create index if not exists idx_teams_leader_phone_last10
  on public.teams (right(regexp_replace(coalesce(leader_phone, ''), '\D', '', 'g'), 10));
create index if not exists idx_teams_ps_locked_code
  on public.teams (problem_statement_code) where problem_statement_locked = true;
create index if not exists idx_multi_judge_email_lower on public.multi_judge_scores (lower(judge_email));

alter table public.teams enable row level security;
alter table public.organizer_access enable row level security;
alter table public.judge_scores enable row level security;
alter table public.multi_judge_scores enable row level security;
alter table public.announcements enable row level security;
alter table public.event_config enable row level security;
alter table public.problem_statements enable row level security;
alter table public.judging_rubrics enable row level security;
alter table public.mentor_requests enable row level security;
alter table public.email_dispatch_log enable row level security;

-- 2. Immutable Security Audit Log Table
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_email text,
  actor_role text,
  action text not null,
  target_type text,
  target_id text,
  details jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

create index if not exists idx_audit_logs_created_at on public.audit_logs (created_at desc);
create index if not exists idx_audit_logs_target on public.audit_logs (target_type, target_id);
alter table public.audit_logs enable row level security;

-- 3. Ensure `auth_has_role` helper is locked down cleanly
create or replace function public.auth_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organizer_access oa
    where lower(oa.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and oa.role = any(p_roles)
  );
$$;

revoke execute on function public.auth_has_role(text[]) from public, anon;
grant execute on function public.auth_has_role(text[]) to authenticated, service_role;

-- 4. Hash-only Team Password Trigger (SEC-011)
-- Backfill bcrypt hashes for any remaining plaintext rows first
update public.teams
set team_password_hash = crypt(upper(trim(team_password)), gen_salt('bf'))
where team_password is not null
  and trim(team_password) <> ''
  and team_password_hash is null;

create or replace function public.sync_team_password_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.team_password is not null and trim(new.team_password) <> '' then
    new.team_password_hash := crypt(upper(trim(new.team_password)), gen_salt('bf'));
    -- Clear plaintext column on write so only bcrypt hash is retained at rest
    new.team_password := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.sync_team_password_hash() from public, anon, authenticated;

drop trigger if exists trg_sync_team_password_hash on public.teams;
create trigger trg_sync_team_password_hash
before insert or update of team_password on public.teams
for each row execute function public.sync_team_password_hash();

-- 5. Hardened & CPU-Optimized Team Login RPC (bcrypt-only, indexed lookup, no ORDER BY crypt())
create or replace function public.verify_team_login(
  p_query text,
  p_password text,
  p_phone text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_query text := trim(coalesce(p_query, ''));
  v_upper_query text := upper(trim(coalesce(p_query, '')));
  v_lower_query text := lower(trim(coalesce(p_query, '')));
  v_clean_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_clean_pwd text := upper(trim(coalesce(p_password, '')));
  v_candidate record;
  v_matched record;
  v_authenticated boolean := false;
begin
  if v_clean_query = '' or length(v_clean_phone) < 10 or v_clean_pwd = '' then
    return jsonb_build_object('ok', false, 'message', 'Team identifier, Entry Ref, and 10-digit phone are required.');
  end if;

  -- Index-backed lookup first; evaluate bcrypt only on up to 3 phone+identifier matches
  for v_candidate in
    select *
    from public.teams
    where right(regexp_replace(coalesce(leader_phone, ''), '\D', '', 'g'), 10) = v_clean_phone
      and (
        upper(team_id) = v_upper_query
        or lower(team_name) = v_lower_query
        or lower(leader_email) = v_lower_query
      )
    order by coalesce(checked_in, false) desc, registered_at desc nulls last
    limit 3
  loop
    if v_candidate.team_password_hash is not null
       and crypt(v_clean_pwd, v_candidate.team_password_hash) = v_candidate.team_password_hash then
      v_matched := v_candidate;
      v_authenticated := true;
      exit;
    end if;
  end loop;

  if not v_authenticated then
    return jsonb_build_object('ok', false, 'message', 'Invalid team credentials.');
  end if;

  if not coalesce(v_matched.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Check-in required before logging into Team Portal.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_matched) - 'team_password' - 'team_password_hash'
  );
end;
$$;

revoke execute on function public.verify_team_login(text, text, text) from public;
grant execute on function public.verify_team_login(text, text, text) to anon, authenticated, service_role;

-- 5a. Service-role-only helper for Edge Functions (`upload-registration-doc`) to verify pending team ownership
create or replace function public.verify_team_upload_secret(
  p_team_id text,
  p_team_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_clean_pwd text := upper(trim(coalesce(p_team_password, '')));
begin
  if v_clean_pwd = '' then
    return false;
  end if;
  select team_password_hash into v_hash
  from public.teams
  where team_id = upper(trim(coalesce(p_team_id, '')));
  if v_hash is null then
    return false;
  end if;
  return crypt(v_clean_pwd, v_hash) = v_hash;
end;
$$;

revoke execute on function public.verify_team_upload_secret(text, text) from public, anon, authenticated;
grant execute on function public.verify_team_upload_secret(text, text) to service_role;

-- 5b. Data-Minimized Public Digital Pass Lookup RPC (works safely under strict RLS)
create or replace function public.get_public_pass(p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := trim(coalesce(p_query, ''));
  v_upper text := upper(v_raw);
  v_lower text := lower(v_raw);
  v_team record;
  v_masked_email text;
  v_masked_phone text;
  v_at integer;
  v_digits text;
begin
  if v_raw = '' then
    return jsonb_build_object('ok', false, 'message', 'Pass ID or email is required.');
  end if;

  select
    team_id, team_name, track, college, college_type, participant_category,
    leader_name, leader_email, leader_phone, leader_designation,
    members, checked_in, checkin_time, registered_at,
    certificate_status, problem_statement_locked
  into v_team
  from public.teams
  where upper(team_id) = v_upper
     or lower(leader_email) = v_lower
     or lower(team_name) = v_lower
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

-- 6. Hardened Problem Statement Lock RPC (SEC-006: Ownership + Concurrency Lock!)
-- Revoke legacy unauthenticated 3-arg overload if present
do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lock_team_problem_statement'
      and pg_get_function_identity_arguments(p.oid) = 'p_team_id text, p_ps_code text, p_ps_label text'
  ) then
    revoke execute on function public.lock_team_problem_statement(text, text, text) from public, anon, authenticated;
  end if;
end $$;

create or replace function public.lock_team_problem_statement_verified(
  p_team_id text,
  p_ps_code text,
  p_ps_label text,
  p_team_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team record;
  v_ps record;
  v_used integer;
  v_is_admin boolean := public.auth_has_role(array['admin']);
begin
  -- Verify team row with exclusive lock
  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  -- Ownership / authorization check
  if not v_is_admin then
    if p_team_password is null or trim(p_team_password) = '' then
      return jsonb_build_object('ok', false, 'message', 'Team Entry Ref verification is required to lock a problem statement.');
    end if;
    if v_team.team_password_hash is null or crypt(upper(trim(p_team_password)), v_team.team_password_hash) <> v_team.team_password_hash then
      return jsonb_build_object('ok', false, 'message', 'Unauthorized: invalid team credentials.');
    end if;
  end if;

  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  -- Serialize concurrent quota checks on this problem statement code
  perform pg_advisory_xact_lock(hashtext('ps_quota_' || coalesce(p_ps_code, '')));

  select * into v_ps
  from public.problem_statements
  where code = p_ps_code and active = true
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select count(*) into v_used
  from public.teams
  where problem_statement_locked = true
    and problem_statement_code = v_ps.code;

  if v_used >= v_ps.max_teams then
    return jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(trim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = now()
  where team_id = p_team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    coalesce(auth.jwt() ->> 'email', v_team.leader_email),
    case when v_is_admin then 'admin' else 'team' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    p_team_id,
    jsonb_build_object('ps_code', v_ps.code)
  );

  return jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$$;

revoke execute on function public.lock_team_problem_statement_verified(text, text, text, text) from public;
grant execute on function public.lock_team_problem_statement_verified(text, text, text, text) to anon, authenticated, service_role;

-- 7. Server-Side Project Submission RPC (SEC-013: No client bypassDeadline/editUnlocked!)
create or replace function public.submit_team_project(
  p_team_id text,
  p_repo_url text,
  p_demo_url text,
  p_deck_url text,
  p_summary text,
  p_tech_stack text,
  p_team_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team record;
  v_deadline_raw text;
  v_deadline_ts timestamptz;
  v_is_admin boolean := public.auth_has_role(array['admin']);
  v_repo text := nullif(trim(coalesce(p_repo_url, '')), '');
  v_demo text := nullif(trim(coalesce(p_demo_url, '')), '');
  v_deck text := nullif(trim(coalesce(p_deck_url, '')), '');
  v_summary text := trim(coalesce(p_summary, ''));
  v_stack text := nullif(trim(coalesce(p_tech_stack, '')), '');
  v_now timestamptz := now();
begin
  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;

  if not v_is_admin then
    if p_team_password is null or trim(p_team_password) = '' then
      return jsonb_build_object('ok', false, 'message', 'Team verification required to submit project.');
    end if;
    if v_team.team_password_hash is null or crypt(upper(trim(p_team_password)), v_team.team_password_hash) <> v_team.team_password_hash then
      return jsonb_build_object('ok', false, 'message', 'Unauthorized: invalid team credentials.');
    end if;
  end if;

  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  -- Enforce one-time submission lock on the server
  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return jsonb_build_object('ok', false, 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  -- Enforce deadline on the server
  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    select submission_deadline into v_deadline_raw from public.event_config where id = 'default';
    if v_deadline_raw is not null and trim(v_deadline_raw) <> '' then
      begin
        v_deadline_ts := v_deadline_raw::timestamptz;
        if v_now > v_deadline_ts then
          return jsonb_build_object('ok', false, 'message', 'Submission deadline has passed. Contact the Admin to unlock editing.');
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  if v_repo is null and v_demo is null and v_deck is null then
    return jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or length(v_summary) > 4000 then
    return jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;

  -- Strict URL scheme allowlist (http/https only)
  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://') then
    return jsonb_build_object('ok', false, 'message', 'All submitted URLs must start with http:// or https://.');
  end if;

  update public.teams
  set submission_repo_url = v_repo,
      submission_demo_url = v_demo,
      submission_deck_url = v_deck,
      submission_summary = v_summary,
      submission_tech_stack = v_stack,
      submitted_at = v_now,
      submission_edit_unlocked = false
  where team_id = p_team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    coalesce(auth.jwt() ->> 'email', v_team.leader_email),
    case when v_is_admin then 'admin' else 'team' end,
    'PROJECT_SUBMISSION',
    'team',
    p_team_id,
    jsonb_build_object('has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null)
  );

  return jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$$;

revoke execute on function public.submit_team_project(text, text, text, text, text, text, text) from public;
grant execute on function public.submit_team_project(text, text, text, text, text, text, text) to anon, authenticated, service_role;

-- 8. Rate-Limited Mentor Request RPC (SEC-014)
create or replace function public.create_mentor_request_verified(
  p_team_id text,
  p_table_or_location text,
  p_category text,
  p_note text,
  p_team_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_team record;
  v_open_count integer;
  v_row public.mentor_requests%rowtype;
  v_cat text := lower(trim(coalesce(p_category, 'technical')));
begin
  if v_cat not in ('technical', 'pitch', 'hardware', 'general') then
    v_cat := 'general';
  end if;

  select * into v_team from public.teams where team_id = p_team_id;
  if not found or not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Checked-in team record not found.');
  end if;

  if not public.auth_has_role(array['admin', 'coordinator']) then
    if p_team_password is null or v_team.team_password_hash is null
       or crypt(upper(trim(p_team_password)), v_team.team_password_hash) <> v_team.team_password_hash then
      return jsonb_build_object('ok', false, 'message', 'Unauthorized: invalid team verification.');
    end if;
  end if;

  select count(*) into v_open_count
  from public.mentor_requests
  where team_id = p_team_id and status in ('open', 'claimed');

  if v_open_count >= 3 then
    return jsonb_build_object('ok', false, 'message', 'You already have 3 active mentor requests. Wait for one to be resolved.');
  end if;

  insert into public.mentor_requests (team_id, team_name, table_or_location, category, note, status)
  values (
    v_team.team_id,
    v_team.team_name,
    coalesce(nullif(left(trim(coalesce(p_table_or_location, '')), 80), ''), 'Main Hall'),
    v_cat,
    left(trim(coalesce(p_note, '')), 600),
    'open'
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'item', to_jsonb(v_row), 'message', 'Mentor request sent!');
end;
$$;

revoke execute on function public.create_mentor_request_verified(text, text, text, text, text) from public;
grant execute on function public.create_mentor_request_verified(text, text, text, text, text) to anon, authenticated, service_role;

-- 9. Strict Row-Level Security Policies (SEC-003)
-- Remove unrestricted public FOR ALL grants & policies
revoke insert, update, delete on
  public.announcements,
  public.event_config,
  public.problem_statements,
  public.judging_rubrics,
  public.mentor_requests,
  public.email_dispatch_log,
  public.multi_judge_scores,
  public.judge_scores,
  public.organizer_access,
  public.audit_logs
from anon;

revoke select, update, delete on public.teams from anon;
grant insert on public.teams to anon;
grant select on public.announcements, public.event_config, public.problem_statements, public.judging_rubrics to anon, authenticated;
grant select, insert, update, delete on
  public.teams,
  public.organizer_access,
  public.judge_scores,
  public.multi_judge_scores,
  public.announcements,
  public.event_config,
  public.problem_statements,
  public.judging_rubrics,
  public.mentor_requests,
  public.email_dispatch_log,
  public.audit_logs
to authenticated;

-- Drop old permissive policies
drop policy if exists "Public access announcements" on public.announcements;
drop policy if exists "Public access event_config" on public.event_config;
drop policy if exists "Public access problem_statements" on public.problem_statements;
drop policy if exists "Public access judging_rubrics" on public.judging_rubrics;
drop policy if exists "Public access mentor_requests" on public.mentor_requests;
drop policy if exists "Public access multi_judge_scores" on public.multi_judge_scores;
drop policy if exists "Public access email_dispatch_log" on public.email_dispatch_log;
drop policy if exists "Allow public select on teams" on public.teams;
drop policy if exists "Allow update on teams" on public.teams;
drop policy if exists "Allow insert on organizer_access" on public.organizer_access;
drop policy if exists "Allow update on organizer_access" on public.organizer_access;
drop policy if exists "Allow delete on organizer_access" on public.organizer_access;

-- announcements: anon reads active only; staff writes
drop policy if exists "Public read active announcements" on public.announcements;
drop policy if exists "Staff read announcements" on public.announcements;
drop policy if exists "Admin insert announcements" on public.announcements;
drop policy if exists "Admin update announcements" on public.announcements;
drop policy if exists "Admin delete announcements" on public.announcements;
create policy "Public read active announcements" on public.announcements for select to anon using (active = true);
create policy "Staff read announcements" on public.announcements for select to authenticated
  using (active = true or public.auth_has_role(array['admin','coordinator']));
create policy "Admin insert announcements" on public.announcements for insert to authenticated
  with check (public.auth_has_role(array['admin','coordinator']));
create policy "Admin update announcements" on public.announcements for update to authenticated
  using (public.auth_has_role(array['admin','coordinator']))
  with check (public.auth_has_role(array['admin','coordinator']));
create policy "Admin delete announcements" on public.announcements for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- event_config: public read; admin write
drop policy if exists "Public read event_config" on public.event_config;
drop policy if exists "Admin insert event_config" on public.event_config;
drop policy if exists "Admin update event_config" on public.event_config;
drop policy if exists "Admin delete event_config" on public.event_config;
create policy "Public read event_config" on public.event_config for select to anon, authenticated using (true);
create policy "Admin insert event_config" on public.event_config for insert to authenticated
  with check (public.auth_has_role(array['admin']));
create policy "Admin update event_config" on public.event_config for update to authenticated
  using (public.auth_has_role(array['admin']))
  with check (public.auth_has_role(array['admin']));
create policy "Admin delete event_config" on public.event_config for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- problem_statements: public read active; admin write
drop policy if exists "Public read active problem_statements" on public.problem_statements;
drop policy if exists "Staff read problem_statements" on public.problem_statements;
drop policy if exists "Admin insert problem_statements" on public.problem_statements;
drop policy if exists "Admin update problem_statements" on public.problem_statements;
drop policy if exists "Admin delete problem_statements" on public.problem_statements;
create policy "Public read active problem_statements" on public.problem_statements for select to anon using (active = true);
create policy "Staff read problem_statements" on public.problem_statements for select to authenticated using (true);
create policy "Admin insert problem_statements" on public.problem_statements for insert to authenticated
  with check (public.auth_has_role(array['admin']));
create policy "Admin update problem_statements" on public.problem_statements for update to authenticated
  using (public.auth_has_role(array['admin']))
  with check (public.auth_has_role(array['admin']));
create policy "Admin delete problem_statements" on public.problem_statements for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- judging_rubrics: public read active; admin write
drop policy if exists "Public read active judging_rubrics" on public.judging_rubrics;
drop policy if exists "Staff read judging_rubrics" on public.judging_rubrics;
drop policy if exists "Admin insert judging_rubrics" on public.judging_rubrics;
drop policy if exists "Admin update judging_rubrics" on public.judging_rubrics;
drop policy if exists "Admin delete judging_rubrics" on public.judging_rubrics;
create policy "Public read active judging_rubrics" on public.judging_rubrics for select to anon using (active = true);
create policy "Staff read judging_rubrics" on public.judging_rubrics for select to authenticated using (true);
create policy "Admin insert judging_rubrics" on public.judging_rubrics for insert to authenticated
  with check (public.auth_has_role(array['admin']));
create policy "Admin update judging_rubrics" on public.judging_rubrics for update to authenticated
  using (public.auth_has_role(array['admin']))
  with check (public.auth_has_role(array['admin']));
create policy "Admin delete judging_rubrics" on public.judging_rubrics for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- mentor_requests: creation via verified RPC; staff read/update
drop policy if exists "Staff read mentor_requests" on public.mentor_requests;
drop policy if exists "Staff update mentor_requests" on public.mentor_requests;
drop policy if exists "Admin delete mentor_requests" on public.mentor_requests;
create policy "Staff read mentor_requests" on public.mentor_requests for select to authenticated
  using (public.auth_has_role(array['admin','coordinator','reception','judge']));
create policy "Staff update mentor_requests" on public.mentor_requests for update to authenticated
  using (public.auth_has_role(array['admin','coordinator']))
  with check (public.auth_has_role(array['admin','coordinator']));
create policy "Admin delete mentor_requests" on public.mentor_requests for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- multi_judge_scores: judge owns own rows; admin/verifier/coordinator read all
drop policy if exists "Judge reads own or staff reads all scores" on public.multi_judge_scores;
drop policy if exists "Judge inserts own score" on public.multi_judge_scores;
drop policy if exists "Admin or unlocked owner updates score" on public.multi_judge_scores;
drop policy if exists "Admin deletes score" on public.multi_judge_scores;
create policy "Judge reads own or staff reads all scores" on public.multi_judge_scores for select to authenticated
  using (
    lower(judge_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    or public.auth_has_role(array['admin','coordinator','verifier'])
  );
create policy "Judge inserts own score" on public.multi_judge_scores for insert to authenticated
  with check (
    public.auth_has_role(array['admin','judge'])
    and lower(judge_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
create policy "Admin or unlocked owner updates score" on public.multi_judge_scores for update to authenticated
  using (
    public.auth_has_role(array['admin'])
    or (lower(judge_email) = lower(coalesce(auth.jwt() ->> 'email', '')) and locked = false)
  )
  with check (
    public.auth_has_role(array['admin'])
    or (lower(judge_email) = lower(coalesce(auth.jwt() ->> 'email', '')) and locked = false)
  );
create policy "Admin deletes score" on public.multi_judge_scores for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- email_dispatch_log: staff read, admin/verifier write
drop policy if exists "Staff read email_dispatch_log" on public.email_dispatch_log;
drop policy if exists "Admin insert email_dispatch_log" on public.email_dispatch_log;
create policy "Staff read email_dispatch_log" on public.email_dispatch_log for select to authenticated
  using (public.auth_has_role(array['admin','verifier','coordinator']));
create policy "Admin insert email_dispatch_log" on public.email_dispatch_log for insert to authenticated
  with check (public.auth_has_role(array['admin','verifier']));

-- organizer_access: authenticated users read self; admin manages all
drop policy if exists "Users read own access row" on public.organizer_access;
drop policy if exists "Admin manage access insert" on public.organizer_access;
drop policy if exists "Admin manage access update" on public.organizer_access;
drop policy if exists "Admin manage access delete" on public.organizer_access;
create policy "Users read own access row" on public.organizer_access for select to authenticated
  using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) or public.auth_has_role(array['admin']));
create policy "Admin manage access insert" on public.organizer_access for insert to authenticated
  with check (public.auth_has_role(array['admin']));
create policy "Admin manage access update" on public.organizer_access for update to authenticated
  using (public.auth_has_role(array['admin']))
  with check (public.auth_has_role(array['admin']));
create policy "Admin manage access delete" on public.organizer_access for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- legacy judge_scores: staff read; admin write
drop policy if exists "Allow public select on judge_scores" on public.judge_scores;
drop policy if exists "Allow insert on judge_scores" on public.judge_scores;
drop policy if exists "Allow update on judge_scores" on public.judge_scores;
drop policy if exists "Staff read judge_scores" on public.judge_scores;
drop policy if exists "Admin insert judge_scores" on public.judge_scores;
drop policy if exists "Admin update judge_scores" on public.judge_scores;
drop policy if exists "Admin delete judge_scores" on public.judge_scores;
create policy "Staff read judge_scores" on public.judge_scores for select to authenticated
  using (public.auth_has_role(array['admin','coordinator','verifier','judge']));
create policy "Admin insert judge_scores" on public.judge_scores for insert to authenticated
  with check (public.auth_has_role(array['admin']));
create policy "Admin update judge_scores" on public.judge_scores for update to authenticated
  using (public.auth_has_role(array['admin']))
  with check (public.auth_has_role(array['admin']));
create policy "Admin delete judge_scores" on public.judge_scores for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- teams: staff reads/updates; admin deletes; public registration cannot self-check-in or self-certify
drop policy if exists "Allow public insert on teams" on public.teams;
drop policy if exists "Public register pending team" on public.teams;
drop policy if exists "Staff insert teams" on public.teams;
drop policy if exists "Staff select teams" on public.teams;
drop policy if exists "Staff update teams" on public.teams;
drop policy if exists "Admin delete teams" on public.teams;
create policy "Public register pending team" on public.teams for insert to anon
  with check (
    coalesce(checked_in, false) = false
    and coalesce(problem_statement_locked, false) = false
    and coalesce(certificate_status, 'pending') = 'pending'
    and submitted_at is null
  );
create policy "Staff insert teams" on public.teams for insert to authenticated
  with check (public.auth_has_role(array['admin','coordinator']));
create policy "Staff select teams" on public.teams for select to authenticated
  using (public.auth_has_role(array['admin','organizer','coordinator','reception','verifier','judge']));
create policy "Staff update teams" on public.teams for update to authenticated
  using (public.auth_has_role(array['admin','coordinator','reception','verifier']))
  with check (public.auth_has_role(array['admin','coordinator','reception','verifier']));
create policy "Admin delete teams" on public.teams for delete to authenticated
  using (public.auth_has_role(array['admin']));

-- audit_logs: admin read-only (inserts via SECURITY DEFINER RPCs or service_role)
drop policy if exists "Admin read audit_logs" on public.audit_logs;
create policy "Admin read audit_logs" on public.audit_logs for select to authenticated
  using (public.auth_has_role(array['admin']));

-- 10. Storage Bucket Hardening (SEC-012)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipts',
  'receipts',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']
where id = 'event-media';

update storage.buckets
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg']
where id = 'submissions';

drop policy if exists "Public read event-media" on storage.objects;
drop policy if exists "Allow upload event-media" on storage.objects;
drop policy if exists "Allow update event-media" on storage.objects;
drop policy if exists "Public read event-media images" on storage.objects;
drop policy if exists "Admin write event-media" on storage.objects;
drop policy if exists "Admin update event-media" on storage.objects;
drop policy if exists "Staff read private receipts" on storage.objects;
drop policy if exists "Staff read private submissions" on storage.objects;

create policy "Public read event-media images" on storage.objects for select
  using (bucket_id = 'event-media');
create policy "Admin write event-media" on storage.objects for insert to authenticated
  with check (bucket_id = 'event-media' and public.auth_has_role(array['admin']));
create policy "Admin update event-media" on storage.objects for update to authenticated
  using (bucket_id = 'event-media' and public.auth_has_role(array['admin']))
  with check (bucket_id = 'event-media' and public.auth_has_role(array['admin']));

create policy "Staff read private receipts" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.auth_has_role(array['admin','coordinator','verifier']));
create policy "Staff read private submissions" on storage.objects for select to authenticated
  using (bucket_id = 'submissions' and public.auth_has_role(array['admin','coordinator','verifier','judge']));

-- ============================================================================
-- OPTIONAL FINAL CLEANUP (Run ONLY after verifying every team has a bcrypt hash):
--   update public.teams set team_password = null where team_password_hash is not null;
--
-- ROLLBACK NOTE:
--   To temporarily restore legacy policies while testing OAuth setup, re-run the
--   policy grant statements from `001_production_upgrade.sql` inside a staging DB.
-- ============================================================================
