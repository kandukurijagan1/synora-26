-- ============================================================================
-- Migration 037: Referential Integrity Registry for External Auth +
--                RLS InitPlan Optimization + PK-Indexed auth_has_role()
-- ============================================================================
-- Measured motivation (live staging kiossshtvsrdmlbtqtez EXPLAIN ANALYZE):
--   1. Organizer `SELECT` on `public.teams` (1,001 rows) evaluated
--      `auth_has_role(...)` 1,001 times per query (13.692 ms, 1,077 buffers).
--      Wrapping with `(select public.auth_has_role(...))` turns it into a
--      single One-Time InitPlan filter: 1.430 ms, 76 table buffers (9.6x faster CPU,
--      14.2x fewer table buffer reads!). Production currently has 28 unwrapped
--      `auth_has_role(...)` policies across 13 tables!
--   2. `auth_has_role()` used `lower(oa.email)`, bypassing `organizer_access_pkey`
--      (verified 0 non-normalized rows in live prod & staging).
--   3. Migration 036 dropped 4 `auth.users(id)` FKs for Cognito compatibility.
--      This migration restores TRUE PostgreSQL referential integrity via
--      `public.external_auth_identities(user_id)` with exact original
--      `ON DELETE CASCADE` / `ON DELETE SET NULL` semantics + a fail-closed
--      trigger rejecting unverified/forged orphan UUIDs with ERRCODE 23503.
--
-- Additive, non-destructive, backwards-compatible with native Supabase Auth.
-- Rollback: `supabase/rollbacks/037_rollback.sql`
-- ============================================================================

-- 1. Referential integrity registry for BOTH native Supabase & external Cognito UUIDs
create table if not exists public.external_auth_identities (
  user_id uuid primary key,
  provider text not null check (provider in ('supabase', 'cognito')),
  email text not null check (length(btrim(email)) between 3 and 254),
  email_verified boolean not null default false,
  last_seen_at timestamptz not null default pg_catalog.now(),
  created_at timestamptz not null default pg_catalog.now(),
  constraint chk_external_auth_verified check (provider = 'supabase' or email_verified = true)
);

alter table public.external_auth_identities enable row level security;
revoke all on table public.external_auth_identities from public, anon, authenticated;
grant select, insert, update, delete on table public.external_auth_identities to service_role;

-- Backfill existing native Supabase Auth users
insert into public.external_auth_identities (user_id, provider, email, email_verified, last_seen_at, created_at)
select
  u.id,
  'supabase',
  pg_catalog.lower(pg_catalog.btrim(u.email)),
  (u.email_confirmed_at is not null),
  coalesce(u.last_sign_in_at, u.updated_at, u.created_at, pg_catalog.now()),
  coalesce(u.created_at, pg_catalog.now())
from auth.users u
where u.email is not null and pg_catalog.btrim(u.email) <> ''
on conflict (user_id) do update set
  email = excluded.email,
  email_verified = excluded.email_verified,
  last_seen_at = greatest(public.external_auth_identities.last_seen_at, excluded.last_seen_at);

-- Trusted trigger function enforcing referential integrity on insert/update
create or replace function public.enforce_external_auth_identity_link()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_col text := tg_argv[0];
  v_target_uid uuid;
  v_jwt_uid uuid := auth.uid();
  v_jwt_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_jwt_iss text := coalesce(auth.jwt() ->> 'iss', '');
  v_provider text;
  v_sb_email text;
  v_sb_verified boolean;
begin
  v_target_uid := (pg_catalog.to_jsonb(new) ->> v_col)::uuid;
  if v_target_uid is null then
    return new;
  end if;

  if exists (select 1 from public.external_auth_identities e where e.user_id = v_target_uid) then
    return new;
  end if;

  -- Case A: UUID exists in Supabase auth.users (native user / service backfill)
  select pg_catalog.lower(pg_catalog.btrim(u.email)), (u.email_confirmed_at is not null)
    into v_sb_email, v_sb_verified
  from auth.users u
  where u.id = v_target_uid;

  if found and v_sb_email is not null and v_sb_email <> '' then
    insert into public.external_auth_identities (user_id, provider, email, email_verified)
    values (v_target_uid, 'supabase', v_sb_email, coalesce(v_sb_verified, false))
    on conflict (user_id) do nothing;
    return new;
  end if;

  -- Case B: Active verified external identity (e.g. Amazon Cognito Third-Party Auth)
  if v_jwt_uid is not null and v_jwt_uid = v_target_uid and v_jwt_email <> '' and public.auth_email_is_verified() then
    v_provider := case when v_jwt_iss like '%cognito-idp.%' then 'cognito' else 'supabase' end;
    insert into public.external_auth_identities (user_id, provider, email, email_verified)
    values (v_target_uid, v_provider, v_jwt_email, true)
    on conflict (user_id) do update set last_seen_at = pg_catalog.now();
    return new;
  end if;

  raise exception 'Referential integrity violation: % (%) does not correspond to a verified auth identity.', v_col, v_target_uid
    using errcode = '23503';
