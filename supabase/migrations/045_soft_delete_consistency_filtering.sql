-- ============================================================================
-- Migration 045: Consistent `deleted_at IS NULL` Filtering, Capacity Sync &
--                Historical Preservation Across All Team-Referencing RPCs
-- ============================================================================
-- Depends on: Migration 044 (`teams.deleted_at`, `deleted_by`, `deletion_reason`)
--
-- Fixes Item 8 from Final Live Security Verification Matrix:
--   1. `maintain_ps_locked_count()` + trigger on `deleted_at`:
--      soft-deleting a locked team frees the PS slot immediately while
--      preserving historical `problem_statement*` fields on the row;
--      restoring re-acquires the slot atomically (or cleanly unlocks PS with
--      audit note if capacity was filled while deleted).
--   2. `maintain_registration_counters()` + trigger on `deleted_at`:
--      keeps registration gate `total_teams` / `total_delegates` accurate.
--   3. Consistent `deleted_at IS NULL` filtering + `safe_auth_uid()` /
--      `auth_email_is_verified()` across ALL team portal, registration,
--      attendance, PS allocation, submission, judging/leaderboard, feedback,
--      pass lookup, and onboarding readiness RPCs.
--   4. Excludes soft-deleted teams from `get_feedback_submitted_team_ids()`
--      (certificate badges) and `get_public_leaderboard()`.
--   5. Zero extra queries on 500-team hot paths (uses existing PK +
--      partial index `idx_teams_active_not_deleted`).
--
-- Rollback: `supabase/rollbacks/045_rollback.sql`
-- ============================================================================

-- 1. PS capacity trigger: count ONLY active (`deleted_at IS NULL`) locked teams
create or replace function public.maintain_ps_locked_count()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_active boolean := false;
  v_new_active boolean := false;
  v_old_code text := '';
  v_new_code text := '';
  v_rows integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_active := (old.deleted_at is null) and coalesce(old.problem_statement_locked, false);
    v_old_code := pg_catalog.upper(pg_catalog.btrim(coalesce(old.problem_statement_code, '')));
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_active := (new.deleted_at is null) and coalesce(new.problem_statement_locked, false);
    v_new_code := pg_catalog.upper(pg_catalog.btrim(coalesce(new.problem_statement_code, '')));
  end if;

  if v_old_active = v_new_active and v_old_code = v_new_code then
    return coalesce(new, old);
  end if;

  if v_old_active and v_old_code <> '' then
    update public.problem_statements set locked_count = greatest(0, locked_count - 1) where code = v_old_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      update public.problem_statements
      set locked_count = greatest(0, locked_count - 1)
      where pg_catalog.upper(pg_catalog.btrim(code)) = v_old_code;
    end if;
  end if;

  if v_new_active and v_new_code <> '' then
    update public.problem_statements set locked_count = locked_count + 1 where code = v_new_code;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      update public.problem_statements
      set locked_count = locked_count + 1
      where pg_catalog.upper(pg_catalog.btrim(code)) = v_new_code;
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

revoke execute on function public.maintain_ps_locked_count() from public, anon, authenticated;

drop trigger if exists trg_maintain_ps_locked_count on public.teams;
create trigger trg_maintain_ps_locked_count
  after insert or delete or update of problem_statement_locked, problem_statement_code, deleted_at on public.teams
  for each row
  execute function public.maintain_ps_locked_count();

-- 2. Registration counter trigger: count ONLY active (`deleted_at IS NULL`) teams
create or replace function public.maintain_registration_counters()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_old_active boolean := false;
  v_new_active boolean := false;
  v_old_del integer := 0;
  v_new_del integer := 0;
  v_team_delta integer := 0;
  v_del_delta integer := 0;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old_active := (old.deleted_at is null);
    if v_old_active then
      v_old_del := 1 + greatest(
        case when pg_catalog.jsonb_typeof(old.members) = 'array' then pg_catalog.jsonb_array_length(old.members) else 0 end,
        case when pg_catalog.jsonb_typeof(old.member_details) = 'array' then pg_catalog.jsonb_array_length(old.member_details) else 0 end
      );
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new_active := (new.deleted_at is null);
    if v_new_active then
      v_new_del := 1 + greatest(
        case when pg_catalog.jsonb_typeof(new.members) = 'array' then pg_catalog.jsonb_array_length(new.members) else 0 end,
        case when pg_catalog.jsonb_typeof(new.member_details) = 'array' then pg_catalog.jsonb_array_length(new.member_details) else 0 end
      );
    end if;
  end if;

  if v_old_active and not v_new_active then
    v_team_delta := -1;
  elsif not v_old_active and v_new_active then
    v_team_delta := 1;
  end if;
  v_del_delta := v_new_del - v_old_del;

  if v_team_delta = 0 and v_del_delta = 0 then
    return null;
  end if;

  insert into public.registration_counters (id, total_teams, total_delegates, updated_at)
  values ('default', greatest(0, v_team_delta), greatest(0, v_del_delta), pg_catalog.now())
  on conflict (id) do update set
    total_teams = greatest(0, public.registration_counters.total_teams + v_team_delta),
    total_delegates = greatest(0, public.registration_counters.total_delegates + v_del_delta),
    updated_at = pg_catalog.now();

  return null;
