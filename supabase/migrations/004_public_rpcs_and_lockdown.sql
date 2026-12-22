-- ============================================================================
-- MIGRATION 004: DATA-MINIMIZED PUBLIC RPCs + FINAL STRICT RLS LOCKDOWN
-- Removes ALL permissive public ("FOR ALL" / "SELECT true") policies on live
-- Supabase while preserving Registration, Public Digital Pass (masked),
-- Live PS Quotas, Stage Leaderboard (zero PII + server-enforced freeze),
-- Team Leader Google OAuth Portal, and Organizer Desk (Google OAuth JWT).
-- ============================================================================

-- 1. Public Problem Statement Quota Counts (zero PII)
create or replace function public.get_problem_statement_usage()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with locked as (
    select
      upper(trim(coalesce(nullif(problem_statement_code, ''), split_part(coalesce(problem_statement, ''), ':', 1)))) as ps_code,
      trim(coalesce(problem_statement, '')) as ps_label
    from public.teams
    where coalesce(problem_statement_locked, false) = true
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

revoke execute on function public.get_problem_statement_usage() from public;
grant execute on function public.get_problem_statement_usage() to anon, authenticated, service_role;

-- 2. Public Stage Leaderboard (zero PII, honors server-side leaderboard_frozen)
create or replace function public.get_public_leaderboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_frozen boolean := false;
  v_rows jsonb;
begin
  select coalesce(leaderboard_frozen, false)
  into v_frozen
  from public.event_config
  limit 1;

  if v_frozen then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(row_obj), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'teamId', t.team_id,
      'teamName', t.team_name,
      'college', t.college,
      'problemStatement', coalesce(t.problem_statement, ''),
      'judgeCount', count(s.id)::int,
      'avgScore', round(avg(s.total_score)::numeric, 1)
    ) as row_obj
    from public.multi_judge_scores s
    join public.teams t on t.team_id = s.team_id
    group by t.team_id, t.team_name, t.college, t.problem_statement
    having count(s.id) > 0
    order by round(avg(s.total_score)::numeric, 1) desc, t.team_name asc
  ) ranked;

  return v_rows;
end;
$$;

revoke execute on function public.get_public_leaderboard() from public;
grant execute on function public.get_public_leaderboard() to anon, authenticated, service_role;

-- 3. Authenticated Team Leader Live Status Poll (strictly scoped to own leader_email)
create or replace function public.get_my_leader_team_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_evaluated boolean := false;
  v_mentors jsonb := '[]'::jsonb;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where lower(leader_email) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No team linked to this Google account.');
  end if;

  select (
    exists(select 1 from public.judge_scores js where js.team_id = v_team.team_id)
    or exists(select 1 from public.multi_judge_scores mjs where mjs.team_id = v_team.team_id)
  ) into v_evaluated;

  select coalesce(jsonb_agg(to_jsonb(mr) order by mr.created_at desc), '[]'::jsonb)
  into v_mentors
  from (
    select id, team_id, team_name, table_or_location, category, note, status, claimed_by, created_at
    from public.mentor_requests
    where team_id = v_team.team_id
    order by created_at desc
    limit 20
  ) mr;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
    'evaluated', v_evaluated,
    'mentorRequests', v_mentors
  );
end;
$$;

revoke execute on function public.get_my_leader_team_status() from public, anon;
grant execute on function public.get_my_leader_team_status() to authenticated, service_role;

-- 4. Lock down table grants (defense-in-depth alongside RLS)
revoke all on
  public.teams,
  public.organizer_access,
  public.judge_scores,
  public.multi_judge_scores,
  public.mentor_requests,
  public.email_dispatch_log,
  public.audit_logs
from anon;

revoke insert, update, delete on
  public.announcements,
  public.event_config,
  public.problem_statements,
  public.judging_rubrics
from anon;

revoke insert, update, delete on public.audit_logs from authenticated;

grant insert on public.teams to anon;
grant select on
  public.announcements,
  public.event_config,
  public.problem_statements,
  public.judging_rubrics
to anon, authenticated;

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
  public.email_dispatch_log
to authenticated;
grant select on public.audit_logs to authenticated;

-- 5. Ensure RLS enabled on every public table
alter table public.announcements enable row level security;
alter table public.audit_logs enable row level security;
alter table public.email_dispatch_log enable row level security;
alter table public.event_config enable row level security;
alter table public.judge_scores enable row level security;
alter table public.judging_rubrics enable row level security;
alter table public.mentor_requests enable row level security;
alter table public.multi_judge_scores enable row level security;
alter table public.organizer_access enable row level security;
alter table public.problem_statements enable row level security;
alter table public.teams enable row level security;

