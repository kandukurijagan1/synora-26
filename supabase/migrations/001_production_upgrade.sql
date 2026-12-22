-- ============================================================================
-- MIGRATION 001: PRODUCTION PLATFORM UPGRADE
-- Run this in Supabase SQL Editor:
-- https://supabase.com/dashboard/project/kkxhnsqtigeqgcbljniu/sql/new
-- Safe & idempotent — will not delete existing teams, scores, or access rows.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Upgrade `teams` table with Storage URLs, Submissions, Email Tracking & Password Hash
alter table public.teams
  add column if not exists payment_screenshot_url text,
  add column if not exists college_id_card_url text,
  add column if not exists certificate_emailed_at timestamptz,
  add column if not exists problem_statement_code text,
  add column if not exists team_password text,
  add column if not exists team_password_hash text,
  add column if not exists submission_repo_url text,
  add column if not exists submission_demo_url text,
  add column if not exists submission_deck_url text,
  add column if not exists submission_summary text,
  add column if not exists submission_tech_stack text,
  add column if not exists submitted_at timestamptz,
  add column if not exists submission_edit_unlocked boolean default false;

create index if not exists idx_teams_leader_email on public.teams (lower(leader_email));
create index if not exists idx_teams_checked_in on public.teams (checked_in);
create index if not exists idx_teams_ps_code on public.teams (problem_statement_code);

-- Backfill bcrypt hashes for any existing plaintext team_password rows
update public.teams
set team_password_hash = crypt(upper(trim(team_password)), gen_salt('bf'))
where team_password is not null
  and trim(team_password) <> ''
  and team_password_hash is null;

-- 2. Upgrade `organizer_access` role constraint
alter table public.organizer_access drop constraint if exists organizer_access_role_check;
alter table public.organizer_access
  add constraint organizer_access_role_check
  check (role in ('admin', 'organizer', 'coordinator', 'reception', 'verifier', 'judge'));

-- 3. Upgrade `judge_scores` & `multi_judge_scores`
alter table public.judge_scores
  add column if not exists locked boolean default true;

create index if not exists idx_judge_scores_total on public.judge_scores (total_score desc);

create table if not exists public.multi_judge_scores (
  id uuid primary key default gen_random_uuid(),
  team_id text not null references public.teams(team_id) on delete cascade,
  judge_email text not null,
  judge_name text,
  round text not null default 'finals',
  innovation numeric not null default 0,
  execution numeric not null default 0,
  presentation numeric not null default 0,
  impact numeric not null default 0,
  total_score numeric generated always as (innovation + execution + presentation + impact) stored,
  scores_json jsonb default '{}'::jsonb,
  remarks text,
  locked boolean default true,
  updated_at timestamptz default now(),
  unique (team_id, judge_email)
);

alter table public.multi_judge_scores
  add column if not exists round text not null default 'finals',
  add column if not exists scores_json jsonb default '{}'::jsonb;

create index if not exists idx_multi_judge_team on public.multi_judge_scores (team_id);

-- Backfill any existing legacy judge_scores rows into multi_judge_scores idempotently
insert into public.multi_judge_scores (
  team_id, judge_email, round, innovation, execution, presentation, impact, remarks, locked, updated_at
)
select
  team_id, lower(trim(judge_email)), 'finals', innovation, execution, presentation, impact, remarks, true, coalesce(updated_at, now())
from public.judge_scores
where judge_email is not null
  and trim(judge_email) <> ''
  and judge_email not ilike '%Judge(s)%'
on conflict (team_id, judge_email) do nothing;

-- 3b. Live Event Announcements Table
create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  level text not null default 'info' check (level in ('info', 'warning', 'urgent')),
  created_by text not null,
  active boolean default true,
  created_at timestamptz default now()
);

create index if not exists idx_announcements_active on public.announcements (active, created_at desc);

