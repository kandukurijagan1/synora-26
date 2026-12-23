-- ============================================================================
-- Migration 021: Server-Enforced Event & Website Feedback Gate for Certificates
-- ============================================================================
-- Additive, idempotent migration (run in Supabase SQL Editor).
-- Provides:
--   1. Admin toggle event_config.feedback_required_for_certificates (default ON).
--   2. public.event_feedback table (1 authoritative submission per team_id,
--      Event 1-5 stars + Website 1-5 stars + NPS 0-10 + future topics + consent).
--   3. Strict RLS: zero direct client writes; Team Leader reads own row,
--      Staff (admin/coordinator/verifier) reads all.
--   4. SECURITY DEFINER RPCs (search_path = pg_catalog, public, pg_temp):
--        - submit_team_feedback(...)        (Team Leader, checked_in only)
--        - get_my_feedback_status()         (Signed-in Team Leader)
--        - get_feedback_submitted_team_ids()(Staff badge lookup for CertificateHub)
--        - list_event_feedback_analytics()  (Staff KPIs, NPS, topics & CSV rows)
-- ============================================================================

alter table public.event_config
  add column if not exists feedback_required_for_certificates boolean not null default true;

create table if not exists public.event_feedback (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  team_id text not null unique references public.teams(team_id) on delete cascade,
  submitted_by_email text not null check (length(submitted_by_email) between 5 and 254),
  submitted_by_user_id uuid references auth.users(id) on delete set null,
  -- Event Experience (1..5 stars)
  event_overall_rating smallint not null check (event_overall_rating between 1 and 5),
  content_quality_rating smallint not null check (content_quality_rating between 1 and 5),
  hands_on_rating smallint not null check (hands_on_rating between 1 and 5),
  mentorship_rating smallint not null check (mentorship_rating between 1 and 5),
  organization_rating smallint not null check (organization_rating between 1 and 5),
  -- Website & Platform Experience (1..5 stars)
  website_overall_rating smallint not null check (website_overall_rating between 1 and 5),
  registration_ease_rating smallint not null check (registration_ease_rating between 1 and 5),
  digital_pass_rating smallint not null check (digital_pass_rating between 1 and 5),
  portal_speed_rating smallint not null check (portal_speed_rating between 1 and 5),
  -- Advanced Sponsor / Report Metrics
  nps_score smallint not null check (nps_score between 0 and 10),
  would_recommend boolean not null default true,
  favorite_part text check (favorite_part is null or length(favorite_part) <= 600),
  website_issues text check (website_issues is null or length(website_issues) <= 800),
  event_suggestions text check (event_suggestions is null or length(event_suggestions) <= 1000),
  future_topics text[] not null default array[]::text[],
  testimonial_consent boolean not null default false,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create index if not exists idx_event_feedback_created_desc
  on public.event_feedback (created_at desc);

create index if not exists idx_event_feedback_email_norm
  on public.event_feedback (lower(btrim(submitted_by_email)));

alter table public.event_feedback enable row level security;

revoke all on public.event_feedback from public, anon, authenticated;
grant select on public.event_feedback to authenticated;
grant all on public.event_feedback to service_role;

drop policy if exists "Leader reads own or staff reads all feedback" on public.event_feedback;
create policy "Leader reads own or staff reads all feedback"
  on public.event_feedback
  for select
  to authenticated
  using (
    lower(btrim(submitted_by_email)) = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
    or public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text])
  );

