-- ============================================================================
-- CRISPR '26 / SYNORA '26 — CLEAN UNIFIED SUPABASE SCHEMA
-- Run in Supabase SQL Editor for a fresh setup, or run:
-- supabase/migrations/001_production_upgrade.sql to upgrade an existing DB.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. TEAMS
create table if not exists public.teams (
  team_id text primary key,
  team_name text not null,
  track text,
  college text not null,
  college_type text default 'external',
  participant_category text default 'student',
  leader_name text not null,
  leader_email text not null,
  leader_phone text,
  leader_designation text,
  members jsonb default '[]'::jsonb,
  member_details jsonb default '[]'::jsonb,
  checked_in boolean default false,
  checkin_time timestamptz,
  registered_at timestamptz default now(),
  total_fee numeric default 0,
  txn_id text,
  internal_reg_no text,
  payment_screenshot_base64 text,
  payment_screenshot_url text,
  college_id_card_base64 text,
  college_id_card_url text,
  college_id_card_name text,
  verified_by text,
  certificate_status text default 'pending',
  certificate_emailed_at timestamptz,
  problem_statement text,
  problem_statement_code text,
  problem_statement_locked boolean default false,
  problem_statement_locked_at timestamptz,
  team_password text,
  team_password_hash text,
  submission_repo_url text,
  submission_demo_url text,
  submission_deck_url text,
  submission_summary text,
  submission_tech_stack text,
  submitted_at timestamptz
);

create index if not exists idx_teams_leader_email on public.teams (lower(leader_email));
create index if not exists idx_teams_checked_in on public.teams (checked_in);
create index if not exists idx_teams_ps_code on public.teams (problem_statement_code);

alter table public.teams enable row level security;

-- 2. ORGANIZER ACCESS CONTROL
create table if not exists public.organizer_access (
  email text primary key,
  role text not null check (role in ('admin', 'organizer', 'coordinator', 'reception', 'verifier', 'judge')),
  granted_by text not null,
  created_at timestamptz default now()
);

alter table public.organizer_access enable row level security;

insert into public.organizer_access (email, role, granted_by)
values ('kandukurijagan99@gmail.com', 'admin', 'system')
on conflict (email) do nothing;

-- 3. LEGACY AGGREGATED JUDGE SCORES
create table if not exists public.judge_scores (
  team_id text primary key references public.teams(team_id) on delete cascade,
  innovation numeric not null default 0 check (innovation >= 0 and innovation <= 100),
  execution numeric not null default 0 check (execution >= 0 and execution <= 100),
  presentation numeric not null default 0 check (presentation >= 0 and presentation <= 100),
  impact numeric not null default 0 check (impact >= 0 and impact <= 100),
  total_score numeric generated always as (innovation + execution + presentation + impact) stored,
  judge_email text not null,
  remarks text,
  locked boolean default true,
  updated_at timestamptz default now()
);

create index if not exists idx_judge_scores_total on public.judge_scores (total_score desc);
alter table public.judge_scores enable row level security;

-- 4. MULTI-JUDGE SCORES
create table if not exists public.multi_judge_scores (
  id uuid primary key default gen_random_uuid(),
  team_id text not null references public.teams(team_id) on delete cascade,
  judge_email text not null,
  judge_name text,
  round text not null default 'finals',
  innovation numeric not null default 0 check (innovation >= 0 and innovation <= 100),
  execution numeric not null default 0 check (execution >= 0 and execution <= 100),
  presentation numeric not null default 0 check (presentation >= 0 and presentation <= 100),
  impact numeric not null default 0 check (impact >= 0 and impact <= 100),
  total_score numeric generated always as (innovation + execution + presentation + impact) stored,
  scores_json jsonb default '{}'::jsonb,
  remarks text,
  locked boolean default true,
  updated_at timestamptz default now(),
  unique (team_id, judge_email)
);

create index if not exists idx_multi_judge_team on public.multi_judge_scores (team_id);
alter table public.multi_judge_scores enable row level security;

-- 5. LIVE EVENT ANNOUNCEMENTS
create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  level text not null default 'info' check (level in ('info', 'warning', 'urgent')),
  created_by text not null,
  active boolean default true,
  created_at timestamptz default now()
);

alter table public.announcements enable row level security;

-- 6. REUSABLE MULTI-EVENT CONFIG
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
  updated_at timestamptz default now()
);

alter table public.event_config enable row level security;

insert into public.event_config (id) values ('default') on conflict (id) do nothing;

-- 7. DYNAMIC PROBLEM STATEMENTS WITH QUOTAS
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

alter table public.problem_statements enable row level security;

-- 8. DYNAMIC JUDGING RUBRICS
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

alter table public.judging_rubrics enable row level security;

-- 9. LIVE MENTOR / HELP QUEUE (TEAMS -> ORGANIZERS)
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
alter table public.mentor_requests enable row level security;

-- 10. EMAIL DISPATCH LOG (FOR RESEND / BREVO / APPS SCRIPT TRACKING)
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
alter table public.email_dispatch_log enable row level security;
