-- ============================================================================
-- Migration 034: O(1) Problem Statement Counters & Slim Team Portal Bootstrap
-- ============================================================================
-- Additive, backwards-compatible, non-destructive migration (Postgres 15/16/17).
--
-- Measured motivation (live staging kiossshtvsrdmlbtqtez, 500 simultaneous HTTP):
--   - Migration 033 `get_team_portal_bootstrap()` achieved 500/500 (100%) with
--     0 mismatches, P95 = 3,841 ms (target: < 3,000 ms).
--   - Two confirmed read-path wastes inside 033:
--       (1) 500 simultaneous `GROUP BY COUNT(*)` scans over `public.teams` for
--           `psUsage` on every unlocked login.
--       (2) Full `to_jsonb(v_team)` serializing unused payment/doc columns.
--
-- Fixes:
--   1. Add `locked_count integer not null default 0` on `public.problem_statements`,
--      backfilled from live locked teams and maintained atomically by trigger
--      `trg_maintain_ps_locked_count` (O(1) read!).
--      NOTE: Write path `lock_team_problem_statement_google()` STILL keeps its
--      advisory lock + FOR UPDATE + exact COUNT(*) inside the write transaction.
--   2. Update `public.get_problem_statement_usage()` to read O(1) `locked_count`.
--   3. Slim `public.get_team_portal_bootstrap()` to explicit UI/certificate columns
--      and O(1) `psUsage` read from `problem_statements.locked_count`.
--
-- Rollback: `supabase/rollbacks/034_rollback.sql`
-- ============================================================================

alter table public.problem_statements
  add column if not exists locked_count integer not null default 0;

-- Backfill exact current counts
update public.problem_statements ps
set locked_count = coalesce(sub.cnt, 0)
from (
  select
    ps2.code,
    (
      select pg_catalog.count(*)::int
      from public.teams t
      where t.problem_statement_locked = true
        and pg_catalog.upper(pg_catalog.btrim(coalesce(t.problem_statement_code, ''))) = pg_catalog.upper(pg_catalog.btrim(ps2.code))
    ) as cnt
  from public.problem_statements ps2
) sub
where ps.code = sub.code;

create or replace function public.maintain_ps_locked_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_locked boolean := false;
  v_new_locked boolean := false;
  v_old_code text := '';
  v_new_code text := '';
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_locked := coalesce(old.problem_statement_locked, false);
    v_old_code := pg_catalog.upper(pg_catalog.btrim(coalesce(old.problem_statement_code, '')));
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_locked := coalesce(new.problem_statement_locked, false);
    v_new_code := pg_catalog.upper(pg_catalog.btrim(coalesce(new.problem_statement_code, '')));
  end if;

  if v_old_locked = v_new_locked and v_old_code = v_new_code then
    return coalesce(new, old);
  end if;

  if v_old_locked and v_old_code <> '' then
    update public.problem_statements
    set locked_count = greatest(0, locked_count - 1)
    where pg_catalog.upper(pg_catalog.btrim(code)) = v_old_code;
  end if;

  if v_new_locked and v_new_code <> '' then
    update public.problem_statements
    set locked_count = locked_count + 1
    where pg_catalog.upper(pg_catalog.btrim(code)) = v_new_code;
  end if;

  return coalesce(new, old);
end;
$$;

revoke execute on function public.maintain_ps_locked_count() from public, anon, authenticated;

drop trigger if exists trg_maintain_ps_locked_count on public.teams;
create trigger trg_maintain_ps_locked_count
after insert or delete or update of problem_statement_locked, problem_statement_code on public.teams
for each row execute function public.maintain_ps_locked_count();

-- O(1) public PS usage RPC (zero scan of public.teams!)
create or replace function public.get_problem_statement_usage()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(
    pg_catalog.jsonb_object_agg(
      pg_catalog.upper(pg_catalog.btrim(ps.code)),
      greatest(0, ps.locked_count)
    ),
    '{}'::jsonb
  )
  from public.problem_statements ps
  where ps.active = true;
$$;

revoke execute on function public.get_problem_statement_usage() from public;
grant execute on function public.get_problem_statement_usage() to anon, authenticated, service_role;