end;
$$;

revoke all on function public.maintain_registration_counters() from public, anon, authenticated;

drop trigger if exists trg_maintain_registration_counters on public.teams;
create trigger trg_maintain_registration_counters
  after insert or delete or update of members, member_details, deleted_at on public.teams
  for each row
  execute function public.maintain_registration_counters();

-- 3. Capacity-safe restore RPC: preserves history & avoids PS over-allocation
create or replace function public.restore_team_registration(p_team_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_admin text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_team public.teams%rowtype;
  v_ps_code text;
  v_ps record;
  v_ps_cleared boolean := false;
begin
  if not public.auth_has_role(array['admin']) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Admin permission required.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id and deleted_at is not null for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Soft-deleted registration not found.');
  end if;

  if coalesce(v_team.problem_statement_locked, false) then
    v_ps_code := pg_catalog.upper(pg_catalog.btrim(coalesce(v_team.problem_statement_code, '')));
    if v_ps_code <> '' then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));
      select code, max_teams, locked_count into v_ps
      from public.problem_statements
      where code = v_ps_code
      for update;
      if found and greatest(0, coalesce(v_ps.locked_count, 0)) >= v_ps.max_teams then
        v_ps_cleared := true;
      end if;
    end if;
  end if;

  update public.teams
  set deleted_at = null,
      deleted_by = null,
      deletion_reason = null,
      problem_statement_locked = case when v_ps_cleared then false else problem_statement_locked end
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (
    v_admin, 'admin', 'TEAM_RESTORED', 'team', v_team.team_id,
    pg_catalog.jsonb_build_object(
      'team_name', v_team.team_name,
      'previous_ps_code', v_team.problem_statement_code,
      'ps_unlocked_due_to_capacity', v_ps_cleared
    )
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'teamId', v_team.team_id,
    'psUnlockedDueToCapacity', v_ps_cleared,
    'message', case
      when v_ps_cleared then 'Registration restored. Original problem statement slot was full, so PS lock was released for re-selection.'
      else 'Registration restored successfully.'
    end
  );
end;
$$;

revoke all on function public.restore_team_registration(text) from public, anon;
grant execute on function public.restore_team_registration(text) to authenticated, service_role;

-- 4. Team Portal bootstrap RPC (`deleted_at IS NULL`)
create or replace function public.get_team_portal_bootstrap()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_raw_sub text := pg_catalog.btrim(coalesce(auth.jwt() ->> 'sub', ''));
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
  v_identity jsonb;
begin
  if v_uid is null or v_raw_sub = '' or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;
  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'A verified Google email address is required to access the Team Portal.');
  end if;

  v_identity := pg_catalog.jsonb_build_object('uid', v_uid, 'rawSub', v_raw_sub, 'email', v_email);

  select ec.team_portal_enabled, ec.project_submission_enabled, ec.submission_deadline,
         ec.certificate_template_url, coalesce(ec.feedback_required_for_certificates, true) as feedback_required_for_certificates
  into v_cfg
  from public.event_config ec where ec.id = 'default';

  v_cfg_json := pg_catalog.jsonb_build_object(
    'teamPortalEnabled', coalesce(v_cfg.team_portal_enabled, false),
    'projectSubmissionEnabled', coalesce(v_cfg.project_submission_enabled, false),
    'submissionDeadline', coalesce(v_cfg.submission_deadline, ''),
    'certificateTemplateUrl', coalesce(nullif(v_cfg.certificate_template_url, ''), './certificate-template.png'),
    'feedbackRequiredForCertificates', coalesce(v_cfg.feedback_required_for_certificates, true)
  );

  select t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
         t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
         t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
         t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
         t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
         t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
  into v_team
  from public.teams t
  where t.deleted_at is null
    and pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
  limit 1;

  if not found then
    select t.team_id, t.team_name, t.leader_email
    into v_member_team
    from public.teams t
    where t.deleted_at is null
      and public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      v_masked_leader := pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@' || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return pg_catalog.jsonb_build_object(
        'ok', false, 'code', 'TEAMMATE_NOT_ALLOWED', 'identity', v_identity, 'eventConfig', v_cfg_json,
        'team_id', v_member_team.team_id, 'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.'
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'NOT_FOUND', 'identity', v_identity, 'eventConfig', v_cfg_json,
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Team Leader Google account used at registration.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object(
      'ok', false, 'code', 'CHECKIN_REQUIRED', 'identity', v_identity, 'eventConfig', v_cfg_json,
      'team_id', v_team.team_id, 'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.'
    );
  end if;

  select (exists(select 1 from public.judge_scores js where js.team_id = v_team.team_id)
       or exists(select 1 from public.multi_judge_scores mjs where mjs.team_id = v_team.team_id))
  into v_evaluated;

  select * into v_fb_row from public.event_feedback ef where ef.team_id = v_team.team_id;
  v_fb_submitted := found;

  if not coalesce(v_team.problem_statement_locked, false) then
    select
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'code', ps.code, 'title', ps.title, 'description', ps.description, 'track', ps.track,
        'maxTeams', ps.max_teams, 'active', ps.active, 'sortOrder', ps.sort_order
      ) order by ps.sort_order asc, ps.code asc), '[]'::jsonb),
      coalesce(pg_catalog.jsonb_object_agg(pg_catalog.upper(pg_catalog.btrim(ps.code)), greatest(0, ps.locked_count)), '{}'::jsonb)
    into v_ps_options, v_ps_usage
    from public.problem_statements ps where ps.active = true;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true, 'identity', v_identity, 'eventConfig', v_cfg_json, 'team', pg_catalog.to_jsonb(v_team),
    'evaluated', coalesce(v_evaluated, false),
    'feedback', pg_catalog.jsonb_build_object(
      'required', coalesce(v_cfg.feedback_required_for_certificates, true),
      'submitted', v_fb_submitted,
      'record', case when v_fb_submitted then pg_catalog.jsonb_build_object(
        'teamId', v_fb_row.team_id, 'eventOverallRating', v_fb_row.event_overall_rating,
        'contentQualityRating', v_fb_row.content_quality_rating, 'handsOnRating', v_fb_row.hands_on_rating,
        'mentorshipRating', v_fb_row.mentorship_rating, 'organizationRating', v_fb_row.organization_rating,
        'websiteOverallRating', v_fb_row.website_overall_rating, 'registrationEaseRating', v_fb_row.registration_ease_rating,
        'digitalPassRating', v_fb_row.digital_pass_rating, 'portalSpeedRating', v_fb_row.portal_speed_rating,
        'npsScore', v_fb_row.nps_score, 'wouldRecommend', v_fb_row.would_recommend,
        'favoritePart', v_fb_row.favorite_part, 'websiteIssues', v_fb_row.website_issues,
        'eventSuggestions', v_fb_row.event_suggestions, 'futureTopics', v_fb_row.future_topics,
        'testimonialConsent', v_fb_row.testimonial_consent, 'createdAt', v_fb_row.created_at, 'updatedAt', v_fb_row.updated_at
      ) else null end
    ),
    'problemStatements', v_ps_options, 'psUsage', v_ps_usage
  );
