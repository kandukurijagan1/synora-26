-- ============================================================================
-- Migration 025: Customizable Multi-Round Evaluation System (1 to N Rounds)
-- ============================================================================
-- Safe, additive, idempotent migration for Postgres 15/16/17:
--   1. Normalizes any legacy 'finals' rows in multi_judge_scores & event_config
--      to 'round1' so zero historical scores are lost.
--   2. Replaces unique(team_id, judge_email) with
--      unique(team_id, judge_email, round) so every judge can score the same
--      team independently in Round 1, Round 2, Round 3, Round 4, ... (any N!).
--   3. Adds check(round ~ '^round[1-9][0-9]*$') + covering index matching
--      hot (round, team_id, lower(judge_email)) queries.
--   4. Adds evaluation_rounds_json jsonb on public.event_config storing the
--      organizer's custom list of rounds (2, 3, 4, or up to 10+ rounds),
--      labels, subtitles, weights, active flags, and shortlistedTeamIds.
--   5. Upgrades public.get_public_leaderboard() to dynamically compute weighted
--      overallScore + per-round roundAverages JSON across all configured rounds
--      while staying strictly zero-PII and honoring leaderboard_frozen.
-- ============================================================================

-- 1. Normalize legacy 'finals' round marker to 'round1' idempotently
update public.multi_judge_scores
set round = 'round1'
where round is null
   or btrim(round) = ''
   or lower(btrim(round)) = 'finals';

update public.event_config
set active_round = 'round1'
where active_round is null
   or btrim(active_round) = ''
   or lower(btrim(active_round)) = 'finals';

alter table public.multi_judge_scores
  alter column round set default 'round1';

-- 2. Replace 2-column unique constraint with 3-column (team_id, judge_email, round)
alter table public.multi_judge_scores
  drop constraint if exists multi_judge_scores_team_id_judge_email_key;

alter table public.multi_judge_scores
  drop constraint if exists chk_multi_judge_round;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'multi_judge_scores_team_judge_round_key'
      and conrelid = 'public.multi_judge_scores'::regclass
  ) then
    alter table public.multi_judge_scores
      add constraint multi_judge_scores_team_judge_round_key
      unique (team_id, judge_email, round);
  end if;

  alter table public.multi_judge_scores
    add constraint chk_multi_judge_round
    check (round ~ '^round[1-9][0-9]*$');
end $$;

-- 3. Speed index aligned to (round, team_id, lower(judge_email)) lookups
create index if not exists idx_multi_judge_round_team_email
  on public.multi_judge_scores (round, team_id, lower(judge_email));

-- 4. Store customizable N-round labels, weights & shortlists on event_config
alter table public.event_config
  add column if not exists evaluation_rounds_json jsonb not null default jsonb_build_array(
    jsonb_build_object(
      'id', 'round1',
      'label', 'Round 1',
      'subtitle', 'Ideation & Screening',
      'weight', 20,
      'active', true,
      'shortlistedTeamIds', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', 'round2',
      'label', 'Round 2',
      'subtitle', 'Prototype & Mid-Review',
      'weight', 30,
      'active', false,
      'shortlistedTeamIds', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', 'round3',
      'label', 'Round 3',
      'subtitle', 'Grand Finale Pitch',
      'weight', 50,
      'active', false,
      'shortlistedTeamIds', '[]'::jsonb
    )
  );

alter table public.event_config
  alter column active_round set default 'round1';

-- 5. Upgrade zero-PII public stage leaderboard dynamically for ANY number of rounds
create or replace function public.get_public_leaderboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_frozen boolean := false;
  v_active_round text := 'round1';
  v_rounds jsonb := '[]'::jsonb;
  v_rows jsonb;
begin
  select
    coalesce(leaderboard_frozen, false),
    coalesce(nullif(lower(btrim(active_round)), ''), 'round1'),
    coalesce(evaluation_rounds_json, '[]'::jsonb)
  into v_frozen, v_active_round, v_rounds
  from public.event_config
  where id = 'default'
  limit 1;

  if v_active_round !~ '^round[1-9][0-9]*$' then
    v_active_round := 'round1';
  end if;

  if v_frozen then
    return '[]'::jsonb;
  end if;

  with cfg_rounds as (
    select
      lower(btrim(elem ->> 'id')) as round_id,
      greatest(0, coalesce(nullif(elem ->> 'weight', '')::numeric, 0)) as weight
    from jsonb_array_elements(
      case when jsonb_typeof(v_rounds) = 'array' then v_rounds else '[]'::jsonb end
    ) as elem
    where lower(btrim(coalesce(elem ->> 'id', ''))) ~ '^round[1-9][0-9]*$'
  ),
  per_team_round as (
    select
      t.team_id,
      t.team_name,
      t.college,
      coalesce(t.problem_statement, '') as problem_statement,
      s.round as round_id,
      count(s.id)::int as judge_cnt,
      avg(s.total_score)::numeric as round_avg,
      coalesce(cr.weight, 0) as round_weight
    from public.multi_judge_scores s
    join public.teams t on t.team_id = s.team_id
    left join cfg_rounds cr on cr.round_id = s.round
    where (not exists (select 1 from cfg_rounds)) or cr.round_id is not null
    group by t.team_id, t.team_name, t.college, t.problem_statement, s.round, cr.weight
  ),
  team_agg as (
    select
      team_id,
      team_name,
      college,
      problem_statement,
      sum(judge_cnt)::int as total_evals,
      coalesce(sum(judge_cnt) filter (where round_id = v_active_round), 0)::int as active_cnt,
      jsonb_object_agg(round_id, round(round_avg, 1)) as round_averages,
      max(round(round_avg, 1)) filter (where round_id = 'round1') as round1_avg,
      max(round(round_avg, 1)) filter (where round_id = 'round2') as round2_avg,
      max(round(round_avg, 1)) filter (where round_id = 'round3') as round3_avg,
      case
        when sum(round_weight) > 0 then
          round(sum(round_avg * round_weight) / sum(round_weight), 1)
        else
          round(avg(round_avg), 1)
      end as overall_score
    from per_team_round
    group by team_id, team_name, college, problem_statement
  )
  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'teamId', team_id,
      'teamName', team_name,
      'college', college,
      'problemStatement', problem_statement,
      'judgeCount', case when active_cnt > 0 then active_cnt else total_evals end,
      'avgScore', coalesce(overall_score, 0),
      'overallScore', coalesce(overall_score, 0),
      'roundAverages', round_averages,
      'round1Avg', round1_avg,
      'round2Avg', round2_avg,
      'round3Avg', round3_avg,
      'activeRound', v_active_round
    ) as row_obj
    from team_agg
    order by coalesce(overall_score, 0) desc, team_name asc
  ) ranked;

  return v_rows;
end;
$$;

revoke execute on function public.get_public_leaderboard() from public;
grant execute on function public.get_public_leaderboard() to anon, authenticated, service_role;

analyze public.multi_judge_scores;
notify pgrst, 'reload schema';
