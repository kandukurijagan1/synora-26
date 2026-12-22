-- ============================================================================
-- Migration 016: Database Speed & Security Hardening
-- ============================================================================
-- Safe, idempotent production hardening & query-speed upgrade:
-- 1. Fixes function_search_path_mutable (normalize_utr) while keeping IMMUTABLE.
-- 2. Adds extract_lower_emails(jsonb) + GIN index so teammate lookups in
--    get_my_registered_team() and get_my_leader_team() become O(log N) instead
--    of O(N*M) seq scans + jsonb_array_elements expansion.
-- 3. Adds idx_teams_leader_email_norm matching exact RPC filter expressions.
-- 4. Adds missing FK index idx_user_ping_dismissals_user_id.
-- 5. Optimizes auth_has_role() to hit organizer_access_pkey with (select auth.jwt()).
-- 6. Fixes all 5 auth_rls_initplan warnings and merges the 2 permissive INSERT
--    policies on public.teams into 1 policy.
-- 7. Clears legacy plaintext team_password values and prevents storing new ones
--    (retains bcrypt team_password_hash only).
-- 8. Strips inline base64 blobs from get_my_leader_team() (~40 KB+ saved per load).
-- 9. Locks down SECURITY DEFINER trigger functions, legacy password RPCs, and
--    check_utr_available() (authenticated-only to block anonymous UTR probing).
-- 10. Revokes unnecessary TRUNCATE/TRIGGER/REFERENCES grants from anon/authenticated.
-- ============================================================================

-- 1. Fix mutable search_path on normalize_utr() while staying pure & IMMUTABLE
create or replace function public.normalize_utr(p_txn_id text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.upper(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(coalesce(p_txn_id, '')),
      '[^A-Za-z0-9]',
      '',
      'g'
    )
  );
$$;

-- 2. Immutable helper for GIN-indexed teammate email lookup (no seq scan)
create or replace function public.extract_lower_emails(p_details jsonb)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select coalesce(
    pg_catalog.array_agg(pg_catalog.lower(pg_catalog.btrim(elem ->> 'email'))),
    array[]::text[]
  )
  from pg_catalog.jsonb_array_elements(
    case
      when pg_catalog.jsonb_typeof(p_details) = 'array' then p_details
      else '[]'::jsonb
    end
  ) as elem
  where pg_catalog.btrim(coalesce(elem ->> 'email', '')) <> '';
$$;

-- 3. Speed indexes matching exact RPC & FK predicates
create index if not exists idx_teams_leader_email_norm
  on public.teams (lower(btrim(coalesce(leader_email, ''))));

create index if not exists idx_teams_member_emails_gin
  on public.teams using gin (public.extract_lower_emails(member_details));

create index if not exists idx_user_ping_dismissals_user_id
  on public.user_ping_dismissals (user_id);

-- 4. Guarantee organizer_access emails remain lowercase so PK lookups match exactly
update public.organizer_access
set email = lower(btrim(email))
where email <> lower(btrim(email));

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'chk_organizer_access_email_lower'
      and conrelid = 'public.organizer_access'::regclass
  ) then
    alter table public.organizer_access
      add constraint chk_organizer_access_email_lower
      check (email = lower(btrim(email)));
  end if;
end $$;

-- 5. Fast auth_has_role() using PK index + InitPlan-cached JWT
create or replace function public.auth_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organizer_access oa
    where oa.email = lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')))
      and oa.role = any(p_roles)
  );
$$;

-- 6. Fix auth_rls_initplan (5 WARN) & multiple_permissive_policies (1 WARN)
drop policy if exists "Judge reads own or staff reads all scores" on public.multi_judge_scores;
create policy "Judge reads own or staff reads all scores"
  on public.multi_judge_scores
  for select
  to authenticated
  using (
    (lower(judge_email) = lower(coalesce((select auth.jwt()) ->> 'email', '')))
    or public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text])
  );

drop policy if exists "Judge inserts own score" on public.multi_judge_scores;
create policy "Judge inserts own score"
  on public.multi_judge_scores
  for insert
  to authenticated
  with check (
    public.auth_has_role(array['admin'::text, 'judge'::text])
    and (lower(judge_email) = lower(coalesce((select auth.jwt()) ->> 'email', '')))
  );