end;
$$;

revoke execute on function public.get_team_portal_bootstrap() from public, anon;
grant execute on function public.get_team_portal_bootstrap() to authenticated, service_role;

-- 5. Leader/Registered Team lookup & status RPCs (`deleted_at IS NULL` + `safe_auth_uid`)
create or replace function public.get_my_leader_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;
  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;

  select * into v_team from public.teams
  where deleted_at is null and pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last limit 1;

  if not found then
    select team_id, team_name, leader_email into v_member_team from public.teams t
    where t.deleted_at is null and public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last limit 1;
    if found then
      v_masked_leader := pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@' || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'TEAMMATE_NOT_ALLOWED',
        'team_id', v_member_team.team_id, 'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.');
    end if;
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND',
      'message', 'No team is registered with ' || v_email || ' as Team Leader.');
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'CHECKIN_REQUIRED',
      'team_id', v_team.team_id, 'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.');
  end if;

  return pg_catalog.jsonb_build_object('ok', true,
    'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64');
end;
$$;

revoke execute on function public.get_my_leader_team() from public, anon;
grant execute on function public.get_my_leader_team() to authenticated, service_role;

create or replace function public.get_my_registered_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;
  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;

  select * into v_team from public.teams
  where deleted_at is null and pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last limit 1;

  if found then
    return pg_catalog.jsonb_build_object('ok', true, 'role', 'leader',
      'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64');
  end if;

  select team_id, team_name, leader_email into v_member_team from public.teams t
  where t.deleted_at is null and public.extract_lower_emails(t.member_details) @> array[v_email]
  order by t.registered_at desc nulls last limit 1;

  if found then
    v_masked_leader := pg_catalog.left(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
      || '••••@' || coalesce(nullif(pg_catalog.split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'TEAMMATE_ONLY',
      'teamId', v_member_team.team_id, 'teamName', v_member_team.team_name, 'maskedLeaderEmail', v_masked_leader,
      'message', 'You are already registered as a team member (not Team Leader) of "'
        || v_member_team.team_name || '" (' || v_member_team.team_id || ').');
  end if;

  return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No registration found for this Google account.');
end;
$$;

revoke execute on function public.get_my_registered_team() from public, anon;
grant execute on function public.get_my_registered_team() to authenticated, service_role;

create or replace function public.get_my_leader_team_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_evaluated boolean := false;
  v_mentors jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;
  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;

  select * into v_team from public.teams
  where deleted_at is null and pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last limit 1;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No team linked to this Google account.');
  end if;

  select (exists(select 1 from public.judge_scores js where js.team_id = v_team.team_id)
       or exists(select 1 from public.multi_judge_scores mjs where mjs.team_id = v_team.team_id))
  into v_evaluated;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(mr) order by mr.created_at desc), '[]'::jsonb)
  into v_mentors
  from (
    select id, team_id, team_name, table_or_location, category, note, status, claimed_by, created_at
    from public.mentor_requests where team_id = v_team.team_id order by created_at desc limit 20
  ) mr;

  return pg_catalog.jsonb_build_object('ok', true,
    'team', pg_catalog.to_jsonb(v_team) - 'team_password' - 'team_password_hash' - 'payment_screenshot_base64' - 'college_id_card_base64',
    'evaluated', v_evaluated, 'mentorRequests', v_mentors);
end;
$$;

