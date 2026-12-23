-- ============================================================================
-- Migration 024: Strictly One-Time Team Feedback Lock
-- ============================================================================
-- Additive, idempotent migration (run in Supabase SQL Editor).
-- Updates public.submit_team_feedback() so each team can submit feedback
-- EXACTLY ONCE (server-enforced; prevents DevTools / API overwrites).
-- ============================================================================

create or replace function public.submit_team_feedback(
  p_event_overall integer,
  p_content_quality integer,
  p_hands_on integer,
  p_mentorship integer,
  p_organization integer,
  p_website_overall integer,
  p_registration_ease integer,
  p_digital_pass integer,
  p_portal_speed integer,
  p_nps_score integer,
  p_would_recommend boolean,
  p_favorite_part text default null,
  p_website_issues text default null,
  p_event_suggestions text default null,
  p_future_topics text[] default array[]::text[],
  p_testimonial_consent boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_uid uuid := auth.uid();
  v_team record;
  v_favorite text := pg_catalog.left(pg_catalog.btrim(coalesce(p_favorite_part, '')), 600);
  v_issues text := pg_catalog.left(pg_catalog.btrim(coalesce(p_website_issues, '')), 800);
  v_suggestions text := pg_catalog.left(pg_catalog.btrim(coalesce(p_event_suggestions, '')), 1000);
  v_topics text[] := array[]::text[];
  v_row public.event_feedback;
  v_already_exists boolean := false;
begin
  if v_email = '' or v_uid is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'UNAUTHENTICATED',
      'message', 'Please sign in with your Team Leader Google account first.'
    );
  end if;

  select t.team_id, t.team_name, t.checked_in
    into v_team
    from public.teams t
    where pg_catalog.lower(pg_catalog.btrim(coalesce(t.leader_email, ''))) = v_email
    order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
    limit 1;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'TEAM_NOT_FOUND',
      'message', 'Only the registered Team Leader can submit official team feedback.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'NOT_CHECKED_IN',
      'message', 'Attendance check-in must be completed at the venue before submitting feedback.'
    );
  end if;

  -- Strictly one-time per team (prevents duplicate submissions or overwrites)
  select exists (
    select 1 from public.event_feedback ef where ef.team_id = v_team.team_id
  ) into v_already_exists;

  if v_already_exists then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_SUBMITTED',
      'message', 'Feedback has already been submitted for your team and cannot be submitted again.'
    );
  end if;

  if p_event_overall is null or p_event_overall not between 1 and 5
     or p_content_quality is null or p_content_quality not between 1 and 5
     or p_hands_on is null or p_hands_on not between 1 and 5
     or p_mentorship is null or p_mentorship not between 1 and 5
     or p_organization is null or p_organization not between 1 and 5
     or p_website_overall is null or p_website_overall not between 1 and 5
     or p_registration_ease is null or p_registration_ease not between 1 and 5
     or p_digital_pass is null or p_digital_pass not between 1 and 5
     or p_portal_speed is null or p_portal_speed not between 1 and 5 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'INVALID_RATING',
      'message', 'Please rate all event and website items from 1 to 5 stars.'
    );
  end if;

  if p_nps_score is null or p_nps_score not between 0 and 10 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'INVALID_NPS',
      'message', 'Please select a recommendation score from 0 to 10.'
    );
  end if;

  if pg_catalog.length(v_favorite) < 10 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGHLIGHT_TOO_SHORT',
      'message', 'Please share at least a short sentence (10+ characters) on what stood out most.'
    );
  end if;

  if p_future_topics is not null then
    select coalesce(pg_catalog.array_agg(clean_topic), array[]::text[])
      into v_topics
      from (
        select distinct pg_catalog.left(pg_catalog.btrim(x), 60) as clean_topic
        from unnest(p_future_topics) as x
        where pg_catalog.length(pg_catalog.btrim(coalesce(x, ''))) between 2 and 60
        limit 6
      ) s;
  end if;

  insert into public.event_feedback (
    team_id,
    submitted_by_email,
    submitted_by_user_id,
    event_overall_rating,
    content_quality_rating,
    hands_on_rating,
    mentorship_rating,
    organization_rating,
    website_overall_rating,
    registration_ease_rating,
    digital_pass_rating,
    portal_speed_rating,
    nps_score,
    would_recommend,
    favorite_part,
    website_issues,
    event_suggestions,
    future_topics,
    testimonial_consent,
    updated_at
  ) values (
    v_team.team_id,
    v_email,
    v_uid,
    p_event_overall::smallint,
    p_content_quality::smallint,
    p_hands_on::smallint,
    p_mentorship::smallint,
    p_organization::smallint,
    p_website_overall::smallint,
    p_registration_ease::smallint,
    p_digital_pass::smallint,
    p_portal_speed::smallint,
    p_nps_score::smallint,
    coalesce(p_would_recommend, true),
    v_favorite,
    nullif(v_issues, ''),
    nullif(v_suggestions, ''),
    v_topics,
    coalesce(p_testimonial_consent, false),
    pg_catalog.now()
  )
  on conflict (team_id) do nothing
  returning * into v_row;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_SUBMITTED',
      'message', 'Feedback has already been submitted for your team and cannot be submitted again.'
    );
  end if;

  if pg_catalog.to_regclass('public.audit_logs') is not null then
    insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
    values (
      v_email,
      'team_leader',
      'FEEDBACK_SUBMITTED',
      'team',
      v_team.team_id,
      pg_catalog.jsonb_build_object(
        'eventOverall', v_row.event_overall_rating,
        'websiteOverall', v_row.website_overall_rating,
        'nps', v_row.nps_score
      )
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'alreadySubmitted', false,
    'message', 'Feedback submitted! Thank you — your certificates are now unlocked.',
    'feedback', pg_catalog.jsonb_build_object(
      'teamId', v_row.team_id,
      'eventOverallRating', v_row.event_overall_rating,
      'contentQualityRating', v_row.content_quality_rating,
      'handsOnRating', v_row.hands_on_rating,
      'mentorshipRating', v_row.mentorship_rating,
      'organizationRating', v_row.organization_rating,
      'websiteOverallRating', v_row.website_overall_rating,
      'registrationEaseRating', v_row.registration_ease_rating,
      'digitalPassRating', v_row.digital_pass_rating,
      'portalSpeedRating', v_row.portal_speed_rating,
      'npsScore', v_row.nps_score,
      'wouldRecommend', v_row.would_recommend,
      'favoritePart', v_row.favorite_part,
      'websiteIssues', v_row.website_issues,
      'eventSuggestions', v_row.event_suggestions,
      'futureTopics', v_row.future_topics,
      'testimonialConsent', v_row.testimonial_consent,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
end;
$$;

revoke execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) from public, anon;
grant execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) to authenticated, service_role;

notify pgrst, 'reload schema';