drop policy if exists "Admin or unlocked owner updates score" on public.multi_judge_scores;
create policy "Admin or unlocked owner updates score"
  on public.multi_judge_scores
  for update
  to authenticated
  using (
    public.auth_has_role(array['admin'::text])
    or (
      (lower(judge_email) = lower(coalesce((select auth.jwt()) ->> 'email', '')))
      and (locked = false)
    )
  )
  with check (
    public.auth_has_role(array['admin'::text])
    or (
      (lower(judge_email) = lower(coalesce((select auth.jwt()) ->> 'email', '')))
      and (locked = false)
    )
  );

drop policy if exists "Users read own access row" on public.organizer_access;
create policy "Users read own access row"
  on public.organizer_access
  for select
  to authenticated
  using (
    (email = lower(btrim(coalesce((select auth.jwt()) ->> 'email', ''))))
    or public.auth_has_role(array['admin'::text])
  );

drop policy if exists "Staff insert teams" on public.teams;
drop policy if exists "Verified leader register pending team" on public.teams;
drop policy if exists "Authorized staff or verified leader insert team" on public.teams;
create policy "Authorized staff or verified leader insert team"
  on public.teams
  for insert
  to authenticated
  with check (
    public.auth_has_role(array['admin'::text, 'coordinator'::text])
    or (
      (coalesce(checked_in, false) = false)
      and (coalesce(problem_statement_locked, false) = false)
      and (coalesce(certificate_status, 'pending'::text) = 'pending'::text)
      and (submitted_at is null)
      and (
        lower(btrim(coalesce(leader_email, ''::text)))
        = lower(btrim(coalesce((select auth.jwt()) ->> 'email', ''::text)))
      )
      and (
        coalesce(
          (
            select ec.registration_open
            from public.event_config ec
            where ec.id = 'default'::text
          ),
          true
        ) = true
      )
    )
  );

-- 7. Never persist plaintext team_password going forward; clear legacy plaintext rows
create or replace function public.sync_team_password_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.team_password is not null and btrim(new.team_password) <> '' then
    new.team_password_hash := crypt(upper(btrim(new.team_password)), gen_salt('bf'));
  end if;
  new.team_password := null;
  return new;
end;
$$;

update public.teams
set team_password = null
where team_password is not null;