revoke execute on function public.get_my_leader_team_status() from public, anon;
grant execute on function public.get_my_leader_team_status() to authenticated, service_role;

-- 6. Problem Statement Locking (`deleted_at IS NULL` + keeps Migration 042 O(1) lock)
create or replace function public.lock_team_problem_statement_google(
  p_team_id text, p_ps_code text, p_ps_label text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_ps_code text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_ps_code, '')));
  v_is_admin boolean := public.auth_has_role(array['admin'::text]);
  v_team record;
  v_ps record;
  v_used integer;
begin
  if (v_uid is null or v_email = '') and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;
  if not v_is_admin and not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'Verified Google email required.');
  end if;
  if not v_is_admin and public.is_security_lockdown_active() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency security lockdown is active.');
  end if;

  select t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
         t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
         t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
         t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
         t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
         t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
  into v_team from public.teams t
  where t.team_id = v_team_id and t.deleted_at is null for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Active team not found.');
  end if;
  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can lock the problem statement.');
  end if;
  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'CHECKIN_REQUIRED', 'message', 'Attendance check-in is required first.');
  end if;
  if coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', true, 'code', 'ALREADY_LOCKED', 'message', 'Your problem statement is already locked.', 'team', pg_catalog.to_jsonb(v_team));
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ps_quota_' || v_ps_code));
  select ps.code, ps.title, ps.max_teams, ps.locked_count into v_ps
  from public.problem_statements ps where ps.code = v_ps_code and ps.active = true for update;
  if not found then
    select ps.code, ps.title, ps.max_teams, ps.locked_count into v_ps
    from public.problem_statements ps where pg_catalog.upper(ps.code) = v_ps_code and ps.active = true for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_PS', 'message', 'Selected problem statement is invalid or inactive.');
  end if;

  v_used := greatest(0, coalesce(v_ps.locked_count, 0));
  if v_used >= v_ps.max_teams then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'PS_FULL', 'message', 'This problem statement has reached its maximum team quota.');
  end if;

  update public.teams t
  set problem_statement = coalesce(nullif(pg_catalog.btrim(p_ps_label), ''), v_ps.code || ': ' || v_ps.title),
      problem_statement_code = v_ps.code, problem_statement_locked = true, problem_statement_locked_at = pg_catalog.now()
  where t.team_id = v_team.team_id
  returning t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
            t.leader_name, t.leader_email, t.leader_phone, t.leader_designation, t.members, t.member_details,
            t.checked_in, t.checkin_time, t.registered_at, t.certificate_status,
            t.problem_statement, t.problem_statement_code, t.problem_statement_locked, t.problem_statement_locked_at,
            t.submission_repo_url, t.submission_demo_url, t.submission_deck_url, t.submission_summary,
            t.submission_tech_stack, t.submitted_at, t.submission_edit_unlocked
  into v_team;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_email, case when v_is_admin then 'admin' else 'team_leader' end, 'LOCK_PROBLEM_STATEMENT', 'team', v_team.team_id,
    pg_catalog.jsonb_build_object('ps_code', v_ps.code, 'auth', 'verified_oauth'));

  return pg_catalog.jsonb_build_object('ok', true, 'code', 'LOCKED', 'message', 'Problem statement locked successfully!', 'team', pg_catalog.to_jsonb(v_team));
end;
$$;

revoke execute on function public.lock_team_problem_statement_google(text, text, text) from public, anon;
grant execute on function public.lock_team_problem_statement_google(text, text, text) to authenticated, service_role;

-- 7. Project Submission (`deleted_at IS NULL` + `safe_auth_uid` + lockdown)
create or replace function public.submit_team_project_google(
  p_team_id text, p_repo_url text, p_demo_url text, p_deck_url text, p_summary text, p_tech_stack text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_uid uuid := public.safe_auth_uid();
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
  if not v_is_admin and public.is_security_lockdown_active() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency security lockdown is active.');
  end if;

  select * into v_team from public.teams where team_id = v_team_id and deleted_at is null for update;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Active team not found.');
  end if;
  if not v_is_admin and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the registered Team Leader can submit the project.');
  end if;
  if not coalesce(v_team.checked_in, false) or not coalesce(v_team.problem_statement_locked, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'PRECONDITION_FAILED', 'message', 'Check-in and a locked problem statement are required before submission.');
  end if;

  select coalesce(project_submission_enabled, false), submission_deadline
    into v_submission_enabled, v_deadline_raw from public.event_config where id = 'default';
  if not coalesce(v_submission_enabled, false) and not v_is_admin then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'SUBMISSION_DISABLED', 'message', 'Online project submission is disabled.');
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
      exception when others then null;
      end;
    end if;
  end if;
  if v_repo is null and v_demo is null and v_deck is null then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Provide at least one repository, demo, or pitch deck URL.');
  end if;
  if v_summary = '' or pg_catalog.length(v_summary) > 4000 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Summary is required and must be under 4000 characters.');
  end if;
  v_valid_deck_storage := (v_deck is not null and v_deck not like '%..%' and v_deck ~ ('^' || v_team.team_id || '/[A-Za-z0-9._-]+$'));
  if (v_repo is not null and v_repo !~* '^https?://')
     or (v_demo is not null and v_demo !~* '^https?://')
     or (v_deck is not null and v_deck !~* '^https?://' and not v_valid_deck_storage) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Submitted links must start with http:// or https:// (or be an uploaded team deck file).');
  end if;

  update public.teams
  set submission_repo_url = v_repo, submission_demo_url = v_demo, submission_deck_url = v_deck,
      submission_summary = v_summary, submission_tech_stack = v_stack,
      submitted_at = v_now, submission_edit_unlocked = false
  where team_id = v_team.team_id;

  insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
  values (v_email, case when v_is_admin then 'admin' else 'team_leader' end, 'PROJECT_SUBMISSION', 'team', v_team.team_id,
    pg_catalog.jsonb_build_object('auth', 'verified_oauth', 'has_repo', v_repo is not null, 'has_demo', v_demo is not null, 'has_deck', v_deck is not null));

  return pg_catalog.jsonb_build_object('ok', true, 'submittedAt', v_now, 'message', 'Project submitted and locked!');
