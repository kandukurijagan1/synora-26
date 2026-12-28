-- ============================================================================
-- Complete, Self-Contained Rollback Script for Migration 034 -> Migration 033
-- No follow-up script required! Eliminates any broken window between dropping
-- `problem_statements.locked_count` and restoring `get_team_portal_bootstrap()`.
--   1. Restores Migration 033 `public.get_team_portal_bootstrap()`
--   2. Drops trigger `trg_maintain_ps_locked_count` & `maintain_ps_locked_count()`
--   3. Restores pre-034 `public.get_problem_statement_usage()`
--   4. Drops `locked_count` column on `public.problem_statements`
-- ============================================================================

-- Step 1: Restore Migration 033 bootstrap first so it never references dropped locked_count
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

  select * into v_team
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

  if not coalesce(v_team.problem_statement_locked, false) then
    select coalesce(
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
    )
    into v_ps_options
    from public.problem_statements ps
    where ps.active = true;

    select coalesce(
      pg_catalog.jsonb_object_agg(u.ps_code, u.cnt),
      '{}'::jsonb
    )
    into v_ps_usage
    from (
      select
        pg_catalog.upper(pg_catalog.btrim(t.problem_statement_code)) as ps_code,
        pg_catalog.count(*)::int as cnt
      from public.teams t
      where t.problem_statement_locked = true
        and t.problem_statement_code is not null
        and pg_catalog.btrim(t.problem_statement_code) <> ''
      group by 1
    ) u;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'email', v_email),
    'eventConfig', v_cfg_json,
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64',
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

-- Step 2: Drop trigger & trigger function
drop trigger if exists trg_maintain_ps_locked_count on public.teams;
drop function if exists public.maintain_ps_locked_count();

-- Step 3: Restore pre-034 teams-aggregate get_problem_statement_usage()
create or replace function public.get_problem_statement_usage()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  with locked as (
    select
      upper(trim(coalesce(nullif(problem_statement_code, ''), split_part(coalesce(problem_statement, ''), ':', 1)))) as ps_code,
      trim(coalesce(problem_statement, '')) as ps_label
    from public.teams
    where coalesce(problem_statement_locked, false) = true
  ),
  by_code as (select ps_code as k, count(*)::int as c from locked where ps_code <> '' group by ps_code),
  by_label as (select ps_label as k, count(*)::int as c from locked where ps_label <> '' group by ps_label)
  select coalesce(jsonb_object_agg(k, c), '{}'::jsonb)
  from (select k, c from by_code union all select k, c from by_label) combined;
$$;

revoke execute on function public.get_problem_statement_usage() from public;
grant execute on function public.get_problem_statement_usage() to anon, authenticated, service_role;

-- Step 4: Drop locked_count column cleanly
alter table public.problem_statements drop column if exists locked_count;

notify pgrst, 'reload schema';