-- 4. Multi-Event Config Table
create table if not exists public.event_config (
  id text primary key default 'default',
  event_name text not null default 'CRISPR ''26',
  event_title text not null default 'CRISPR Gene Editing Technologies',
  event_subtitle text not null default 'National Level Hands-on Workshop',
  institution text not null default 'SIMATS Engineering',
  department text not null default 'Department of Medical Biotechnology',
  sponsor_full text not null default 'Sponsored by IET - Institute of Engineering and Technology',
  venue text not null default 'RB Seminar Hall, SIMATS Engineering, Chennai',
  event_date text not null default '2026-11-20T09:00:00+05:30',
  date_formatted text not null default 'November 20, 2026 · 09:00 AM IST',
  student_fee numeric not null default 200,
  faculty_fee numeric not null default 500,
  registration_open boolean not null default true,
  leaderboard_frozen boolean not null default false,
  certificate_template_url text default '/certificate-template.png',
  whatsapp_group_url text default '',
  active_round text not null default 'finals',
  submission_deadline text default '',
  updated_at timestamptz default now()
);

insert into public.event_config (id) values ('default') on conflict (id) do nothing;

-- 5. Dynamic Problem Statements with Quotas
create table if not exists public.problem_statements (
  code text primary key,
  title text not null,
  description text default '',
  track text default 'General',
  max_teams integer not null default 20 check (max_teams >= 1),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz default now()
);

insert into public.problem_statements (code, title, description, track, max_teams, sort_order) values
  ('PS-01', 'AI-Driven Early Disease Screening & Diagnostics', 'Build an ML/AI pipeline for early biomarker or imaging-based screening.', 'Healthcare AI', 25, 1),
  ('PS-02', 'Smart Campus Energy & Sustainability Optimizer', 'Monitor and reduce campus energy/water waste with data-driven automation.', 'Sustainability', 25, 2),
  ('PS-03', 'Real-Time Fake News & Deepfake Verification', 'Detect manipulated media or misinformation claims with explainable scoring.', 'Trust & Safety', 25, 3),
  ('PS-04', 'Assistive Tech for Visually / Hearing Impaired', 'Create accessible tools for navigation, speech, or real-time captioning.', 'Accessibility', 25, 4),
  ('PS-05', 'Automated Crop Health & Precision Agriculture', 'Diagnose plant diseases and suggest targeted interventions for farmers.', 'AgriTech', 25, 5),
  ('PS-06', 'Open Innovation (Custom Problem Statement)', 'Propose and solve a high-impact real-world engineering or biotech problem.', 'Open Track', 50, 6)
on conflict (code) do nothing;

-- 6. Dynamic Judging Rubrics
create table if not exists public.judging_rubrics (
  id text primary key,
  key text not null unique,
  label text not null,
  description text default '',
  max_score numeric not null default 25 check (max_score > 0 and max_score <= 100),
  weight numeric not null default 1,
  sort_order integer not null default 0,
  active boolean not null default true
);

insert into public.judging_rubrics (id, key, label, description, max_score, weight, sort_order) values
  ('rub-innov', 'innovation', 'Innovation', 'Originality, novelty, and depth of solution', 25, 1, 1),
  ('rub-exec', 'execution', 'Execution', 'Working prototype quality, engineering & completeness', 25, 1, 2),
  ('rub-pitch', 'presentation', 'Presentation', 'Clarity of demo, pitch structure & Q&A', 25, 1, 3),
  ('rub-impact', 'impact', 'Impact', 'Real-world feasibility, scalability & societal value', 25, 1, 4)
on conflict (id) do nothing;

-- 7. Live Mentor / Help Queue (Teams -> Organizers)
create table if not exists public.mentor_requests (
  id uuid primary key default gen_random_uuid(),
  team_id text not null,
  team_name text not null,
  table_or_location text not null default '',
  category text not null default 'technical' check (category in ('technical', 'pitch', 'hardware', 'general')),
  note text not null default '',
  status text not null default 'open' check (status in ('open', 'claimed', 'resolved')),
  claimed_by text,
  created_at timestamptz default now()
);

create index if not exists idx_mentor_req_status on public.mentor_requests (status, created_at desc);
create index if not exists idx_mentor_req_team_id on public.mentor_requests (team_id, created_at desc);

-- 8. Email Dispatch Log Table
create table if not exists public.email_dispatch_log (
  id uuid primary key default gen_random_uuid(),
  team_id text not null,
  recipient_email text not null,
  provider text not null default 'apps_script',
  status text not null check (status in ('sent', 'failed', 'skipped')),
  error_message text,
  dispatched_by text,
  created_at timestamptz default now()
);