end;
$function$;

revoke execute on function public.submit_team_project_google(text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_team_project_google(text, text, text, text, text, text) to authenticated, service_role;

-- 8. Mentor Request RPC (`deleted_at IS NULL` + `safe_auth_uid` + lockdown)
create or replace function public.create_mentor_request_google(
  p_team_id text, p_table_or_location text, p_category text, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team_id text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_team_id, '')));
  v_is_staff boolean := public.auth_has_role(array['admin'::text, 'coordinator'::text]);
  v_team record;
  v_open_count integer;
  v_row public.mentor_requests%rowtype;
  v_cat text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_category, 'technical')));
begin
  if (v_uid is null or v_email = '') and not v_is_staff then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Google sign-in required.');
  end if;
  if not v_is_staff and public.is_security_lockdown_active() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'SECURITY_LOCKDOWN', 'message', 'Emergency security lockdown is active.');
  end if;
  if v_cat not in ('technical', 'pitch', 'hardware', 'general') then
    v_cat := 'general';
  end if;

  select * into v_team from public.teams where team_id = v_team_id and deleted_at is null for update;
  if not found or not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Active checked-in team record not found.');
  end if;
  if not v_is_staff and pg_catalog.lower(pg_catalog.btrim(coalesce(v_team.leader_email, ''))) <> v_email then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'Only the registered Team Leader can request mentor help for this team.');
  end if;

  select pg_catalog.count(*)::integer into v_open_count
  from public.mentor_requests where team_id = v_team.team_id and status in ('open', 'claimed');
  if v_open_count >= 3 then
    return pg_catalog.jsonb_build_object('ok', false, 'message', 'You already have 3 active mentor requests. Wait for one to be resolved.');
  end if;

  insert into public.mentor_requests (team_id, team_name, table_or_location, category, note, status)
  values (v_team.team_id, v_team.team_name,
    coalesce(nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_table_or_location, '')), 80), ''), 'Main Hall'),
    v_cat, pg_catalog.left(pg_catalog.btrim(coalesce(p_note, '')), 600), 'open')
  returning * into v_row;

  return pg_catalog.jsonb_build_object('ok', true, 'request', pg_catalog.to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_mentor_request_google(text, text, text, text) from public, anon;
grant execute on function public.create_mentor_request_google(text, text, text, text) to authenticated, service_role;

-- 9. Attendance / Compact Summary, Leaderboard, Public Pass, Feedback & Onboarding (`deleted_at IS NULL`)
create or replace function public.get_teams_compact_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare v_res jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text, 'reception'::text, 'judge'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  end if;
  select pg_catalog.jsonb_build_object(
    'ok', true,
    'totalTeams', pg_catalog.count(*)::integer,
    'totalDelegates', coalesce(sum(1 + case when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members) else 0 end), 0)::integer,
    'checkedInTeams', pg_catalog.count(*) filter (where coalesce(t.checked_in, false) = true)::integer,
    'lockedPsTeams', pg_catalog.count(*) filter (where coalesce(t.problem_statement_locked, false) = true)::integer,
    'pendingPayments', pg_catalog.count(*) filter (where pg_catalog.lower(coalesce(t.college_type, 'external')) <> 'internal' and coalesce(t.payment_status, 'pending') = 'pending')::integer,
    'verifiedPayments', pg_catalog.count(*) filter (where coalesce(t.payment_status, 'pending') = 'verified')::integer
  ) into v_res
  from public.teams t where t.deleted_at is null;
  return v_res;
end;
$$;

