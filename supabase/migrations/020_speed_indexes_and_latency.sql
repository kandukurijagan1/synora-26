-- ============================================================================
-- Migration 020: Ultra-Speed Composite & Partial Indexes
-- ============================================================================
-- Additive, idempotent, zero-downtime indexes for hot read paths:
--   1. Organizer Present / Pending & College-type tabs sorted by newest first.
--   2. Partial index for External Payment Pending review queue (tiny footprint).
--   3. Partial index for open/in-progress support inbox badge counts.
--   4. Composite index for multi-judge score lookups by (team_id, judge_email).
--   5. Refresh planner statistics & PostgREST schema cache.
-- Safe to re-run multiple times on Postgres 15/16/17.
-- ============================================================================

create index if not exists idx_teams_checked_in_reg_desc
  on public.teams (checked_in, registered_at desc);

create index if not exists idx_teams_college_type_reg_desc
  on public.teams (college_type, registered_at desc);

create index if not exists idx_teams_pay_pending_ext_reg_desc
  on public.teams (registered_at desc)
  where payment_status = 'pending'
    and coalesce(college_type, 'external') <> 'internal';

do $$
begin
  if to_regclass('public.support_tickets') is not null then
    execute $sql$
      create index if not exists idx_support_tickets_open_urgency
        on public.support_tickets (urgency, created_at desc)
        where status in ('open', 'in_progress')
    $sql$;
  end if;

  if to_regclass('public.multi_judge_scores') is not null then
    execute $sql$
      create index if not exists idx_multi_judge_team_email_lower
        on public.multi_judge_scores (team_id, lower(judge_email))
    $sql$;
  end if;
end $$;

analyze public.teams;
do $$
begin
  if to_regclass('public.support_tickets') is not null then
    execute 'analyze public.support_tickets';
  end if;
  if to_regclass('public.multi_judge_scores') is not null then
    execute 'analyze public.multi_judge_scores';
  end if;
  if to_regclass('public.judge_scores') is not null then
    execute 'analyze public.judge_scores';
  end if;
end $$;

notify pgrst, 'reload schema';
