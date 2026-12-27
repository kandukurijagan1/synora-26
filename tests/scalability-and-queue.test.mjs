import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Migration 030 adds durable metadata-only sync queue with SKIP LOCKED & backoff', () => {
  const sql = readText('supabase/migrations/030_scalability_queue_indexes_and_locks.sql');
  assert.match(sql, /create table if not exists public\.registration_sync_queue/i);
  assert.match(sql, /for update skip locked/i);
  assert.match(sql, /revoke all on public\.registration_sync_queue from public, anon, authenticated/i);
  assert.match(sql, /enqueue_registration_sync_on_insert/i);
  assert.doesNotMatch(
    sql.match(/create or replace function public\.enqueue_registration_sync_on_insert[\s\S]*?\$\$;/i)?.[0] || '',
    /payment_screenshot_base64|college_id_card_base64|team_password/i
  );
  assert.match(sql, /claim_registration_sync_jobs/i);
  assert.match(sql, /complete_registration_sync_job/i);
  assert.match(sql, /get_registration_sync_queue_stats/i);
  assert.match(sql, /requeue_failed_sync_jobs/i);
});

test('Migration 030 adds idempotency_key, O(1) counters, index fixes, and lock reduction', () => {
  const sql = readText('supabase/migrations/030_scalability_queue_indexes_and_locks.sql');
  assert.match(sql, /add column if not exists idempotency_key text/i);
  assert.match(sql, /idx_teams_idempotency_key_unique/i);
  assert.match(sql, /create table if not exists public\.registration_counters/i);
  assert.match(sql, /trg_maintain_registration_counters/i);
  // Leader advisory lock before global event_config FOR NO KEY UPDATE
  const enf = sql.match(/create or replace function public\.enforce_registration_open[\s\S]*?\$\$;/i)?.[0] || '';
  assert.ok(enf.indexOf("leader_reg_") > 0 && enf.indexOf("leader_reg_") < enf.indexOf('for no key update'));
  // Per-UTR advisory lock and split index-friendly EXISTS (no coalesce wrapper around normalize_utr)
  assert.match(sql, /hashtext\('utr_' \|\| v_norm\)/i);
  assert.doesNotMatch(sql, /normalize_utr\(coalesce\(t\.addon_txn_id/i);
  // Sharded global pass limiter (8 shards)
  assert.match(sql, /pass_global:' \|\| v_shard::text, 375, 60/i);
  // Per-team advisory lock in judge score sync
  assert.match(sql, /hashtext\('sync_js_' \|\| v_team_id\)/i);
  // Redundant indexes dropped & missing indexes added
  assert.match(sql, /drop index if exists public\.idx_teams_member_details_gin/i);
  assert.match(sql, /drop index if exists public\.idx_multi_judge_team/i);
  assert.match(sql, /drop index if exists public\.idx_user_pings_broadcast_exp/i);
  assert.match(sql, /idx_email_log_status_created/i);
  assert.match(sql, /idx_audit_logs_action_created/i);
  // Must NOT prematurely enforce unique leader_email while test duplicates exist
  assert.doesNotMatch(sql, /^\s*create unique index.*leader_email/im);
});

test('Registration path is non-blocking, idempotent, and recovers dropped responses', () => {
  const api = readText('src/services/api.ts');
  const sbApi = readText('src/services/supabaseApi.ts');
  const reg = readText('src/components/home/RegistrationSection.tsx');
  const platform = readText('src/services/platformService.ts');

  assert.match(api, /skipGateRecheck/);
  assert.match(api, /keepalive:\s*true/);
  assert.match(api, /if \(!isSupabaseConfigured\)/);
  assert.match(sbApi, /idempotency_key/);
  assert.match(sbApi, /Promise\.allSettled/);
  assert.match(sbApi, /receiptUploadFailed/);
  assert.match(reg, /submitInFlightRef/);
  assert.match(reg, /getOrCreateIdempotencyKey/);
  assert.match(reg, /fetchMyRegisteredTeamFromSupabase\(true\)/);
  assert.match(platform, /const registrationGateCache = createTtlCache/);
});

test('Realtime subscriptions use backoff, auth gating, and cache invalidation', () => {
  const sbApi = readText('src/services/supabaseApi.ts');
  const org = readText('src/components/organizer/OrganizerPortal.tsx');
  const judging = readText('src/components/organizer/JudgingLeaderboard.tsx');
  const cert = readText('src/components/organizer/CertificateHub.tsx');

  assert.match(sbApi, /function createResilientChannel/);
  assert.match(sbApi, /invalidateTeamsCache\(\)/);
  assert.match(sbApi, /judge_email=eq\./);
  assert.match(org, /if \(!isAuthenticated\) return;/);
  assert.match(org, /React\.lazy\(/);
  assert.match(org, /import\('\.\.\/\.\.\/data\/appsScriptSource'\)/);
  assert.match(org, /import\('html5-qrcode'\)/);
  assert.match(judging, /showJudgeDeskOnly \? judgeEmail : undefined/);
  assert.match(cert, /visibleRowLimit/);
  assert.doesNotMatch(cert, /5 workers/);
});

test('Edge Functions & sync-worker have timeouts, claim release, and campus Wi-Fi limits', () => {
  const syncWorker = readText('supabase/functions/sync-worker/index.ts');
  const certFn = readText('supabase/functions/send-certificate-email/index.ts');
  const commsFn = readText('supabase/functions/admin-comms/index.ts');

  assert.match(syncWorker, /claim_registration_sync_jobs/);
  assert.match(syncWorker, /complete_registration_sync_job/);
  assert.match(syncWorker, /AbortSignal\.timeout\(15_000\)/);
  assert.match(certFn, /finally\s*\{\s*if \(claimed && !sent\)/);
  assert.match(certFn, /AbortSignal\.timeout\(30_000\)/);
  assert.match(certFn, /idempotencyKey/);
  assert.match(commsFn, /'ticket_ip', clientIp, 40, 600/);
  assert.match(commsFn, /'alert_uid', authUser\.id/);
  assert.match(commsFn, /AbortSignal\.timeout\(8_000\)/);
  assert.match(commsFn, /AbortSignal\.timeout\(15_000\)/);
});

test('Apps Script Code.gs & CollegeMailer.gs harden locking, queue bounds, and idempotency', () => {
  const codeGs = readText('google-apps-script/Code.gs');
  const collegeGs = readText('google-apps-script/CollegeMailer.gs');

  assert.match(codeGs, /MAX_EMAILS_PER_RUN = 15/);
  assert.match(codeGs, /MAX_RUNTIME_MS = 240000/);
  assert.match(codeGs, /sending_ts_/);
  assert.match(codeGs, /mail_retry_/);
  assert.match(codeGs, /Math\.pow\(2, Math\.min\(attempt, 5\)\)/);
  // Drive uploads happen BEFORE ScriptLock acquisition in handleRegisterTeam
  assert.ok(codeGs.indexOf('uploadLabelId') > 0 && codeGs.indexOf('uploadLabelId') < codeGs.indexOf('var scriptLock = LockService.getScriptLock()'));
  assert.match(collegeGs, /cm_idem_/);
  assert.match(collegeGs, /status: isRateLimit \? "rate_limited" : "error"/);
});

test('Bundle split keeps qr-gen and qr-scan separate and load tests refuse production', () => {
  const viteCfg = readText('vite.config.ts');
  const k6Script = readText('load-tests/k6/synora-mixed-load.js');
  const nodeRunner = readText('load-tests/run-staging-mixed.mjs');

  assert.match(viteCfg, /return 'qr-gen'/);
  assert.match(viteCfg, /return 'qr-scan'/);
  assert.match(k6Script, /kkxhnsqtigeqgcbljniu/);
  assert.match(k6Script, /REFUSED:/);
  assert.match(nodeRunner, /kkxhnsqtigeqgcbljniu/);
  assert.match(nodeRunner, /REFUSED:/);
});

test('Edge Functions allow approved Netlify origin without wildcard and sync-worker cron uses Vault', () => {
  // Verify explicit approved Netlify origin (never wildcard '*') across all 4 Edge Functions
  for (const fnPath of [
    'supabase/functions/sync-worker/index.ts',
    'supabase/functions/send-certificate-email/index.ts',
    'supabase/functions/admin-comms/index.ts',
    'supabase/functions/upload-registration-doc/index.ts',
  ]) {
    const src = readText(fnPath);
    const block = src.slice(src.indexOf('DEFAULT_ALLOWED_ORIGINS'), src.indexOf('function buildCorsHeaders'));
    assert.match(block, /https:\/\/synorahackathon\.netlify\.app/, `${fnPath} missing Netlify origin`);
    assert.doesNotMatch(block, /'\*'/, `${fnPath} must not wildcard DEFAULT_ALLOWED_ORIGINS`);
  }

  // Verify Vault-backed pg_cron schedule template exists with zero hardcoded secrets
  const cronSql = readText('supabase/schedules/sync_worker_cron.sql');
  assert.match(cronSql, /vault\.decrypted_secrets/);
  assert.match(cronSql, /x-sync-worker-secret/);
  assert.match(cronSql, /synora-sync-worker-every-minute/);
});