revoke execute on function public.get_teams_compact_summary() from public, anon;
grant execute on function public.get_teams_compact_summary() to authenticated, service_role;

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
  select coalesce(leaderboard_frozen, false), coalesce(nullif(lower(btrim(active_round)), ''), 'round1'), coalesce(evaluation_rounds_json, '[]'::jsonb)
  into v_frozen, v_active_round, v_rounds from public.event_config where id = 'default' limit 1;
  if v_active_round !~ '^round[1-9][0-9]*$' then v_active_round := 'round1'; end if;
  if v_frozen then return '[]'::jsonb; end if;

  with cfg_rounds as (
    select lower(btrim(elem ->> 'id')) as round_id, greatest(0, coalesce(nullif(elem ->> 'weight', '')::numeric, 0)) as weight
    from jsonb_array_elements(case when jsonb_typeof(v_rounds) = 'array' then v_rounds else '[]'::jsonb end) as elem
    where lower(btrim(coalesce(elem ->> 'id', ''))) ~ '^round[1-9][0-9]*$'
  ),
  per_team_round as (
    select t.team_id, t.team_name, t.college, coalesce(t.problem_statement, '') as problem_statement,
           s.round as round_id, count(s.id)::int as judge_cnt, avg(s.total_score)::numeric as round_avg,
           coalesce(cr.weight, 0) as round_weight
    from public.multi_judge_scores s
    join public.teams t on t.team_id = s.team_id and t.deleted_at is null
    left join cfg_rounds cr on cr.round_id = s.round
    where (not exists (select 1 from cfg_rounds)) or cr.round_id is not null
    group by t.team_id, t.team_name, t.college, t.problem_statement, s.round, cr.weight
  ),
  global_denom as (
    select coalesce(sum(weight), 0)::numeric as total_scored_weight, count(*)::int as scored_rounds_count
    from (select distinct ptr.round_id, ptr.round_weight as weight from per_team_round ptr) active_rounds
  ),
  team_agg as (
    select ptr.team_id, ptr.team_name, ptr.college, ptr.problem_statement,
           sum(ptr.judge_cnt)::int as total_evals,
           coalesce(sum(ptr.judge_cnt) filter (where ptr.round_id = v_active_round), 0)::int as active_cnt,
           jsonb_object_agg(ptr.round_id, round(ptr.round_avg, 1)) as round_averages,
           max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round1') as round1_avg,
           max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round2') as round2_avg,
           max(round(ptr.round_avg, 1)) filter (where ptr.round_id = 'round3') as round3_avg,
           case when gd.total_scored_weight > 0 then round(sum(ptr.round_avg * ptr.round_weight) / gd.total_scored_weight, 1)
                when exists (select 1 from cfg_rounds cr where cr.weight > 0) then 0
                else round(sum(ptr.round_avg) / greatest(1, gd.scored_rounds_count), 1) end as overall_score
    from per_team_round ptr cross join global_denom gd
    group by ptr.team_id, ptr.team_name, ptr.college, ptr.problem_statement, gd.total_scored_weight, gd.scored_rounds_count
  )
  select coalesce(jsonb_agg(row_obj), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'teamId', team_id, 'teamName', team_name, 'college', college, 'problemStatement', problem_statement,
      'judgeCount', case when active_cnt > 0 then active_cnt else total_evals end,
      'avgScore', coalesce(overall_score, 0), 'overallScore', coalesce(overall_score, 0),
      'roundAverages', round_averages, 'round1Avg', round1_avg, 'round2Avg', round2_avg, 'round3Avg', round3_avg,
      'activeRound', v_active_round
    ) as row_obj
    from team_agg order by coalesce(overall_score, 0) desc, team_name asc
  ) ranked;
  return v_rows;
end;
$$;

