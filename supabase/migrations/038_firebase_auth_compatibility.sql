-- ============================================================================
-- Migration 038: Firebase Third-Party Auth Compatibility (Non-UUID `sub` Safe)
-- ============================================================================
-- Purpose:
--   1. Firebase Authentication issues 28-character alphanumeric `sub` IDs
--      (e.g. `abc123XYZ...`), NOT UUIDs. Calling Supabase's built-in `auth.uid()`
--      on a Firebase JWT throws `invalid input syntax for type uuid`.
--   2. Introduces `public.safe_auth_uid()` which returns `sub::uuid` when `sub`
--      is already a valid UUID (Supabase Auth / Cognito), and deterministically
--      derives a collision-resistant UUID from `md5(iss || ':' || sub)` when
--      `sub` is a non-UUID external provider ID (Firebase).
--   3. Updates `public.auth_email_is_verified()` to use `public.safe_auth_uid()`.
-- ============================================================================

create or replace function public.safe_auth_uid()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sub text := pg_catalog.btrim(coalesce(auth.jwt() ->> 'sub', ''));
  v_iss text := pg_catalog.btrim(coalesce(auth.jwt() ->> 'iss', ''));
  v_hash text;
begin
  if v_sub = '' then
    return null;
  end if;

  if v_sub ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_sub::uuid;
  end if;

  v_hash := pg_catalog.md5(v_iss || ':' || v_sub);
  return (
    pg_catalog.substr(v_hash, 1, 8) || '-' ||
    pg_catalog.substr(v_hash, 9, 4) || '-' ||
    '4' || pg_catalog.substr(v_hash, 14, 3) || '-' ||
    'a' || pg_catalog.substr(v_hash, 18, 3) || '-' ||
    pg_catalog.substr(v_hash, 21, 12)
  )::uuid;
end;
$$;

grant execute on function public.safe_auth_uid() to anon, authenticated, service_role;

create or replace function public.auth_email_is_verified()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    case
      when public.safe_auth_uid() is null then false
      when pg_catalog.lower(coalesce(auth.jwt() ->> 'email_verified', '')) = 'true' then true
      when pg_catalog.lower(coalesce(auth.jwt() ->> 'email_verified', '')) = 'false' then false
      else exists (
        select 1
        from auth.users u
        where u.id = public.safe_auth_uid()
          and u.email_confirmed_at is not null
      )
    end;
$$;

grant execute on function public.auth_email_is_verified() to anon, authenticated, service_role;

do $$
declare
  r record;
  v_def text;
begin
  for r in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosrc ilike '%auth.uid()%'
  loop
    v_def := pg_catalog.pg_get_functiondef(r.oid);
    v_def := pg_catalog.replace(v_def, 'auth.uid()', 'public.safe_auth_uid()');
    execute v_def;
  end loop;
end;
$$;