-- 1. Signed-in Team Leader submits / updates their team's official feedback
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
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_uid uuid := auth.uid();
  v_team record;
  v_favorite text := left(btrim(coalesce(p_favorite_part, '')), 600);
  v_issues text := left(btrim(coalesce(p_website_issues, '')), 800);
  v_suggestions text := left(btrim(coalesce(p_event_suggestions, '')), 1000);
  v_topics text[] := array[]::text[];
  v_row public.event_feedback;
  v_is_update boolean := false;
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
    where lower(btrim(coalesce(t.leader_email, ''))) = v_email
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

  if p_event_overall not between 1 and 5
     or p_content_quality not between 1 and 5
     or p_hands_on not between 1 and 5
     or p_mentorship not between 1 and 5
     or p_organization not between 1 and 5
     or p_website_overall not between 1 and 5
     or p_registration_ease not between 1 and 5
     or p_digital_pass not between 1 and 5
     or p_portal_speed not between 1 and 5 then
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

  if length(v_favorite) < 10 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGHLIGHT_TOO_SHORT',
      'message', 'Please share at least a short sentence (10+ characters) on what stood out most.'
    );
  end if;

  -- Sanitize and cap selected future topic chips (max 6 items, 60 chars each)
  if p_future_topics is not null then
    select coalesce(pg_catalog.array_agg(clean_topic), array[]::text[])
      into v_topics
      from (
        select distinct left(btrim(x), 60) as clean_topic
        from unnest(p_future_topics) as x
        where length(btrim(coalesce(x, ''))) between 2 and 60
        limit 6
      ) s;
  end if;

  select exists (
    select 1 from public.event_feedback ef where ef.team_id = v_team.team_id
  ) into v_is_update;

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
  on conflict (team_id) do update set
    submitted_by_email = excluded.submitted_by_email,
    submitted_by_user_id = excluded.submitted_by_user_id,
    event_overall_rating = excluded.event_overall_rating,
    content_quality_rating = excluded.content_quality_rating,
    hands_on_rating = excluded.hands_on_rating,
    mentorship_rating = excluded.mentorship_rating,
    organization_rating = excluded.organization_rating,
    website_overall_rating = excluded.website_overall_rating,
    registration_ease_rating = excluded.registration_ease_rating,
    digital_pass_rating = excluded.digital_pass_rating,
    portal_speed_rating = excluded.portal_speed_rating,
    nps_score = excluded.nps_score,
    would_recommend = excluded.would_recommend,
    favorite_part = excluded.favorite_part,
    website_issues = excluded.website_issues,
    event_suggestions = excluded.event_suggestions,
    future_topics = excluded.future_topics,
    testimonial_consent = excluded.testimonial_consent,
    updated_at = pg_catalog.now()
  returning * into v_row;

  if to_regclass('public.audit_logs') is not null then
    insert into public.audit_logs (actor_email, actor_role, action, target_type, target_id, details)
    values (
      v_email,
      'team_leader',
      case when v_is_update then 'FEEDBACK_UPDATED' else 'FEEDBACK_SUBMITTED' end,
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
    'alreadySubmitted', v_is_update,
    'message', case
      when v_is_update then 'Feedback updated — thank you! Your certificates remain unlocked.'
      else 'Feedback submitted! Thank you — your certificates are now unlocked.'
    end,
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

-- 2. Signed-in Team Leader checks their own feedback gate status
create or replace function public.get_my_feedback_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_required boolean := true;
  v_team record;
  v_row public.event_feedback;
begin
  if v_email = '' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'submitted', false, 'required', true);
  end if;

  select coalesce(ec.feedback_required_for_certificates, true)
    into v_required
    from public.event_config ec
    where ec.id = 'default';
  v_required := coalesce(v_required, true);

  select t.team_id, t.checked_in
    into v_team
    from public.teams t
    where lower(btrim(coalesce(t.leader_email, ''))) = v_email
    order by coalesce(t.checked_in, false) desc, t.registered_at desc nulls last
    limit 1;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'TEAM_NOT_FOUND', 'submitted', false, 'required', v_required);
  end if;

  select *
    into v_row
    from public.event_feedback ef
    where ef.team_id = v_team.team_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'teamId', v_team.team_id,
      'checkedIn', coalesce(v_team.checked_in, false),
      'required', v_required,
      'submitted', false,
      'feedback', null
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'teamId', v_team.team_id,
    'checkedIn', coalesce(v_team.checked_in, false),
    'required', v_required,
    'submitted', true,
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

-- 3. Staff-only lightweight list of team_ids with submitted feedback (CertificateHub badges)
create or replace function public.get_feedback_submitted_team_ids()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_ids jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'teamIds', '[]'::jsonb);
  end if;

  select coalesce(pg_catalog.jsonb_agg(ef.team_id), '[]'::jsonb)
    into v_ids
    from public.event_feedback ef;

  return pg_catalog.jsonb_build_object('ok', true, 'teamIds', v_ids);
end;
$$;

