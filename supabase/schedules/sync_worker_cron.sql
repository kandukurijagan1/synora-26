-- ============================================================================
-- Synora-26: Scheduled `sync-worker` Trigger via `pg_cron` + `pg_net` + Vault
-- ============================================================================
-- PREREQUISITES (Staging first, then Production after approval):
--   1. Apply migrations 030, 031, and 032.
--   2. Enable extensions `pg_cron`, `pg_net`, and `supabase_vault` (Dashboard
--      -> Database -> Extensions).
--   3. Deploy Edge Function:
--        supabase functions deploy sync-worker --no-verify-jwt
--   4. Store secrets in Supabase Vault (NEVER hardcode secrets in SQL files!):
--        select vault.create_secret('https://<STAGING_PROJECT_REF>.supabase.co', 'synora_project_url');
--        select vault.create_secret('<RANDOM_32+_CHAR_SYNC_WORKER_SECRET>', 'synora_sync_worker_secret');
--      And set the EXACT same `SYNC_WORKER_SECRET` in Edge Function Secrets.
--   5. Run the schedule block below in SQL Editor.
-- ============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Idempotently replace any existing schedule before creating
do $$
begin
  if exists (select 1 from cron.job where jobname = 'synora-sync-worker-every-minute') then
    perform cron.unschedule('synora-sync-worker-every-minute');
  end if;
end;
$$;

select cron.schedule(
  'synora-sync-worker-every-minute',
  '* * * * *',
  $$
  select
    net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'synora_project_url' limit 1)
             || '/functions/v1/sync-worker',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-sync-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'synora_sync_worker_secret' limit 1)
      ),
      body := '{"limit": 10}'::jsonb,
      timeout_milliseconds := 20000
    ) as request_id;
  $$
);

-- Verification queries:
--   select jobid, jobname, schedule, active from cron.job where jobname = 'synora-sync-worker-every-minute';
--   select status_code, error_msg, created from net._http_response order by created desc limit 10;
--   select * from public.get_registration_sync_queue_stats();
--   select * from public.get_system_health_snapshot();
--
-- Rollback / pause:
--   select cron.unschedule('synora-sync-worker-every-minute');
