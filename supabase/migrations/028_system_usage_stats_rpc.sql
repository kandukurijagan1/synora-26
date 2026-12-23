-- ============================================================================
-- Migration 028: Staff-Only System Usage Stats RPC (DB + Storage + Mail Logs)
-- ============================================================================
-- Zero-PII, read-only RPC powering the live storage & email quota bar inside
-- Certificates, Eligibility & Mail Hub (and Event Setup if reused later).
-- Strictly restricted to authenticated staff (`admin`, `coordinator`, `verifier`).
-- Safe, additive, idempotent.
-- ============================================================================

create or replace function public.get_system_usage_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_db_bytes bigint := 0;
  v_storage_bytes bigint := 0;
  v_storage_files bigint := 0;
  v_receipts_bytes bigint := 0;
  v_submissions_bytes bigint := 0;
  v_email_total bigint := 0;
  v_email_today bigint := 0;
begin
  if not public.auth_has_role(array['admin'::text, 'coordinator'::text, 'verifier'::text]) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Staff access required.');
  end if;

  select pg_database_size(current_database()) into v_db_bytes;

  select
    coalesce(sum(coalesce((metadata ->> 'size')::bigint, 0)), 0),
    count(*)::bigint,
    coalesce(sum(coalesce((metadata ->> 'size')::bigint, 0)) filter (where bucket_id = 'receipts'), 0),
    coalesce(sum(coalesce((metadata ->> 'size')::bigint, 0)) filter (where bucket_id = 'submissions'), 0)
  into v_storage_bytes, v_storage_files, v_receipts_bytes, v_submissions_bytes
  from storage.objects;

  select
    count(*) filter (where coalesce(status, 'sent') = 'sent')::bigint,
    count(*) filter (where coalesce(status, 'sent') = 'sent' and created_at >= date_trunc('day', now()))::bigint
  into v_email_total, v_email_today
  from public.email_dispatch_log;

  return jsonb_build_object(
    'ok', true,
    'dbBytes', v_db_bytes,
    'dbLimitBytes', 524288000,
    'storageBytes', v_storage_bytes,
    'storageLimitBytes', 1073741824,
    'storageFiles', v_storage_files,
    'receiptsBytes', v_receipts_bytes,
    'submissionsBytes', v_submissions_bytes,
    'emailLogsTotal', v_email_total,
    'emailLogsToday', v_email_today,
    'checkedAt', now()
  );
end;
$$;

revoke execute on function public.get_system_usage_stats() from public, anon;
grant execute on function public.get_system_usage_stats() to authenticated, service_role;

notify pgrst, 'reload schema';
