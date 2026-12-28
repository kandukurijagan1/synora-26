-- ============================================================================
-- Migration 036: Amazon Cognito Third-Party Auth Compatibility & Verified Email
-- ============================================================================
-- Safe, additive, backwards-compatible with native Supabase Auth rollback.
--
-- Audit-confirmed Cognito Third-Party Auth incompatibilities fixed here:
--   1. Drops 4 hard foreign keys referencing `auth.users(id)` (Cognito users do
--      NOT have rows in Supabase's `auth.users`, which otherwise raises 23503
--      FK violations on feedback, support tickets, presence, and ping dismissals):
--        - public.active_sessions(user_id)
--        - public.user_ping_dismissals(user_id)
--        - public.support_tickets(user_id)
--        - public.event_feedback(submitted_by_user_id)
--      Columns remain `uuid` (with existing `not null` / `primary key` intact)
--      and RLS + `auth.uid()` checks remain 100% enforced.
--   2. Adds fail-closed `public.auth_email_is_verified()` helper supporting:
--        - Cognito / OIDC top-level `email_verified = true`
--        - Supabase native Google OAuth `user_metadata.email_verified = true`
--        - Supabase native confirmed `auth.users` row (`email_confirmed_at is not null`)
--   3. Enforces `public.auth_email_is_verified()` inside `get_team_portal_bootstrap()`,
--      `lock_team_problem_statement_google()`, and `submit_team_project_google()`
--      (preserving every Migration 034/035 optimization!).
--
-- Rollback: `supabase/rollbacks/036_rollback.sql`
-- ============================================================================

do $$
declare
  r record;
begin
  for r in
    select con.conname, rel.relname
    from pg_catalog.pg_constraint con
    join pg_catalog.pg_class rel on rel.oid = con.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = rel.relnamespace
    join pg_catalog.pg_class frel on frel.oid = con.confrelid
    join pg_catalog.pg_namespace fns on fns.oid = frel.relnamespace
    where ns.nspname = 'public'
      and fns.nspname = 'auth'
      and frel.relname = 'users'
      and con.contype = 'f'
      and rel.relname in ('active_sessions', 'user_ping_dismissals', 'support_tickets', 'event_feedback')
  loop
    execute pg_catalog.format('alter table public.%I drop constraint if exists %I', r.relname, r.conname);
  end loop;
end $$;

create or replace function public.auth_email_is_verified()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select
    case
      when auth.uid() is null then false
      when pg_catalog.lower(coalesce(auth.jwt() ->> 'email_verified', '')) = 'true' then true
      when pg_catalog.lower(coalesce(auth.jwt() -> 'user_metadata' ->> 'email_verified', '')) = 'true' then true
      when exists (
        select 1 from auth.users u
        where u.id = auth.uid()
          and u.email_confirmed_at is not null
      ) then true
      else false
    end;
$$;

revoke execute on function public.auth_email_is_verified() from public, anon;
grant execute on function public.auth_email_is_verified() to authenticated, service_role;

-- Update Team Portal bootstrap (retains exact Migration 034 O(1) counters & slim payload)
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

  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'EMAIL_NOT_VERIFIED',
      'message', 'A verified Google email address is required to access the Team Portal.'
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

-- Harden PS lock RPC with verified-email guard (retains exact PK lookup + quota lock)
create or replace function public.lock_team_problem_statement_google(
  p_team_id text,
  p_ps_code text,
  p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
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
  if not v_is_admin and not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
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
      'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));

  select * into v_ps from public.problem_statements where code = v_ps_code and active = true for update;
  if not found then
    select * into v_ps from public.problem_statements where pg_catalog.upper(code) = v_ps_code and active = true for update;
  end if;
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
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'verified_oauth')
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'code', 'LOCKED',
    'message', 'Problem statement locked successfully!',
    'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64'
  );
end;
$function$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

-- Harden project submission RPC with verified-email guard (retains exact PK lookup)
create or replace function public.submit_team_project_google(
  p_team_id text,
  p_repo_url text,
  p_demo_url text,
  p_deck_url text,
  p_summary text,
  p_tech_stack text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_submission_enabled boolean := false;
  v_deadline_raw text;
  v_deadline_ts timestamptz;
  v_repo text := nullif(pg_catalog.btrim(coalesce(p_repo_url, '')), '');
  v_demo text := nullif(pg_catalog.btrim(coalesce(p_demo_url, '')), '');
  v_deck text := nullif(pg_catalog.btrim(coalesce(p_deck_url, '')), '');
  v_summary text := pg_catalog.btrim(coalesce(p_summary, ''));
  v_stack text := nullif(pg_catalog.btrim(coalesce(p_tech_stack, '')), '');
  v_now timestamptz := pg_catalog.now();
  v_valid_deck_storage boolean := false;
begin
  if (v_uid is null or v_email = '') and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;
  if not v_is_admin and not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id for update;
  if not found then
    select * into v_team from public.teams where pg_catalog.upper(team_id) = v_team_id for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Team not found.');
  end if;

  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can submit the project.');
  end if;

  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'PRECONDITION_FAILED', 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  select coalesce(project_submission_enabled, false), submission_deadline
    into v_submission_enabled, v_deadline_raw
    from public.event_config
    where id = 'default';

  if not coalesce(v_submission_enabled, false) and not v_is_admin then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'SUBMISSION_DISABLED',
      'message', 'Online project submission is disabled. Project evaluation is conducted directly face-to-face.'
    );
  end if;

  if v_team.submitted_at is not null and not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'SUBMISSION_LOCKED', 'message', 'Submission is locked. Request Edit Access from the Admin.');
  end if;

  if not coalesce(v_team.submission_edit_unlocked, false) and not v_is_admin then
    if v_deadline_raw is not null and pg_catalog.btrim(v_deadline_raw) <> '' then
      begin
        v_deadline_ts := v_deadline_raw::timestamptz;
        if v_now > v_deadline_ts then
          return pg_catalog.jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED', 'message', 'Submission deadline has passed. Contact the Admin to unlock editing.');
        end if;
      exception when others then
        null;
      end;
    end if;
  end if;

  if v_repo is null and v_demo is null and v_deck is null then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or pg_catalog.length(v_summary) > 4000 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;

  v_valid_deck_storage := (
    v_deck is not null
    and v_deck not like '%..%'
    and v_deck ~ ('^' || v_team.team_id || '/[A-Za-z0-9._-]+$')
  );
  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://' and not v_valid_deck_storage) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Submitted links must start with http:// or https:// (or be an uploaded team deck file).');
  end if;

  update public.teams
  set submission_repo_url = v_repo,
      submission_demo_url = v_demo,
      submission_deck_url = v_deck,
      submission_summary = v_summary,
      submission_tech_stack = v_stack,
      submitted_at = v_now,
      submission_edit_unlocked = false
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_email,
    case when v_is_admin then 'admin' else 'team_leader' end,
    'PROJECT_SUBMISSION',
    'team',
    v_team.team_id,
    pg_catalog.jsonb_build_object('auth', 'verified_oauth', 'has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null)
  );

  return pg_catalog.jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$function$;

revoke execute on function public.submit_team_project_google(text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_team_project_google(text, text, text, text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