create index if not exists idx_email_log_team on public.email_dispatch_log (team_id, created_at desc);

-- 9. Clean up deprecated WhatsApp OTP Queue table if you no longer need it
-- drop table if exists public.whatsapp_otp_queue;

-- 10. Create Supabase Storage Buckets (event-media & submissions)
insert into storage.buckets (id, name, public)
values ('event-media', 'event-media', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('submissions', 'submissions', true)
on conflict (id) do nothing;

-- 11. Server-Side RPC Functions (SECURITY DEFINER)

create or replace function public.lock_team_problem_statement(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_team record;
  v_max integer;
  v_used integer;
begin
  select * into v_team from public.teams where team_id = p_team_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found.');
  end if;
  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return jsonb_build_object('ok', false, 'message', 'Problem statement is already locked.');
  end if;

  if p_ps_code is not null and trim(p_ps_code) <> '' then
    select max_teams into v_max from public.problem_statements where code = p_ps_code and active = true;
    if v_max is not null then
      select count(*) into v_used
      from public.teams
      where problem_statement_locked = true
        and (problem_statement_code = p_ps_code or problem_statement = p_ps_label);
      if v_used >= v_max then
        return jsonb_build_object('ok', false, 'message', 'This problem statement has reached its maximum team quota.');
      end if;
    end if;
  end if;

  update public.teams
  set problem_statement = p_ps_label,
      problem_statement_code = p_ps_code,
      problem_statement_locked = true,
      problem_statement_locked_at = now()
  where team_id = p_team_id;

  return jsonb_build_object('ok', true, 'message', 'Problem statement locked successfully!');
end;
$$;

create or replace function public.sync_team_password_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.team_password is not null and trim(new.team_password) <> '' then
    new.team_password_hash := crypt(upper(trim(new.team_password)), gen_salt('bf'));
  else
    new.team_password_hash := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_team_password_hash on public.teams;
create trigger trg_sync_team_password_hash
before insert or update of team_password on public.teams
for each row execute function public.sync_team_password_hash();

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
  v_clean_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_clean_pwd text := upper(trim(coalesce(p_password, '')));
  v_team record;
begin
  select * into v_team
  from public.teams
  where (
      upper(team_id) = upper(v_clean_query)
      or lower(team_name) = lower(v_clean_query)
      or lower(leader_email) = lower(v_clean_query)
    )
    and right(regexp_replace(coalesce(leader_phone, ''), '\D', '', 'g'), 10) = v_clean_phone
  order by
    case
      when team_password_hash is not null and crypt(v_clean_pwd, team_password_hash) = team_password_hash then 0
      when team_password is not null and upper(trim(team_password)) = v_clean_pwd then 0
      else 1
    end,
    coalesce(checked_in, false) desc,
    registered_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'message', 'Team not found or Leader Phone does not match.');
  end if;

  if v_team.team_password_hash is not null then
    if crypt(v_clean_pwd, v_team.team_password_hash) <> v_team.team_password_hash then
      return jsonb_build_object('ok', false, 'message', 'Incorrect Entry Ref / Team Password.');
    end if;
  elsif v_team.team_password is not null then
    if upper(trim(v_team.team_password)) <> v_clean_pwd then
      return jsonb_build_object('ok', false, 'message', 'Incorrect Entry Ref / Team Password.');
    end if;
  else
    return jsonb_build_object('ok', false, 'message', 'Team password has not been issued yet.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object('ok', false, 'message', 'Check-in required before logging into Team Portal.');
  end if;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team) - 'team_password' - 'team_password_hash'
  );
end;
$$;

-- Helper: Check if the signed-in Supabase Auth JWT email is an authorized organizer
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

-- Enable RLS on new tables
alter table public.announcements enable row level security;
alter table public.event_config enable row level security;
alter table public.problem_statements enable row level security;
alter table public.judging_rubrics enable row level security;
alter table public.mentor_requests enable row level security;
alter table public.email_dispatch_log enable row level security;
alter table public.multi_judge_scores enable row level security;