-- 6. Drop ALL legacy permissive public policies
drop policy if exists "Public access announcements" on public.announcements;
drop policy if exists "Public access event_config" on public.event_config;
drop policy if exists "Public access problem_statements" on public.problem_statements;
drop policy if exists "Public access judging_rubrics" on public.judging_rubrics;
drop policy if exists "Public access mentor_requests" on public.mentor_requests;
drop policy if exists "Public access multi_judge_scores" on public.multi_judge_scores;
drop policy if exists "Public access email_dispatch_log" on public.email_dispatch_log;
drop policy if exists "Allow public select on teams" on public.teams;
drop policy if exists "Allow public insert on teams" on public.teams;
drop policy if exists "Allow update on teams" on public.teams;
drop policy if exists "Allow public select on organizer_access" on public.organizer_access;
drop policy if exists "Allow insert on organizer_access" on public.organizer_access;
drop policy if exists "Allow update on organizer_access" on public.organizer_access;
drop policy if exists "Allow delete on organizer_access" on public.organizer_access;
drop policy if exists "Allow public select on judge_scores" on public.judge_scores;
drop policy if exists "Allow insert on judge_scores" on public.judge_scores;
drop policy if exists "Allow update on judge_scores" on public.judge_scores;

-- 7. Strict per-operation RLS policies
-- announcements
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

-- event_config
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

-- problem_statements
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

-- judging_rubrics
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

-- mentor_requests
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

-- multi_judge_scores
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

-- judge_scores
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

-- email_dispatch_log
drop policy if exists "Staff read email_dispatch_log" on public.email_dispatch_log;
drop policy if exists "Admin insert email_dispatch_log" on public.email_dispatch_log;
create policy "Staff read email_dispatch_log" on public.email_dispatch_log for select to authenticated
  using (public.auth_has_role(array['admin','verifier','coordinator']));
create policy "Admin insert email_dispatch_log" on public.email_dispatch_log for insert to authenticated
  with check (public.auth_has_role(array['admin','verifier']));

-- organizer_access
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

-- teams
drop policy if exists "Public register pending team" on public.teams;
drop policy if exists "Staff insert teams" on public.teams;
drop policy if exists "Staff select teams" on public.teams;
drop policy if exists "Staff update teams" on public.teams;
drop policy if exists "Admin delete teams" on public.teams;
create policy "Public register pending team" on public.teams for insert to anon, authenticated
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

-- 8. Tighten Storage policies (remove public upload/overwrite on event-media & public read on submissions)
drop policy if exists "Allow update event-media" on storage.objects;
drop policy if exists "Allow upload event-media" on storage.objects;
drop policy if exists "Public read event-media" on storage.objects;
drop policy if exists "Staff manage event-media insert" on storage.objects;
drop policy if exists "Staff manage event-media update" on storage.objects;
drop policy if exists "Staff manage event-media delete" on storage.objects;
drop policy if exists "Authenticated upload submissions" on storage.objects;
drop policy if exists "Staff read submissions" on storage.objects;

create policy "Public read event-media" on storage.objects for select to public
  using (bucket_id = 'event-media');
create policy "Staff manage event-media insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'event-media' and public.auth_has_role(array['admin','coordinator']));
create policy "Staff manage event-media update" on storage.objects for update to authenticated
  using (bucket_id = 'event-media' and public.auth_has_role(array['admin','coordinator']))
  with check (bucket_id = 'event-media' and public.auth_has_role(array['admin','coordinator']));
create policy "Staff manage event-media delete" on storage.objects for delete to authenticated
  using (bucket_id = 'event-media' and public.auth_has_role(array['admin','coordinator']));
create policy "Authenticated upload submissions" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'submissions'
    and (
      public.auth_has_role(array['admin','coordinator'])
      or exists (
        select 1 from public.teams t
        where lower(t.leader_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
          and storage.objects.name like (t.team_id || '/%')
      )
    )
  );
drop policy if exists "Leader read own submissions" on storage.objects;
create policy "Leader read own submissions" on storage.objects for select to authenticated
  using (
    bucket_id = 'submissions'
    and exists (
      select 1 from public.teams t
      where lower(t.leader_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        and storage.objects.name like (t.team_id || '/%')
    )
  );
create policy "Staff read submissions" on storage.objects for select to authenticated
  using (bucket_id = 'submissions' and public.auth_has_role(array['admin','coordinator','judge','verifier']));

update storage.buckets set public = false where id in ('receipts', 'submissions');
