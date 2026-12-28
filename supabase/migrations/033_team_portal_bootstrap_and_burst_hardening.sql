-- ============================================================================
-- Migration 033: Team Portal Single-RPC Bootstrap & PS Lock Burst Hardening
-- ============================================================================
-- Additive, backwards-compatible, non-destructive migration (Postgres 15/16/17).
--
-- Goals:
--   1. Collapse 5-6 post-login Team Portal round-trips (`get_my_leader_team`,
--      `get_my_leader_team_status`, `get_my_feedback_status`, `event_config`,
--      `problem_statements`, `get_problem_statement_usage`) into ONE single
--      STABLE SECURITY DEFINER read-only RPC: `public.get_team_portal_bootstrap()`.
--   2. Omit `problemStatements` and `psUsage` payloads once a team's PS is
--      already locked, minimizing egress & serialization overhead.
--   3. Harden `public.lock_team_problem_statement_google()` with explicit
--      `auth.uid()` check, idempotent `ALREADY_LOCKED` recovery, and return
--      the sanitized `team` row directly to eliminate the redundant post-lock
--      `get_my_leader_team()` RPC call.
--
-- Existing indexes verified on live DB (no redundant indexes added):
--   - `idx_teams_leader_email_norm` on lower(btrim(coalesce(leader_email,'')))
--   - `idx_teams_member_emails_gin` on extract_lower_emails(member_details)
--   - `idx_teams_ps_locked_code` partial index where problem_statement_locked = true
--   - `event_feedback_team_id_key`, `judge_scores_pkey`, `idx_multi_judge_team_email_lower`
--   Note: `idx_teams_leader_email` duplicates `idx_teams_leader_email_norm`;
--   leave drop to an explicit maintenance approval (not auto-dropped here).
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.get_team_portal_bootstrap();
--   (And re-apply `lock_team_problem_statement_google` from Migration 029 if desired.)
-- ============================================================================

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

  -- Primary lookup uses idx_teams_leader_email_norm (zero locks, read-only)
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

  -- Only fetch active problem statements + seat usage counts if team has NOT locked yet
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

-- Harden PS lock RPC with explicit auth.uid(), idempotent ALREADY_LOCKED response,
-- and inline sanitized `team` payload to eliminate the post-lock refetch RPC.
create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team public.teams%rowtype;
  v_ps record;
  v_used integer;
begin
  if (v_uid is null or v_email = '') and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'CHECKIN_REQUIRED', 'message', 'Attendance check-in is required first.');
  end if;

  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'code', 'ALREADY_LOCKED',
      'message', 'Your problem statement is already locked.',
      'team', pg_catalog.to_jsonb(v_team)
        - 'team_password'
        - 'team_password_hash'
        - 'payment_screenshot_base64'
        - 'college_id_card_base64'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));

  select * into v_ps
  from public.problem_statements
  where pg_catalog.upper(code) = v_ps_code and active = true
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_PS', 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  select pg_catalog.count(*)::int into v_used
  from public.teams
  where problem_statement_locked = true
    and problem_statement_code = v_ps.code;

  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'PS_FULL', 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams
  set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code,
      problem_statement_locked = true,
      problem_statement_locked_at = pg_catalog.now()
  where team_id = v_team.team_id
  returning * into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'LOCK_PROBLEM_STATEMENT',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'google_oauth')
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'code', 'LOCKED',
    'message', 'Problem statement locked successfully!',
    'team', pg_catalog.to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64'
  );
end;
$$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