create or replace function public.get_public_pass(p_query text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_raw text := pg_catalog.btrim(coalesce(p_query, ''));
  v_upper text := pg_catalog.upper(v_raw);
  v_headers jsonb := '{}'::jsonb;
  v_ip text := '';
  v_ip_limit jsonb;
  v_q_limit jsonb;
  v_global_limit jsonb;
  v_shard integer := pg_catalog.floor(pg_catalog.random() * 8)::integer;
  v_team record;
  v_member_count integer := 0;
begin
  begin v_headers := coalesce(pg_catalog.current_setting('request.headers', true), '{}')::jsonb; exception when others then v_headers := '{}'::jsonb; end;
  v_ip := pg_catalog.btrim(pg_catalog.split_part(coalesce(v_headers ->> 'cf-connecting-ip', v_headers ->> 'x-forwarded-for', ''), ',', 1));
  v_global_limit := public.consume_rate_limit('pass_global:' || v_shard::text, 375, 60);
  if coalesce((v_global_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Pass lookup is temporarily busy.');
  end if;
  if v_ip <> '' then
    v_ip_limit := public.consume_rate_limit('pass_ip:' || v_ip, 600, 60);
    if coalesce((v_ip_limit ->> 'allowed')::boolean, false) is not true then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Too many pass lookups from this network.');
    end if;
  end if;
  if v_upper !~ '^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$' and v_upper !~ '^SYN-[A-Z0-9-]{3,20}$' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_PASS_ID', 'message', 'Enter your exact Pass ID (e.g. SYN26-XXXX-XXXX).');
  end if;
  v_q_limit := public.consume_rate_limit('pass_q:' || v_upper, 15, 60);
  if coalesce((v_q_limit ->> 'allowed')::boolean, false) is not true then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Too many lookups for this Pass ID.');
  end if;

  select t.team_id, t.team_name, t.track, t.college, t.college_type, t.participant_category,
         t.members, t.checked_in, t.checkin_time, t.registered_at, t.certificate_status, t.problem_statement_locked
  into v_team from public.teams t where t.team_id = v_upper and t.deleted_at is null limit 1;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Pass not found.');
  end if;

  v_member_count := 1 + case when pg_catalog.jsonb_typeof(v_team.members) = 'array' then pg_catalog.jsonb_array_length(v_team.members) else 0 end;
  return pg_catalog.jsonb_build_object('ok', true, 'pass', pg_catalog.jsonb_build_object(
    'team_id', v_team.team_id, 'team_name', v_team.team_name, 'track', v_team.track, 'college', v_team.college,
    'college_type', v_team.college_type, 'participant_category', v_team.participant_category,
    'leader_name', 'Registered Team Leader', 'leader_email', '', 'leader_phone', '', 'leader_designation', '',
    'members', '[]'::jsonb, 'member_details', '[]'::jsonb, 'member_count', v_member_count,
    'checked_in', coalesce(v_team.checked_in, false), 'checkin_time', v_team.checkin_time,
    'registered_at', v_team.registered_at, 'certificate_status', v_team.certificate_status,
    'problem_statement_locked', coalesce(v_team.problem_statement_locked, false), 'is_public_minimized', true
  ));
end;
$$;

revoke execute on function public.get_public_pass(text) from public;
grant execute on function public.get_public_pass(text) to anon, authenticated, service_role;

create or replace function public.get_feedback_submitted_team_ids()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare v_ids jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'teamIds', '[]'::jsonb);
  end if;
  select coalesce(pg_catalog.jsonb_agg(ef.team_id), '[]'::jsonb) into v_ids
  from public.event_feedback ef
  join public.teams t on t.team_id = ef.team_id and t.deleted_at is null;
  return pg_catalog.jsonb_build_object('ok', true, 'teamIds', v_ids);
end;
$$;

revoke execute on function public.get_feedback_submitted_team_ids() from public, anon;
grant execute on function public.get_feedback_submitted_team_ids() to authenticated, service_role;

create or replace function public.confirm_my_auth_onboarding()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := public.safe_auth_uid();
  v_raw_sub text := pg_catalog.btrim(coalesce(auth.jwt() ->> 'sub', ''));
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_iss text := coalesce(auth.jwt() ->> 'iss', '');
  v_provider text;
  v_team record;
  v_member_team record;
  v_onboarded_at timestamptz;
begin
  if v_uid is null or v_raw_sub = '' or v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;
  if not public.auth_email_is_verified() then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'EMAIL_NOT_VERIFIED', 'message', 'A verified Google email address is required.');
  end if;
  v_provider := case when v_iss like 'https://securetoken.google.com/%' then 'firebase' when v_iss like '%cognito-idp.%' then 'cognito' else 'supabase' end;

  select t.team_id, t.team_name, t.track, t.checked_in into v_team from public.teams t
  where t.deleted_at is null and pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last limit 1;

  if not found then
    select t.team_id, t.team_name into v_member_team from public.teams t
    where t.deleted_at is null and public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last limit 1;
    if found then
      return pg_catalog.jsonb_build_object('ok', false, 'code', 'TEAMMATE_NOT_ALLOWED', 'provider', v_provider, 'email', v_email,
        'teamId', v_member_team.team_id, 'teamName', v_member_team.team_name,
        'message', 'Signed in as a team member of "' || v_member_team.team_name || '" (' || v_member_team.team_id || '). Only the registered Team Leader needs to complete pre-event login verification.');
    end if;
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'provider', v_provider, 'email', v_email,
      'message', 'No team is registered with ' || v_email || ' as Team Leader.');
  end if;

  insert into public.auth_onboarding_status (team_id, leader_email, provider, auth_sub, status, attempt_count, last_error, last_attempt_at, onboarded_at, updated_at)
  select t.team_id, v_email, v_provider, pg_catalog.left(v_raw_sub, 128), 'completed', 1, null, pg_catalog.now(), pg_catalog.now(), pg_catalog.now()
  from public.teams t
  where t.deleted_at is null and pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
  on conflict (team_id) do update set
    leader_email = excluded.leader_email, provider = excluded.provider, auth_sub = excluded.auth_sub,
    status = 'completed', attempt_count = auth_onboarding_status.attempt_count + 1, last_error = null,
    last_attempt_at = pg_catalog.now(), onboarded_at = coalesce(auth_onboarding_status.onboarded_at, pg_catalog.now()), updated_at = pg_catalog.now();

  select os.onboarded_at into v_onboarded_at from public.auth_onboarding_status os where os.team_id = v_team.team_id;
  return pg_catalog.jsonb_build_object('ok', true, 'status', 'completed', 'provider', v_provider,
    'identity', pg_catalog.jsonb_build_object('uid', v_uid, 'rawSub', v_raw_sub, 'email', v_email),
    'team', pg_catalog.jsonb_build_object('teamId', v_team.team_id, 'teamName', v_team.team_name, 'track', coalesce(v_team.track, ''), 'checkedIn', coalesce(v_team.checked_in, false), 'onboardedAt', v_onboarded_at),
    'message', 'Your Team Leader Google login is verified and ready for event day!');
end;
$$;

revoke execute on function public.confirm_my_auth_onboarding() from public, anon;
grant execute on function public.confirm_my_auth_onboarding() to authenticated, service_role;