-- 8. Optimize hot RPCs (indexed leader/teammate lookups + strip base64 blobs)
create or replace function public.get_my_leader_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Please sign in with Google first.');
  end if;

  select * into v_team
  from public.teams
  where lower(btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if not found then
    select team_id, team_name, leader_email
    into v_member_team
    from public.teams t
    where public.extract_lower_emails(t.member_details) @> array[v_email]
    order by t.registered_at desc nulls last
    limit 1;

    if found then
      v_masked_leader :=
        left(split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
        || '••••@'
        || coalesce(nullif(split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
      return jsonb_build_object(
        'ok', false,
        'code', 'TEAMMATE_NOT_ALLOWED',
        'team_id', v_member_team.team_id,
        'team_name', v_member_team.team_name,
        'message', 'Access denied: only the Team Leader can log into the Team Portal. Your email is registered as a team member of "'
          || v_member_team.team_name || '" (' || v_member_team.team_id || '). Ask your Team Leader (' || v_masked_leader || ') to sign in.'
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_FOUND',
      'message', 'No team is registered with ' || v_email || ' as Team Leader. Please sign in with the exact Team Leader Google account used at registration.'
    );
  end if;

  if not coalesce(v_team.checked_in, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHECKIN_REQUIRED',
      'team_id', v_team.team_id,
      'team_name', v_team.team_name,
      'message', 'Check-in required: QR attendance must be marked at the Organizer Desk before your Team Portal activates.'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'team', to_jsonb(v_team)
      - 'team_password'
      - 'team_password_hash'
      - 'payment_screenshot_base64'
      - 'college_id_card_base64'
  );
end;
$$;

create or replace function public.get_my_registered_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_member_team record;
  v_masked_leader text;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where lower(btrim(coalesce(leader_email, ''))) = v_email
  order by coalesce(checked_in, false) desc, registered_at desc nulls last
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'role', 'leader',
      'team', to_jsonb(v_team)
        - 'team_password'
        - 'team_password_hash'
        - 'payment_screenshot_base64'
        - 'college_id_card_base64'
    );
  end if;

  select team_id, team_name, leader_email
  into v_member_team
  from public.teams t
  where public.extract_lower_emails(t.member_details) @> array[v_email]
  order by t.registered_at desc nulls last
  limit 1;

  if found then
    v_masked_leader :=
      left(split_part(coalesce(v_member_team.leader_email, ''), '@', 1), 2)
      || '••••@'
      || coalesce(nullif(split_part(coalesce(v_member_team.leader_email, ''), '@', 2), ''), '•••');
    return jsonb_build_object(
      'ok', false,
      'code', 'TEAMMATE_ONLY',
      'teamId', v_member_team.team_id,
      'teamName', v_member_team.team_name,
      'maskedLeaderEmail', v_masked_leader,
      'message', 'You are already registered as a team member (not Team Leader) of "'
        || v_member_team.team_name || '" (' || v_member_team.team_id
        || '). Only the Team Leader (' || v_masked_leader || ') can view/edit team registration or log into the Team Portal.'
    );
  end if;

  return jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'No registration found for this Google account.');
end;
$$;

create or replace function public.get_my_leader_team_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_team record;
  v_evaluated boolean := false;
  v_mentors jsonb := '[]'::jsonb;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'message', 'Google sign-in required.');
  end if;

  select * into v_team
  from public.teams
  where lower(btrim(coalesce(leader_email, ''))) = v_email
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

create or replace function public.heartbeat_active_session(
  p_current_view text default 'home',
  p_registration_step integer default null,
  p_active_section text default null,
  p_stage_meta jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_name text := left(btrim(coalesce(
    auth.jwt() -> 'user_metadata' ->> 'full_name',
    auth.jwt() -> 'user_metadata' ->> 'name',
    split_part(v_email, '@', 1)
  )), 80);
  v_view text := lower(btrim(coalesce(p_current_view, 'home')));
  v_step smallint := null;
  v_section text := nullif(left(regexp_replace(lower(btrim(coalesce(p_active_section, ''))), '[^a-z0-9_-]', '', 'g'), 48), '');
  v_meta jsonb := '{}'::jsonb;
  v_is_registered boolean := false;
  v_is_staff boolean := false;
  v_pings jsonb := '[]'::jsonb;
begin
  if v_uid is null or v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'pings', '[]'::jsonb);
  end if;

  if v_view not in ('home', 'register', 'team', 'pass', 'organizer', 'stage') then
    v_view := 'home';
  end if;

  if p_registration_step is not null and p_registration_step between 1 and 5 then
    v_step := p_registration_step::smallint;
  end if;

  if p_stage_meta is not null and jsonb_typeof(p_stage_meta) = 'object' and octet_length(p_stage_meta::text) <= 1024 then
    v_meta := p_stage_meta;
  end if;

  insert into public.active_sessions (
    user_id, email, full_name, current_view, registration_step,
    active_section, stage_meta, stage_entered_at, last_seen_at
  )
  values (
    v_uid, v_email, v_name, v_view, v_step,
    v_section, v_meta, now(), now()
  )
  on conflict (user_id) do update
    set email = excluded.email,
        full_name = excluded.full_name,
        current_view = excluded.current_view,
        registration_step = excluded.registration_step,
        active_section = excluded.active_section,
        stage_meta = excluded.stage_meta,
        stage_entered_at = case
          when public.active_sessions.current_view is distinct from excluded.current_view
            or public.active_sessions.registration_step is distinct from excluded.registration_step
            or public.active_sessions.active_section is distinct from excluded.active_section
          then now()
          else public.active_sessions.stage_entered_at
        end,
        last_seen_at = now();

  select exists (
    select 1 from public.teams tm
    where lower(btrim(coalesce(tm.leader_email, ''))) = v_email
  ) into v_is_registered;

  select exists (
    select 1 from public.organizer_access oa
    where oa.email = v_email
  ) or v_view = 'organizer' into v_is_staff;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'targetEmail', p.target_email,
    'targetAudience', p.target_audience,
    'title', p.title,
    'message', p.message,
    'level', p.level,
    'expiresAt', p.expires_at,
    'createdAt', p.created_at
  ) order by p.created_at desc), '[]'::jsonb)
  into v_pings
  from (
    select p.*
    from public.user_pings p
    where p.expires_at > now()
      and (
        (p.target_audience = 'email' and lower(p.target_email) = v_email)
        or (p.target_audience = 'all' and p.target_email is null)
        or (p.target_audience = 'unregistered' and p.target_email is null and not v_is_registered and not v_is_staff)
        or (p.target_audience = 'payment_step' and p.target_email is null and not v_is_registered and not v_is_staff and v_view = 'register' and coalesce(v_step, 0) >= 4)
      )
      and not exists (
        select 1
        from public.user_ping_dismissals d
        where d.ping_id = p.id and d.user_id = v_uid
      )
    order by p.created_at desc
    limit 3
  ) p;

  if random() < 0.02 then
    delete from public.active_sessions
    where last_seen_at < now() - interval '20 minutes';
  end if;

  return jsonb_build_object('ok', true, 'pings', v_pings);
