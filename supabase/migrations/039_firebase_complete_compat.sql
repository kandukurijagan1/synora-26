-- ============================================================================
-- Migration 039: Complete Firebase Third-Party Auth Compatibility & Hardening
-- ============================================================================
-- Fixes 4 confirmed root causes uncovered during deep forensic audit:
--   1. `public.external_auth_identities` CHECK constraint only allowed
--      ('supabase', 'cognito'), rejecting/blocking `'firebase'` identities.
--   2. `public.enforce_external_auth_identity_link()` mislabeled Firebase
--      `https://securetoken.google.com/<project>` identities as `'supabase'`.
--   3. `public.auth_has_role(p_roles text[])` checked `auth.jwt() ->> 'email'`
--      without checking `public.auth_email_is_verified()`.
--   4. Migration 038 widened EXECUTE grants on `auth_email_is_verified()` and
--      `safe_auth_uid()` to `PUBLIC` / `anon`; restoring least-privilege grants
--      to `authenticated, service_role` (SECURITY DEFINER triggers/RPCs owned by
--      `postgres` continue to execute them cleanly).
--
-- Rollback: `supabase/rollbacks/039_rollback.sql`
-- ============================================================================

-- 1. Allow 'firebase' in external_auth_identities.provider CHECK constraint
alter table public.external_auth_identities
  drop constraint if exists external_auth_identities_provider_check;

alter table public.external_auth_identities
  add constraint external_auth_identities_provider_check
  check (provider = any (array['supabase'::text, 'cognito'::text, 'firebase'::text]));

-- 2. Recognize Firebase issuer in enforce_external_auth_identity_link()
create or replace function public.enforce_external_auth_identity_link()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_col text := tg_argv[0];
  v_target_uid uuid;
  v_jwt_uid uuid := public.safe_auth_uid();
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

  -- Case A: UUID exists in native Supabase auth.users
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

  -- Case B: Active verified external identity (Firebase or Amazon Cognito Third-Party Auth)
  if v_jwt_uid is not null and v_jwt_uid = v_target_uid and v_jwt_email <> '' and public.auth_email_is_verified() then
    v_provider := case
      when v_jwt_iss like 'https://securetoken.google.com/%' then 'firebase'
      when v_jwt_iss like '%cognito-idp.%' then 'cognito'
      else 'supabase'
    end;
    insert into public.external_auth_identities (user_id, provider, email, email_verified)
    values (v_target_uid, v_provider, v_jwt_email, true)
    on conflict (user_id) do update set last_seen_at = pg_catalog.now();
    return new;
  end if;

  raise exception 'Referential integrity violation: % (%) does not correspond to a verified auth identity.', v_col, v_target_uid
    using errcode = '23503';
end;
$$;

-- 3. Require verified email in auth_has_role() (prevents unverified external claims matching organizer_access)
create or replace function public.auth_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select
    public.auth_email_is_verified()
    and exists (
      select 1
      from public.organizer_access oa
      where oa.email = pg_catalog.lower(pg_catalog.btrim(coalesce(auth.jwt() ->> 'email', '')))
        and oa.role = any(p_roles)
    );
$$;

-- 4. Restore least-privilege EXECUTE grants (never expose helpers directly to PUBLIC/anon)
revoke execute on function public.safe_auth_uid() from public, anon;
grant execute on function public.safe_auth_uid() to authenticated, service_role;

revoke execute on function public.auth_email_is_verified() from public, anon;
grant execute on function public.auth_email_is_verified() to authenticated, service_role;

revoke execute on function public.auth_has_role(text[]) from public, anon;
grant execute on function public.auth_has_role(text[]) to authenticated, service_role;