-- Explicit Data API grants (separate from RLS)
grant select, insert, update, delete on
  public.announcements,
  public.event_config,
  public.problem_statements,
  public.judging_rubrics,
  public.mentor_requests,
  public.email_dispatch_log,
  public.multi_judge_scores
to anon, authenticated;

-- App policies (pre-OAuth mode; lock down via Strict Production RLS block below after enabling Google Auth)
drop policy if exists "Public access announcements" on public.announcements;
create policy "Public access announcements" on public.announcements for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public read event_config" on public.event_config;
drop policy if exists "Public access event_config" on public.event_config;
create policy "Public access event_config" on public.event_config for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public read problem_statements" on public.problem_statements;
drop policy if exists "Public access problem_statements" on public.problem_statements;
create policy "Public access problem_statements" on public.problem_statements for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public read judging_rubrics" on public.judging_rubrics;
drop policy if exists "Public access judging_rubrics" on public.judging_rubrics;
create policy "Public access judging_rubrics" on public.judging_rubrics for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public access mentor_requests" on public.mentor_requests;
create policy "Public access mentor_requests" on public.mentor_requests for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public access multi_judge_scores" on public.multi_judge_scores;
create policy "Public access multi_judge_scores" on public.multi_judge_scores for all to anon, authenticated using (true) with check (true);

drop policy if exists "Public access email_dispatch_log" on public.email_dispatch_log;
create policy "Public access email_dispatch_log" on public.email_dispatch_log for all to anon, authenticated using (true) with check (true);

-- Storage bucket policies (SELECT + INSERT + UPDATE required for upsert)
drop policy if exists "Public read event-media" on storage.objects;
create policy "Public read event-media" on storage.objects for select using (bucket_id in ('event-media', 'submissions'));

drop policy if exists "Allow upload event-media" on storage.objects;
create policy "Allow upload event-media" on storage.objects for insert with check (bucket_id in ('event-media', 'submissions'));

drop policy if exists "Allow update event-media" on storage.objects;
create policy "Allow update event-media" on storage.objects for update using (bucket_id in ('event-media', 'submissions')) with check (bucket_id in ('event-media', 'submissions'));

-- 12. Enable Supabase Realtime (Postgres Changes) idempotently
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['teams', 'judge_scores', 'multi_judge_scores', 'announcements', 'event_config', 'mentor_requests']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ============================================================================
-- STRICT PRODUCTION RLS (RECOMMENDED ONCE SUPABASE GOOGLE AUTH IS ENABLED!)
-- Enable Google Provider in Supabase Dashboard -> Authentication -> Providers,
-- then uncomment and run the block below to lock down all write/admin policies.
-- ============================================================================
/*
-- Replace open policies with JWT-verified organizer/admin policies:
drop policy if exists "Allow public select on teams" on public.teams;
drop policy if exists "Allow update on teams" on public.teams;
create policy "Staff select teams" on public.teams for select to authenticated
  using (public.auth_has_role(array['admin','organizer','coordinator','reception','verifier','judge']));
create policy "Staff update teams" on public.teams for update to authenticated
  using (public.auth_has_role(array['admin','coordinator','reception','verifier']));

drop policy if exists "Allow insert on organizer_access" on public.organizer_access;
drop policy if exists "Allow update on organizer_access" on public.organizer_access;
drop policy if exists "Allow delete on organizer_access" on public.organizer_access;
create policy "Primary admin manage access" on public.organizer_access for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com');

create policy "Admin manage event_config" on public.event_config for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com');

create policy "Admin manage problem_statements" on public.problem_statements for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com');

create policy "Admin manage judging_rubrics" on public.judging_rubrics for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com');

drop policy if exists "Allow public select on multi_judge_scores" on public.multi_judge_scores;
drop policy if exists "Allow insert on multi_judge_scores" on public.multi_judge_scores;
drop policy if exists "Allow update on multi_judge_scores" on public.multi_judge_scores;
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
create policy "Admin updates locked scores" on public.multi_judge_scores for update to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) = 'kandukurijagan99@gmail.com'
    or (lower(judge_email) = lower(coalesce(auth.jwt() ->> 'email', '')) and locked = false)
  );
*/