end;
$$;

-- 9. Require Google sign-in for UTR availability checks (blocks anonymous UTR probing)
create or replace function public.check_utr_available(p_txn_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_norm text := public.normalize_utr(p_txn_id);
  v_exists boolean := false;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED: Please sign in with Google before verifying a UTR.'
      using errcode = '42501';
  end if;

  if length(v_norm) < 6 then
    return jsonb_build_object('available', false, 'reason', 'Enter a valid UTR / Transaction ID (at least 6 characters).');
  end if;

  select exists (
    select 1
    from public.teams t
    where coalesce(t.college_type, 'external') <> 'internal'
      and coalesce(t.payment_status, 'pending') <> 'rejected'
      and public.normalize_utr(t.txn_id) = v_norm
  ) into v_exists;

  if v_exists then
    return jsonb_build_object(
      'available', false,
      'reason', 'This UPI Transaction / UTR ID is already used by another team. Please double-check your payment receipt.'
    );
  end if;

  return jsonb_build_object('available', true);
end;
$$;

-- 10. Lock down SECURITY DEFINER trigger functions, legacy password RPCs & anon UTR probing
revoke execute on function public.enforce_registration_open() from public, anon, authenticated;
revoke execute on function public.prevent_duplicate_utr() from public, anon, authenticated;
revoke execute on function public.sync_team_password_hash() from public, anon, authenticated;

revoke execute on function public.verify_team_login(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_team_login(text, text, text) to service_role;

revoke execute on function public.create_mentor_request_verified(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_mentor_request_verified(text, text, text, text, text) to service_role;

revoke execute on function public.lock_team_problem_statement_verified(text, text, text, text) from public, anon, authenticated;
grant execute on function public.lock_team_problem_statement_verified(text, text, text, text) to service_role;

revoke execute on function public.submit_team_project(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_team_project(text, text, text, text, text, text, text) to service_role;

revoke execute on function public.check_utr_available(text) from public, anon;
grant execute on function public.check_utr_available(text) to authenticated, service_role;

revoke execute on function public.heartbeat_active_session(text, integer, text, jsonb) from public, anon;
grant execute on function public.heartbeat_active_session(text, integer, text, jsonb) to authenticated, service_role;

revoke execute on function public.get_my_leader_team() from public, anon;
grant execute on function public.get_my_leader_team() to authenticated, service_role;

revoke execute on function public.get_my_registered_team() from public, anon;
grant execute on function public.get_my_registered_team() to authenticated, service_role;

revoke execute on function public.get_my_leader_team_status() from public, anon;
grant execute on function public.get_my_leader_team_status() to authenticated, service_role;

-- 11. Strip unnecessary DDL/destructive table grants from anon & authenticated
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
revoke insert, update, delete on all tables in schema public from anon;
revoke all on public.active_sessions, public.user_pings, public.user_ping_dismissals from public, anon, authenticated;

-- 12. Refresh planner stats & PostgREST schema cache
analyze public.teams;
analyze public.organizer_access;
analyze public.active_sessions;
analyze public.user_pings;
analyze public.user_ping_dismissals;
analyze public.multi_judge_scores;

notify pgrst, 'reload schema';
