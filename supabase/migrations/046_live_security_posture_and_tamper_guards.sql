-- Migration 046: Live Security Posture Scanner & Audit-Log Truncate Protection
-- Strictly additive & non-destructive. Safe to run on staging first, then production.
-- Does NOT modify existing registrations, teams, payments, scores, or certificates.

-- 1. Guarantee TRUNCATE protection on public.audit_logs (complements Migration 017 row trigger)
create or replace function public.prevent_audit_log_truncate()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  raise exception 'IMMUTABLE_AUDIT_LOG: audit_logs cannot be truncated.'
    using errcode = '42501';
end;
$$;

revoke all on function public.prevent_audit_log_truncate() from public, anon, authenticated;

drop trigger if exists trg_no_truncate_audit_logs on public.audit_logs;
create trigger trg_no_truncate_audit_logs
  before truncate on public.audit_logs
  for each statement execute function public.prevent_audit_log_truncate();

-- 2. Admin-only live PostgreSQL security posture RPC (read-only snapshot)
create or replace function public.get_security_posture()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_tables_missing_rls integer := 0;
  v_tables_missing_rls_list jsonb := '[]'::jsonb;
  v_permissive_all_policies integer := 0;
  v_definer_missing_search_path integer := 0;
  v_teams_insert_policies integer := 0;
  v_anon_write_grants integer := 0;
  v_audit_immutable boolean := false;
  v_alerts_immutable boolean := false;
  v_lockdown_active boolean := false;
  v_registration_open boolean := false;
  v_admin_count integer := 0;
  v_unacked_critical integer := 0;
  v_unacked_high integer := 0;
  v_alerts_24h integer := 0;
begin
  if not public.auth_has_role(array['admin']) then
    return jsonb_build_object(
      'ok', false,
      'code', 'FORBIDDEN',
      'message', 'Admin permission required.'
    );
  end if;

  -- Public tables without RLS enabled
  select count(*)::integer,
         coalesce(jsonb_agg(sub.tablename), '[]'::jsonb)
  into v_tables_missing_rls, v_tables_missing_rls_list
  from (
    select c.relname as tablename
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not c.relrowsecurity
    order by c.relname
    limit 10
  ) sub;

  -- Overly permissive FOR ALL policies using literal true
  select count(*)::integer into v_permissive_all_policies
  from pg_catalog.pg_policies p
  where p.schemaname = 'public'
    and upper(p.cmd) = 'ALL'
    and pg_catalog.regexp_replace(coalesce(p.qual, ''), '[\s\(\)]+', '', 'g') = 'true';

  -- SECURITY DEFINER functions in public missing explicit search_path
  select count(*)::integer into v_definer_missing_search_path
  from pg_catalog.pg_proc pr
  join pg_catalog.pg_namespace n on n.oid = pr.pronamespace
  where n.nspname = 'public'
    and pr.prosecdef = true
    and not exists (
      select 1
      from pg_catalog.unnest(coalesce(pr.proconfig, array[]::text[])) cfg
      where cfg like 'search_path=%'
    );

  -- public.teams INSERT policies count (expected: 1)
  select count(*)::integer into v_teams_insert_policies
  from pg_catalog.pg_policies p
  where p.schemaname = 'public'
    and p.tablename = 'teams'
    and upper(p.cmd) = 'INSERT';

  -- Write grants held by anon on any public table (expected: 0)
  select count(*)::integer into v_anon_write_grants
  from information_schema.role_table_grants g
  where g.table_schema = 'public'
    and g.grantee = 'anon'
    and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');

  -- Immutability triggers present
  select exists (
    select 1
    from pg_catalog.pg_trigger t
    join pg_catalog.pg_class c on c.oid = t.tgrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'audit_logs'
      and t.tgname = 'trg_immutable_audit_logs'
      and not t.tgisinternal
  ) into v_audit_immutable;

  select exists (
    select 1
    from pg_catalog.pg_trigger t
    join pg_catalog.pg_class c on c.oid = t.tgrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'security_alerts'
      and t.tgname = 'trg_security_alerts_no_tamper'
      and not t.tgisinternal
  ) into v_alerts_immutable;

  -- Config & admin state
  select coalesce(ec.security_lockdown, false),
         coalesce(ec.registration_open, false)
  into v_lockdown_active, v_registration_open
  from public.event_config ec
  where ec.id = 'default'::text;

  select count(*)::integer into v_admin_count
  from public.organizer_access oa
  where oa.role = 'admin';

  -- Alert counts
  select
    count(*) filter (where acknowledged = false and severity = 'critical')::integer,
    count(*) filter (where acknowledged = false and severity = 'high')::integer,
    count(*) filter (where created_at >= now() - interval '24 hours')::integer
  into v_unacked_critical, v_unacked_high, v_alerts_24h
  from public.security_alerts;

  return jsonb_build_object(
    'ok', true,
    'checkedAt', now(),
    'tablesMissingRls', v_tables_missing_rls,
    'tablesMissingRlsList', v_tables_missing_rls_list,
    'permissiveAllPolicies', v_permissive_all_policies,
    'definerWithoutSearchPath', v_definer_missing_search_path,
    'teamsInsertPolicyCount', v_teams_insert_policies,
    'anonWriteGrants', v_anon_write_grants,
    'auditLogsImmutable', v_audit_immutable,
    'securityAlertsImmutable', v_alerts_immutable,
    'lockdownActive', v_lockdown_active,
    'registrationOpen', v_registration_open,
    'adminCount', v_admin_count,
    'unackedCriticalAlerts', v_unacked_critical,
    'unackedHighAlerts', v_unacked_high,
    'alertsLast24h', v_alerts_24h
  );
end;
$$;

revoke all on function public.get_security_posture() from public, anon;
grant execute on function public.get_security_posture() to authenticated, service_role;

notify pgrst, 'reload schema';
