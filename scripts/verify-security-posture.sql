-- Read-Only Live Security Posture Verifier (run in Supabase SQL Editor — staging OR prod)
-- Does NOT modify any data or schema.

with checks as (
  select 'tables_missing_rls' as check_name,
         count(*)::text as actual,
         '0' as expected
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity

  union all

  select 'permissive_all_using_true',
         count(*)::text,
         '0'
  from pg_catalog.pg_policies
  where schemaname = 'public'
    and upper(cmd) = 'ALL'
    and pg_catalog.regexp_replace(coalesce(qual, ''), '[\s\(\)]+', '', 'g') = 'true'

  union all

  select 'security_definer_missing_search_path',
         count(*)::text,
         '0'
  from pg_catalog.pg_proc pr
  join pg_catalog.pg_namespace n on n.oid = pr.pronamespace
  where n.nspname = 'public'
    and pr.prosecdef = true
    and not exists (
      select 1 from pg_catalog.unnest(coalesce(pr.proconfig, array[]::text[])) cfg
      where cfg like 'search_path=%'
    )

  union all

  select 'teams_insert_policy_count',
         count(*)::text,
         '1'
  from pg_catalog.pg_policies
  where schemaname = 'public' and tablename = 'teams' and upper(cmd) = 'INSERT'

  union all

  select 'anon_table_write_grants',
         count(*)::text,
         '0'
  from information_schema.role_table_grants
  where table_schema = 'public'
    and grantee = 'anon'
    and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')

  union all

  select 'audit_logs_immutable_trigger',
         count(*)::text,
         '>=1'
  from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid = t.tgrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'audit_logs'
    and t.tgname = 'trg_immutable_audit_logs' and not t.tgisinternal

  union all

  select 'security_alerts_immutable_trigger',
         count(*)::text,
         '>=1'
  from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid = t.tgrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'security_alerts'
    and t.tgname = 'trg_security_alerts_no_tamper' and not t.tgisinternal

  union all

  select 'active_admins_in_organizer_access',
         count(*)::text,
         '>=1'
  from public.organizer_access
  where role = 'admin'

  union all

  select 'unacked_critical_security_alerts',
         count(*)::text,
         '0'
  from public.security_alerts
  where acknowledged = false and severity = 'critical'
)
select
  check_name,
  actual,
  expected,
  case
    when expected = '>=1' then case when actual::integer >= 1 then 'PASS' else 'FAIL' end
    when actual = expected then 'PASS'
    else 'REVIEW'
  end as status
from checks;