-- 4. Staff-only aggregate analytics + response rows (for IET Sponsor Report & CSV)
create or replace function public.list_event_feedback_analytics()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_total integer := 0;
  v_checked_in integer := 0;
  v_promoters integer := 0;
  v_detractors integer := 0;
  v_recommend integer := 0;
  v_summary jsonb;
  v_topics jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]) then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Staff access required.');
  end if;

  select count(*)::integer into v_total from public.event_feedback;
  select count(*)::integer into v_checked_in from public.teams where coalesce(checked_in, false) = true;
  select
    count(*) filter (where nps_score >= 9)::integer,
    count(*) filter (where nps_score <= 6)::integer,
    count(*) filter (where would_recommend = true)::integer
    into v_promoters, v_detractors, v_recommend
    from public.event_feedback;

  select pg_catalog.jsonb_build_object(
    'totalResponses', v_total,
    'checkedInTeams', v_checked_in,
    'responseRatePct', case when v_checked_in > 0 then round((v_total::numeric / v_checked_in::numeric) * 100, 1) else 0 end,
    'npsScore', case when v_total > 0 then round(((v_promoters::numeric - v_detractors::numeric) / v_total::numeric) * 100, 0) else 0 end,
    'promoters', v_promoters,
    'detractors', v_detractors,
    'recommendPct', case when v_total > 0 then round((v_recommend::numeric / v_total::numeric) * 100, 1) else 0 end,
    'avgEventOverall', coalesce(round(avg(event_overall_rating)::numeric, 2), 0),
    'avgContentQuality', coalesce(round(avg(content_quality_rating)::numeric, 2), 0),
    'avgHandsOn', coalesce(round(avg(hands_on_rating)::numeric, 2), 0),
    'avgMentorship', coalesce(round(avg(mentorship_rating)::numeric, 2), 0),
    'avgOrganization', coalesce(round(avg(organization_rating)::numeric, 2), 0),
    'avgWebsiteOverall', coalesce(round(avg(website_overall_rating)::numeric, 2), 0),
    'avgRegistrationEase', coalesce(round(avg(registration_ease_rating)::numeric, 2), 0),
    'avgDigitalPass', coalesce(round(avg(digital_pass_rating)::numeric, 2), 0),
    'avgPortalSpeed', coalesce(round(avg(portal_speed_rating)::numeric, 2), 0)
  )
  into v_summary
  from public.event_feedback;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('topic', topic, 'count', cnt) order by cnt desc, topic asc), '[]'::jsonb)
    into v_topics
    from (
      select unnest(ef.future_topics) as topic, count(*)::integer as cnt
      from public.event_feedback ef
      group by topic
      order by cnt desc, topic asc
      limit 12
    ) t;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'teamId', ef.team_id,
    'teamName', coalesce(t.team_name, ef.team_id),
    'college', coalesce(t.college, ''),
    'leaderName', coalesce(t.leader_name, ''),
    'submittedByEmail', ef.submitted_by_email,
    'eventOverallRating', ef.event_overall_rating,
    'contentQualityRating', ef.content_quality_rating,
    'handsOnRating', ef.hands_on_rating,
    'mentorshipRating', ef.mentorship_rating,
    'organizationRating', ef.organization_rating,
    'websiteOverallRating', ef.website_overall_rating,
    'registrationEaseRating', ef.registration_ease_rating,
    'digitalPassRating', ef.digital_pass_rating,
    'portalSpeedRating', ef.portal_speed_rating,
    'npsScore', ef.nps_score,
    'wouldRecommend', ef.would_recommend,
    'favoritePart', ef.favorite_part,
    'websiteIssues', ef.website_issues,
    'eventSuggestions', ef.event_suggestions,
    'futureTopics', ef.future_topics,
    'testimonialConsent', ef.testimonial_consent,
    'createdAt', ef.created_at,
    'updatedAt', ef.updated_at
  ) order by ef.updated_at desc), '[]'::jsonb)
  into v_items
  from public.event_feedback ef
  left join public.teams t on t.team_id = ef.team_id;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'summary', v_summary,
    'topTopics', v_topics,
    'items', v_items
  );
end;
$$;

revoke execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) from public, anon;
grant execute on function public.submit_team_feedback(
  integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, text, text, text, text[], boolean
) to authenticated, service_role;

revoke execute on function public.get_my_feedback_status() from public, anon;
grant execute on function public.get_my_feedback_status() to authenticated, service_role;

revoke execute on function public.get_feedback_submitted_team_ids() from public, anon;
grant execute on function public.get_feedback_submitted_team_ids() to authenticated, service_role;

revoke execute on function public.list_event_feedback_analytics() from public, anon;
grant execute on function public.list_event_feedback_analytics() to authenticated, service_role;

analyze public.event_config;
analyze public.event_feedback;
notify pgrst, 'reload schema';