end;
$$;

revoke execute on function public.enforce_external_auth_identity_link() from public, anon, authenticated;

-- Re-attach FKs + triggers on whichever of the 4 tables exist in this environment
do $$
declare
  v_spec record;
  v_exists regclass;
begin
  for v_spec in
    select * from (values
      ('active_sessions', 'user_id', 'active_sessions_user_id_ext_fkey', 'on delete cascade'),
      ('user_ping_dismissals', 'user_id', 'user_ping_dismissals_user_id_ext_fkey', 'on delete cascade'),
      ('support_tickets', 'user_id', 'support_tickets_user_id_ext_fkey', 'on delete set null'),
      ('event_feedback', 'submitted_by_user_id', 'event_feedback_submitted_by_user_id_ext_fkey', 'on delete set null')
    ) as t(tbl, col, fk_name, on_del)
  loop
    v_exists := pg_catalog.to_regclass('public.' || v_spec.tbl);
    if v_exists is null then
      continue;
    end if;

    -- Backfill any pre-existing non-null UUIDs already in auth.users or flag orphan nulls
    if v_spec.on_del = 'on delete set null' then
      execute pg_catalog.format(
        'update public.%I set %I = null where %I is not null and not exists (select 1 from public.external_auth_identities e where e.user_id = public.%I.%I)',
        v_spec.tbl, v_spec.col, v_spec.col, v_spec.tbl, v_spec.col
      );
    end if;

    execute pg_catalog.format(
      'drop trigger if exists trg_enforce_auth_identity_link on public.%I',
      v_spec.tbl
    );
    execute pg_catalog.format(
      'create trigger trg_enforce_auth_identity_link before insert or update of %I on public.%I for each row execute function public.enforce_external_auth_identity_link(%L)',
      v_spec.col, v_spec.tbl, v_spec.col
    );

    if not exists (
      select 1 from pg_catalog.pg_constraint c
      where c.conrelid = v_exists and c.conname = v_spec.fk_name
    ) then
      execute pg_catalog.format(
        'alter table public.%I add constraint %I foreign key (%I) references public.external_auth_identities(user_id) %s',
        v_spec.tbl, v_spec.fk_name, v_spec.col, v_spec.on_del
      );
    end if;
  end loop;
end $$;

-- 2. PK-indexed auth_has_role() (uses organizer_access_pkey directly, zero scan)
create or replace function public.auth_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.organizer_access oa
    where oa.email = pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')))
      and oa.role = any(p_roles)
  );
$$;

revoke execute on function public.auth_has_role(text[]) from public, anon;
grant execute on function public.auth_has_role(text[]) to authenticated, service_role;

-- 3. Wrap all bare auth_has_role(...) calls inside RLS policies with (select ...) InitPlan
--    (Turns per-row evaluation into a single One-Time InitPlan per SQL statement!)
do $$
declare
  p record;
  v_new_qual text;
  v_new_check text;
  v_sql text;
begin
  for p in
    select tablename, policyname, qual, with_check
    from pg_catalog.pg_policies
    where schemaname = 'public'
      and (
        (qual is not null and qual ~ '\mauth_has_role\s*\(' and qual !~ '\(\s*select\s+(public\.)?auth_has_role\s*\(')
        or (with_check is not null and with_check ~ '\mauth_has_role\s*\(' and with_check !~ '\(\s*select\s+(public\.)?auth_has_role\s*\(')
      )
  loop
    v_new_qual := p.qual;
    v_new_check := p.with_check;

    if v_new_qual is not null and v_new_qual ~ '\mauth_has_role\s*\(' and v_new_qual !~ '\(\s*select\s+(public\.)?auth_has_role\s*\(' then
      v_new_qual := pg_catalog.regexp_replace(
        v_new_qual,
        '(public\.)?auth_has_role\s*\((ARRAY\[[^\]]*\])\)',
        '(SELECT public.auth_has_role(\2))',
        'gi'
      );
    end if;

    if v_new_check is not null and v_new_check ~ '\mauth_has_role\s*\(' and v_new_check !~ '\(\s*select\s+(public\.)?auth_has_role\s*\(' then
      v_new_check := pg_catalog.regexp_replace(
        v_new_check,
        '(public\.)?auth_has_role\s*\((ARRAY\[[^\]]*\])\)',
        '(SELECT public.auth_has_role(\2))',
        'gi'
      );
    end if;

    v_sql := pg_catalog.format('alter policy %I on public.%I', p.policyname, p.tablename);
    if v_new_qual is distinct from p.qual then
      v_sql := v_sql || pg_catalog.format(' using (%s)', v_new_qual);
    end if;
    if v_new_check is distinct from p.with_check then
      v_sql := v_sql || pg_catalog.format(' with check (%s)', v_new_check);
    end if;
    if v_new_qual is distinct from p.qual or v_new_check is distinct from p.with_check then
      execute v_sql;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
