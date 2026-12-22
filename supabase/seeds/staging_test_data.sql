-- ============================================================================
-- ISOLATED STAGING TEST DATA SEED (`supabase/seeds/staging_test_data.sql`)
--
-- SAFETY NOTICE:
--   Run ONLY on an isolated STAGING Supabase project after applying:
--     1. supabase/schema.sql (or 001_production_upgrade.sql)
--     2. supabase/migrations/002_security_hardening.sql
--   DO NOT run against production or real participant records!
-- ============================================================================

-- Safety check: abort if more than 100 real teams already exist (prevents accidental prod seed)
do $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.teams;
  if v_count > 100 then
    raise exception 'Safety abort: target DB already has % team rows. Only run staging seed on an isolated staging DB.', v_count;
  end if;
end $$;

-- Synthetic organizer accounts (replace with your own staging test emails)
insert into public.organizer_access (email, role, granted_by) values
  ('staging-admin@example.com', 'admin', 'staging-seed'),
  ('staging-judge1@example.com', 'judge', 'staging-seed'),
  ('staging-reception@example.com', 'reception', 'staging-seed'),
  ('staging-verifier@example.com', 'verifier', 'staging-seed')
on conflict (email) do nothing;

-- Ensure default event_config & problem statements exist
insert into public.event_config (
  id, event_name, registration_open, leaderboard_frozen, active_round, submission_deadline
) values (
  'default', 'CRISPR ''26 (STAGING)', true, false, 'finals', '2099-12-31T23:59:59+05:30'
) on conflict (id) do update
set event_name = excluded.event_name,
    submission_deadline = excluded.submission_deadline;

insert into public.problem_statements (code, title, description, track, max_teams, active, sort_order) values
  ('PS-STG-1', 'Staging Test Track A', 'Synthetic problem statement for quota concurrency testing.', 'Test A', 2, true, 1),
  ('PS-STG-2', 'Staging Test Track B', 'Synthetic problem statement for submission testing.', 'Test B', 25, true, 2)
on conflict (code) do nothing;

-- Synthetic test teams (passwords get hashed & cleared by trg_sync_team_password_hash!)
insert into public.teams (
  team_id, team_name, track, college, college_type, participant_category,
  leader_name, leader_email, leader_phone, members, checked_in,
  problem_statement, problem_statement_code, problem_statement_locked,
  certificate_status, team_password
) values
  ('SYN26-STG1-0001', 'Staging Alpha', 'Test A', 'Staging Institute A', 'internal', 'student',
   'Alpha Leader', 'alpha.staging@example.com', '9000000001', '["Alpha Member 2"]'::jsonb, true,
   null, null, false, 'pending', 'CR26-STG001'),
  ('SYN26-STG1-0002', 'Staging Beta', 'Test A', 'Staging Institute B', 'external', 'student',
   'Beta Leader', 'beta.staging@example.com', '9000000002', '["Beta Member 2"]'::jsonb, true,
   'PS-STG-2: Staging Test Track B', 'PS-STG-2', true, 'pending', 'CR26-STG002'),
  ('SYN26-STG1-0003', 'Staging Gamma', 'Test B', 'Staging Institute C', 'external', 'student',
   'Gamma Leader', 'gamma.staging@example.com', '9000000003', '["Gamma Member 2", "Gamma Member 3"]'::jsonb, true,
   'PS-STG-2: Staging Test Track B', 'PS-STG-2', true, 'issued', 'CR26-STG003'),
  ('SYN26-STG1-0004', 'Staging Delta', 'Test A', 'Staging Institute D', 'external', 'student',
   'Delta Leader', 'delta.staging@example.com', '9000000004', '[]'::jsonb, false,
   null, null, false, 'pending', 'CR26-STG004'),
  ('SYN26-STG1-0005', 'Staging Epsilon', 'Test B', 'Staging Institute E', 'internal', 'student',
   'Epsilon Leader', 'epsilon.staging@example.com', '9000000005', '["Epsilon Member 2"]'::jsonb, true,
   null, null, false, 'pending', 'CR26-STG005')
on conflict (team_id) do nothing;

-- Synthetic judge score for Gamma (eligible for certificate email tests)
insert into public.multi_judge_scores (
  team_id, judge_email, judge_name, round, innovation, execution, presentation, impact, remarks, locked
) values (
  'SYN26-STG1-0003', 'staging-judge1@example.com', 'Staging Judge 1', 'finals', 22, 23, 21, 22, 'Synthetic staging score', true
) on conflict (team_id, judge_email) do nothing;