-- Optimized single-RPC bootstrap: explicit UI/certificate columns + O(1) PS counts
create or replace function public.get_team_portal_bootstrap()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_cfg record;
  v_team record;
  v_member_team record;
  v_masked_leader text;
  v_evaluated boolean := false;
  v_fb_row public.event_feedback%rowtype;
  v_fb_submitted boolean := false;
  v_ps_options jsonb := '[]'::jsonb;
  v_ps_usage jsonb := '{}'::jsonb;
  v_cfg_json jsonb;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'UNAUTHENTICATED',
      'message', 'Please sign in with Google first.'
    );
  end if;

  select
    ec.team_portal_enabled,
    ec.project_submission_enabled,
    ec.submission_deadline,
    ec.certificate_template_url,
    coalesce(ec.feedback_required_for_certificates, true) as feedback_required_for_certificates
  into v_cfg
  from public.event_config ec
  where ec.id = 'default';

  v_cfg_json := pg_catalog.jsonb_build_object(
    'teamPortalEnabled', coalesce(v_cfg.team_portal_enabled, false),
    'projectSubmissionEnabled', coalesce(v_cfg.project_submission_enabled, false),
    'submissionDeadline', coalesce(v_cfg.submission_deadline, ''),
    'certificateTemplateUrl', coalesce(nullif(v_cfg.certificate_template_url, ''), './certificate-template.png'),
    'feedbackRequiredForCertificates', coalesce(v_cfg.feedback_required_for_certificates, true)
  );

  select
    t.team_id,
    t.team_name,
    t.track,
    t.college,
    t.college_type,
    t.participant_category,
    t.leader_name,
    t.leader_email,
    t.leader_phone,
    t.leader_designation,
    t.members,
    t.member_details,
    t.checked_in,
    t.checkin_time,
    t.registered_at,
    t.certificate_status,
    t.problem_statement,
    t.problem_statement_code,
    t.problem_statement_locked,
    t.problem_statement_locked_at,
    t.submission_repo_url,
    t.submission_demo_url,
    t.submission_deck_url,
    t.submission_summary,
    t.submission_tech_stack,
    t.submitted_at,
    t.submission_edit_unlocked
  into v_team
  from public.teams t
  where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
  limit 1;

  if not found then
    select t.team_id, t.team_name, t.leader_email
    into v_member_team
    from public.teams t
    where public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      v_masked_leader :=
        pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@'
        || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'TEAMMATE_NOT_ALLOWED',
        'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'email', v_email),
        'eventConfig', v_cfg_json,
        'team_id', v_member_team.team_id,
        'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.'
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'email', v_email),
      'eventConfig', v_cfg_json,
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Team Leader Google account used at registration.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CHECKIN_REQUIRED',
      'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'email', v_email),
      'eventConfig', v_cfg_json,
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.'
    );
  end if;

  select (
    exists(select 1 from public.judge_scores js where js.team_id = v_team.team_id)
    or exists(select 1 from public.multi_judge_scores mjs where mjs.team_id = v_team.team_id)
  ) into v_evaluated;

  select * into v_fb_row
  from public.event_feedback ef
  where ef.team_id = v_team.team_id;
  v_fb_submitted := found;

  -- O(1) read from problem_statements.locked_count (zero aggregate scan of public.teams!)
  if not coalesce(v_team.problem_statement_locked, false) then
    select
      coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'code', ps.code,
            'title', ps.title,
            'description', ps.description,
            'track', ps.track,
            'maxTeams', ps.max_teams,
            'active', ps.active,
            'sortOrder', ps.sort_order
          ) order by ps.sort_order asc, ps.code asc
        ),
        '[]'::jsonb
      ),
      coalesce(
        pg_catalog.jsonb_object_agg(
          pg_catalog.upper(pg_catalog.btrim(ps.code)),
          greatest(0, ps.locked_count)
        ),
        '{}'::jsonb
      )
    into v_ps_options, v_ps_usage
    from public.problem_statements ps
    where ps.active = true;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'email', v_email),
    'eventConfig', v_cfg_json,
    'team', pg_catalog.to_jsonb(v_team),
    'evaluated', coalesce(v_evaluated, false),
    'feedback', pg_catalog.jsonb_build_object(
      'required', coalesce(v_cfg.feedback_required_for_certificates, true),
      'submitted', v_fb_submitted,
      'record', case when v_fb_submitted then pg_catalog.jsonb_build_object(
        'teamId', v_fb_row.team_id,
        'eventOverallRating', v_fb_row.event_overall_rating,
        'contentQualityRating', v_fb_row.content_quality_rating,
        'handsOnRating', v_fb_row.hands_on_rating,
        'mentorshipRating', v_fb_row.mentorship_rating,
        'organizationRating', v_fb_row.organization_rating,
        'websiteOverallRating', v_fb_row.website_overall_rating,
        'registrationEaseRating', v_fb_row.registration_ease_rating,
        'digitalPassRating', v_fb_row.digital_pass_rating,
        'portalSpeedRating', v_fb_row.portal_speed_rating,
        'npsScore', v_fb_row.nps_score,
        'wouldRecommend', v_fb_row.would_recommend,
        'favoritePart', v_fb_row.favorite_part,
        'websiteIssues', v_fb_row.website_issues,
        'eventSuggestions', v_fb_row.event_suggestions,
        'futureTopics', v_fb_row.future_topics,
        'testimonialConsent', v_fb_row.testimonial_consent,
        'createdAt', v_fb_row.created_at,
        'updatedAt', v_fb_row.updated_at
      ) else null end
    ),
    'problemStatements', v_ps_options,
    'psUsage', v_ps_usage
  );
end;
$$;

revoke execute on function public.get_team_portal_bootstrap() from public, anon;
grant execute on function public.get_team_portal_bootstrap() to authenticated, service_role;

notify pgrst, 'reload schema';
