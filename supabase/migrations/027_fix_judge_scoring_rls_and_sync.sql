-- ============================================================================
-- Migration 027: Fix Judge Score RLS (Admin Proxy) + Atomic Legacy Sync Trigger
-- ============================================================================
-- Fixes 4 critical issues found during end-to-end scoring audit:
--   1. INSERT RLS policy on public.multi_judge_scores blocked Admin Proxy
--      score entry for another judge's slot (`42501`). Now admins can insert
--      into any judge slot while judges stay strictly isolated to their own
--      authenticated email.
--   2. Client-side syncAggregatedScoreToLegacy() silently failed for non-admin
--      judges (RLS blocked judge_scores upsert + hid other judges' rows).
--      Replaced with an atomic AFTER INSERT/UPDATE/DELETE SECURITY DEFINER
--      trigger that always recomputes the true multi-judge aggregate.
--   3. Normalizes team_id (UPPER), judge_email (lower), and round (lower) on
--      every write so duplicate/mismatched casing can never split records.
--   4. Adds safe 0..25 per-criterion bounds check on multi_judge_scores so a
--      crafted payload can never store an invalid criterion value.
-- Safe, additive, idempotent, zero-downtime.
-- ============================================================================

-- 1. Fix INSERT policy so Admin Proxy works while judges stay strictly isolated
drop policy if exists "Judge inserts own score" on public.multi_judge_scores;
create policy "Judge inserts own score"
  on public.multi_judge_scores
  for insert
  to authenticated
  with check (
    public.auth_has_role(array['admin'::text])
    or (
      public.auth_has_role(array['judge'::text])
      and lower(btrim(judge_email)) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
    )
  );

-- 2. Normalize existing rows (safe no-op if already normalized)
update public.multi_judge_scores
set
  team_id = upper(btrim(team_id)),
  judge_email = lower(btrim(judge_email)),
  round = lower(btrim(coalesce(nullif(round, ''), 'round1')))
where team_id <> upper(btrim(team_id))
   or judge_email <> lower(btrim(judge_email))
   or round <> lower(btrim(coalesce(nullif(round, ''), 'round1')));

-- 3. BEFORE trigger to keep casing & round normalized on every write
create or replace function public.normalize_multi_judge_score_row()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  new.team_id := upper(btrim(coalesce(new.team_id, '')));
  new.judge_email := lower(btrim(coalesce(new.judge_email, '')));
  new.round := lower(btrim(coalesce(nullif(new.round, ''), 'round1')));
  if new.round = 'finals' then
    new.round := 'round1';
  end if;
  new.innovation := greatest(0, least(25, round(coalesce(new.innovation, 0)::numeric, 2)));
  new.execution := greatest(0, least(25, round(coalesce(new.execution, 0)::numeric, 2)));
  new.presentation := greatest(0, least(25, round(coalesce(new.presentation, 0)::numeric, 2)));
  new.impact := greatest(0, least(25, round(coalesce(new.impact, 0)::numeric, 2)));
  if new.updated_at is null then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_normalize_multi_judge_score on public.multi_judge_scores;
create trigger trg_normalize_multi_judge_score
  before insert or update on public.multi_judge_scores
  for each row execute function public.normalize_multi_judge_score_row();

-- 4. Atomic AFTER trigger syncing true multi-judge average to legacy judge_scores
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
  if v_team_id is null or btrim(v_team_id) = '' then
    return null;
  end if;

  select
    count(*)::int,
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
      now()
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

revoke all on function public.normalize_multi_judge_score_row() from public, anon, authenticated;
revoke all on function public.sync_judge_scores_from_multi() from public, anon, authenticated;

drop trigger if exists trg_sync_judge_scores_from_multi on public.multi_judge_scores;
create trigger trg_sync_judge_scores_from_multi
  after insert or update or delete on public.multi_judge_scores
  for each row execute function public.sync_judge_scores_from_multi();

-- 5. Per-criterion 0..25 CHECK constraints matching judge_scores & active rubrics
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'chk_multi_judge_criteria_bounds'
      and conrelid = 'public.multi_judge_scores'::regclass
  ) then
    alter table public.multi_judge_scores
      add constraint chk_multi_judge_criteria_bounds
      check (
        innovation >= 0 and innovation <= 25
        and execution >= 0 and execution <= 25
        and presentation >= 0 and presentation <= 25
        and impact >= 0 and impact <= 25
      );
  end if;
end $$;

notify pgrst, 'reload schema';
