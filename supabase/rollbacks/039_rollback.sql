-- Rollback for Migration 039: restores Migration 037/038 definitions
-- Safe: delete any 'firebase' rows only if you are rolling back Firebase completely;
-- otherwise keep the expanded CHECK constraint to preserve referential integrity.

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