create or replace function public.get_auth_onboarding_readiness(
  p_status text default 'all', p_search text default '', p_limit integer default 200, p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_status_filter text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_status, 'all')));
  v_search text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_search, '')));
  v_limit integer := greatest(1, least(500, coalesce(p_limit, 200)));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total_teams integer := 0; v_completed integer := 0; v_failed integer := 0; v_pending integer := 0;
  v_fb_completed integer := 0; v_checked_in integer := 0; v_total_filtered integer := 0;
  v_ps_count integer := 0; v_ps_active_slots integer := 0; v_items jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Organizer admin or coordinator access required.');
  end if;

  select pg_catalog.count(*)::int,
         pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'completed')::int,
         pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'failed')::int,
         pg_catalog.count(*) filter (where coalesce(os.status, 'pending') = 'pending')::int,
         pg_catalog.count(*) filter (where os.status = 'completed' and os.provider = 'firebase')::int,
         pg_catalog.count(*) filter (where coalesce(t.checked_in, false) = true)::int
  into v_total_teams, v_completed, v_failed, v_pending, v_fb_completed, v_checked_in
  from public.teams t left join public.auth_onboarding_status os on os.team_id = t.team_id
  where t.deleted_at is null;

  select pg_catalog.count(*) filter (where ps.active = true)::int,
         coalesce(pg_catalog.sum(ps.max_teams) filter (where ps.active = true), 0)::int
  into v_ps_count, v_ps_active_slots from public.problem_statements ps;

  with filtered as (
    select t.team_id, t.team_name, t.leader_name,
           pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) as leader_email,
           coalesce(t.checked_in, false) as checked_in, coalesce(os.status, 'pending') as status,
           os.provider, coalesce(os.attempt_count, 0) as attempt_count, os.last_error,
           os.last_attempt_at, os.onboarded_at, os.updated_at
    from public.teams t left join public.auth_onboarding_status os on os.team_id = t.team_id
    where t.deleted_at is null
      and (v_status_filter = 'all' or coalesce(os.status, 'pending') = v_status_filter)
      and (v_search = '' or pg_catalog.lower(t.team_id) like '%' || v_search || '%'
           or pg_catalog.lower(coalesce(t.team_name, '')) like '%' || v_search || '%'
           or pg_catalog.lower(coalesce(t.leader_name, '')) like '%' || v_search || '%'
           or pg_catalog.lower(coalesce(t.leader_email, '')) like '%' || v_search || '%')
  )
  select (select pg_catalog.count(*)::int from filtered),
         coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'teamId', f.team_id, 'teamName', f.team_name, 'leaderName', f.leader_name,
           'leaderEmail', f.leader_email, 'checkedIn', f.checked_in, 'status', f.status,
           'provider', f.provider, 'attemptCount', f.attempt_count, 'lastError', f.last_error,
           'lastAttemptAt', f.last_attempt_at, 'onboardedAt', f.onboarded_at
         ) order by case f.status when 'failed' then 0 when 'pending' then 1 else 2 end asc,
                    coalesce(f.last_attempt_at, f.updated_at) desc nulls last, f.team_id asc)
         from (select * from filtered order by case status when 'failed' then 0 when 'pending' then 1 else 2 end asc,
               coalesce(last_attempt_at, updated_at) desc nulls last, team_id asc limit v_limit offset v_offset) f), '[]'::jsonb)
  into v_total_filtered, v_items;

  return pg_catalog.jsonb_build_object('ok', true, 'checkedAt', pg_catalog.now(),
    'summary', pg_catalog.jsonb_build_object('totalTeams', v_total_teams, 'completedCount', v_completed,
      'pendingCount', v_pending, 'failedCount', v_failed, 'firebaseCompletedCount', v_fb_completed,
      'checkedInCount', v_checked_in, 'completionRatePct', case when v_total_teams > 0 then pg_catalog.round((v_completed::numeric / v_total_teams::numeric) * 100, 1) else 0 end),
    'problemStatements', pg_catalog.jsonb_build_object('activeCount', v_ps_count, 'activeSlots', v_ps_active_slots),
    'totalFiltered', v_total_filtered, 'teams', v_items);
end;
$$;

revoke execute on function public.get_auth_onboarding_readiness(text, text, integer, integer) from public, anon;
grant execute on function public.get_auth_onboarding_readiness(text, text, integer, integer) to authenticated, service_role;

-- 10. One-time exact reconciliation of counters against active (`deleted_at IS NULL`) rows
update public.problem_statements ps
set locked_count = coalesce((
  select pg_catalog.count(*)::int from public.teams t
  where t.deleted_at is null and coalesce(t.problem_statement_locked, false) = true
    and pg_catalog.upper(pg_catalog.btrim(coalesce(t.problem_statement_code, ''))) = pg_catalog.upper(pg_catalog.btrim(ps.code))
), 0);

insert into public.registration_counters (id, total_teams, total_delegates, updated_at)
select 'default',
       pg_catalog.count(*)::int,
       coalesce(sum(1 + greatest(
         case when pg_catalog.jsonb_typeof(t.members) = 'array' then pg_catalog.jsonb_array_length(t.members) else 0 end,
         case when pg_catalog.jsonb_typeof(t.member_details) = 'array' then pg_catalog.jsonb_array_length(t.member_details) else 0 end
       )), 0)::int,
       pg_catalog.now()
from public.teams t where t.deleted_at is null
on conflict (id) do update set
  total_teams = excluded.total_teams,
  total_delegates = excluded.total_delegates,
  updated_at = excluded.updated_at;

notify pgrst, 'reload schema';
