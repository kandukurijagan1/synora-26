-- ============================================================================
-- Complete Rollback Script for Migration 037
-- Drops the 4 external_auth_identities FKs + triggers, drops the registry
-- table, and restores pre-037 `auth_has_role()`.
-- Note: RLS InitPlan `(SELECT public.auth_has_role(...))` is strictly faster
-- with identical authorization semantics and is safe to retain or recreate.
-- ============================================================================

do $$
declare
  v_spec record;
  v_exists regclass;
begin
  for v_spec in
    select * from (values
      ('active_sessions', 'active_sessions_user_id_ext_fkey'),
      ('user_ping_dismissals', 'user_ping_dismissals_user_id_ext_fkey'),
      ('support_tickets', 'support_tickets_user_id_ext_fkey'),
      ('event_feedback', 'event_feedback_submitted_by_user_id_ext_fkey')
    ) as t(tbl, fk_name)
  loop
    v_exists := pg_catalog.to_regclass('public.' || v_spec.tbl);
    if v_exists is null then
      continue;
    end if;
    execute pg_catalog.format('drop trigger if exists trg_enforce_auth_identity_link on public.%I', v_spec.tbl);
    execute pg_catalog.format('alter table public.%I drop constraint if exists %I', v_spec.tbl, v_spec.fk_name);
  end loop;
end $$;

drop function if exists public.enforce_external_auth_identity_link();
drop table if exists public.external_auth_identities;

create or replace function public.auth_has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.organizer_access oa
    where lower(oa.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and oa.role = any(p_roles)
  );
$$;

revoke execute on function public.auth_has_role(text[]) from public, anon;
grant execute on function public.auth_has_role(text[]) to authenticated, service_role;

notify pgrst, 'reload schema';
