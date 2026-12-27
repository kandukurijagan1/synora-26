# SYNORA-26 — Optimization Changelog

**Baseline Commit:** `4a1667a`  
**Status:** Implemented locally, verified via `typecheck`, automated regression tests, production build, and `npm audit --omit=dev` (NOT committed/pushed and NOT deployed yet).

---

## Database (`supabase/migrations/`)
- **Added** [`030_scalability_queue_indexes_and_locks.sql`](./supabase/migrations/030_scalability_queue_indexes_and_locks.sql) (additive, idempotent, non-destructive):
  - `public.registration_sync_queue` (metadata-only payload, RLS locked to `service_role`, `enqueue_registration_sync_on_insert` trigger, `claim_registration_sync_jobs` w/ `SKIP LOCKED` + 5-min stale reclaim, `complete_registration_sync_job` w/ exponential backoff + jitter + permanent/transient classification, `get_registration_sync_queue_stats` staff RPC, `requeue_failed_sync_jobs` admin RPC).
  - `public.teams.idempotency_key` + `chk_teams_idempotency_key_len` + partial unique index `idx_teams_idempotency_key_unique`. (Commented DDL retained for post-cleanup unique `leader_email` index.)
  - `public.registration_counters` + `trg_maintain_registration_counters` + O(1) `get_registration_gate_status()`.
  - Refactored `enforce_registration_open()`: lock-free validation, rate limit, per-leader `pg_advisory_xact_lock`, and dup-leader check moved **before** `event_config FOR NO KEY UPDATE`; removed redundant `is_registration_currently_open()` check from `teams` INSERT RLS policy.
  - Expression-index alignment & cross-column UTR lock: split `OR` into two index-friendly `EXISTS` without `coalesce()` inside `normalize_utr()` + `pg_advisory_xact_lock('utr_' || v_norm)` in `prevent_duplicate_utr()`, `check_utr_available()`, and `update_my_registered_team()`.
  - Aligned `storage.objects` `"Authenticated upload submissions"` policy to `idx_teams_leader_email_norm`; PK/partial-index alignment in `lock_team_problem_statement_google()` and `get_problem_statement_usage()`.
  - Sharded `get_public_pass()` global bucket across 8 shards (`375/min` each = `3,000/min`) + PK lookup first; added `SKIP LOCKED` to `consume_rate_limit()` cleanup.
  - Skipped redundant 30s no-op `UPDATE` + bounded `SKIP LOCKED` cleanup in `heartbeat_active_session()`.
  - Added per-team advisory lock in `sync_judge_scores_from_multi()` (eliminates concurrent judge lost-update race).
  - Removed redundant pre-`INSERT` `EXISTS` query in `submit_team_feedback()`.
  - Dropped redundant `idx_teams_member_details_gin`, `idx_multi_judge_team`, `idx_user_pings_broadcast_exp`; added `idx_email_log_status_created` and `idx_audit_logs_action_created`.

## Edge Functions (`supabase/functions/`)
- **Added** [`sync-worker/index.ts`](./supabase/functions/sync-worker/index.ts): drains `registration_sync_queue` sequentially to `Code.gs` with `AbortSignal.timeout(15_000)`, idempotent duplicate-`teamId` success, transient/permanent/rate-limited error classification, authenticated by `SYNC_WORKER_SECRET` or Admin JWT.
- **Updated** [`send-certificate-email/index.ts`](./supabase/functions/send-certificate-email/index.ts): guaranteed `certificate_emailed_at` claim release in `try/finally` on all failures/early returns; `AbortSignal.timeout(30_000)` + 1 transient retry on `CollegeMailer.gs`; `AbortSignal.timeout(15_000)` + quota-exceeded fallback to Resend/Brevo; `idempotencyKey` passed to `CollegeMailer.gs`; logged `email_dispatch_log` insert errors.
- **Updated** [`admin-comms/index.ts`](./supabase/functions/admin-comms/index.ts): raised `ticket_ip` to `40/600s` (campus Wi-Fi NAT friendly while keeping `ticket_email = 3/600s`); keyed `notify_admin_event` limits by `authUser.id`; added `AbortSignal.timeout(8_000)` (`15_000` for resend); checked config/team before consuming `resend_mail_team`; forwarded Supabase metadata fallback to `Code.gs`; wrote resend results to `email_dispatch_log`.

## Google Apps Script (`google-apps-script/` & `src/data/appsScriptSource.ts`)
- **Updated** [`Code.gs`](./google-apps-script/Code.gs) & byte-synced [`appsScriptSource.ts`](./src/data/appsScriptSource.ts) (`226,467` bytes):
  - Moved `saveReceiptToDrive()` uploads outside `ScriptLock` + supported `supabase://receipts/...` Storage path references.
  - Hardened `processPendingRegistrationEmails()`: dropped `repairSheetColumnsAndTimestamps()` from 1-min hot loop, added `MAX_EMAILS_PER_RUN = 15`, `MAX_RUNTIME_MS = 240000`, `sending_ts_` 10-min stale recovery, `mail_retry_` 5-attempt dead-letter, fail-closed quota catch, dropped false-positive cell scan.
  - Hardened `handleResendConfirmation()`: added `ScriptLock` + Supabase-verified fallback metadata.
  - Upgraded `getScriptLockWithRetry()` to exponential backoff + randomized jitter.
- **Updated** [`CollegeMailer.gs`](./google-apps-script/CollegeMailer.gs): added 10-min `CacheService` `idempotencyKey` dedup (`cm_idem_`) and explicit `status: "rate_limited"` response.

## Frontend Services & UI (`src/`, `vite.config.ts`)
- [`src/types/index.ts`](./src/types/index.ts): added `idempotencyKey`, `skipGateRecheck`, `receiptUploadFailed`, `idCardUploadFailed`, `recoveredExisting`.
- [`src/services/platformService.ts`](./src/services/platformService.ts): added `registrationGateCache` (`30s` TTL + dedup), `fetchRegistrationSyncQueueStats()`, `requeueFailedSyncJobs()`.
- [`src/services/supabaseApi.ts`](./src/services/supabaseApi.ts): skipped guaranteed-failing direct `receipts` upload for non-staff; sent `idempotency_key` (with `42703` fallback); parallel `Promise.allSettled` + 1 jittered retry on Edge uploads; removed dead Base64 fallback; added `PAGE_SIZE = 500` `.range()` pagination on `listTeamsFromSupabase()`; introduced `createResilientChannel()` with exponential reconnect backoff, status callbacks, cache invalidation, and `judge_email=eq.` filter.
- [`src/services/api.ts`](./src/services/api.ts): made `registerTeam()` non-blocking after Supabase commit (metadata-only `keepalive: true` ping, no Base64 double-upload); added `skipGateRecheck`; bounded `bulkMarkAttendance`/`bulkUnmarkAttendance` to concurrency `3`; deduplicated `syncWithGoogleSheet()` + stopped stale Sheet `checkedIn: true` reverting Supabase unchecks; stripped Base64 in `saveToAttendanceRoster()`; stopped GAS fallback on invalid non-Pass-ID formats.
- [`src/components/home/RegistrationSection.tsx`](./src/components/home/RegistrationSection.tsx): added `submitInFlightRef`, persistent `pendingRegRef` idempotency key, automatic dropped-response recovery via `fetchMyRegisteredTeamFromSupabase(true)`, cached gate polling + `20s` visibility cooldown + stop polling after register, MIME/5 MB/`onerror`/`e.target.value=''`/`1024px @ 0.68`/canvas zeroing on uploads, edit-mode uploaded URL caching across retries.
- [`src/App.tsx`](./src/App.tsx): added `20s` heartbeat cooldown, removed `registrationStep` from teardown deps, ignored hidden UPI tab switch in `pagehide` beacon.
- [`src/components/organizer/OrganizerPortal.tsx`](./src/components/organizer/OrganizerPortal.tsx): lazy-loaded all 10 tabs, dynamic-imported `appsScriptSource.ts` and `html5-qrcode`, gated Realtime/sync behind `if (!isAuthenticated)`, invalidated `teamsCache`, debounced roster saves (`2s`), skipped `fetchActiveSessions` on `setup`, added Admin `Retry Sync (N)` pill.
- [`src/components/organizer/EventConfigManager.tsx`](./src/components/organizer/EventConfigManager.tsx): dynamic-imported `001_production_upgrade.sql?raw`, skipped `loadAll()`/`runHealthCheck()` in `live-only` mode.
- [`src/components/organizer/CertificateHub.tsx`](./src/components/organizer/CertificateHub.tsx): added `visibleRowLimit = 75` pagination, debounced Realtime score reloads (`1500ms`), removed duplicate `fetchJudgeScores()`, removed redundant dynamic import, corrected `"5 workers"` copy to `"2 safe workers"`.
- [`src/components/organizer/OrganizerAnalyticsHub.tsx`](./src/components/organizer/OrganizerAnalyticsHub.tsx): debounced Realtime reloads (`1500ms`), removed duplicate `fetchJudgeScores()`.
- [`src/components/organizer/JudgingLeaderboard.tsx`](./src/components/organizer/JudgingLeaderboard.tsx): switched Realtime/poll to `fetchEventConfig(false)`, added `judgeEmail` filter for `showJudgeDeskOnly`, slow `120s` safety poll + `30s` fallback poll when WS disconnected.
- [`src/components/team/TeamPortalView.tsx`](./src/components/team/TeamPortalView.tsx): `15s` visibility/focus cooldown, aligned deck `accept` to `application/pdf,image/png,image/jpeg`.
- [`src/components/stage/StageLeaderboardView.tsx`](./src/components/stage/StageLeaderboardView.tsx): switched to `fetchEventConfig(false)`.
- [`src/components/home/CanvasBackground.tsx`](./src/components/home/CanvasBackground.tsx): paused rAF loop while `document.hidden`.
- [`src/utils/certificateGenerator.ts`](./src/utils/certificateGenerator.ts): zeroed `sharedCanvas` in `buildTeamCertificatesZip()` `finally`.
- [`vite.config.ts`](./vite.config.ts): split `qr` chunk into `qr-gen` (`qrcode`, `qr-code-styling`) and `qr-scan` (`html5-qrcode`, `jsqr`).

## Load Tests & Regression Tests
- **Added** [`load-tests/k6/synora-mixed-load.js`](./load-tests/k6/synora-mixed-load.js) & [`load-tests/k6/README.md`](./load-tests/k6/README.md).
- **Added** [`load-tests/run-staging-mixed.mjs`](./load-tests/run-staging-mixed.mjs).
- **Added** [`tests/scalability-and-queue.test.mjs`](./tests/scalability-and-queue.test.mjs).
- **Updated** [`tests/security-and-contracts.test.mjs`](./tests/security-and-contracts.test.mjs) (2 assertions aligned to `tel_act_uid` & `120_000` safety poll).

## Before vs After Bundle Sizes (Exact PowerShell Gzip Measurement)

| Chunk | Before (`4a1667a`) | After (Optimized) | Delta |
|---|---|---|---|
| `OrganizerPortal-*.js` | `680.3 KB` raw / `151.2 KB` gz | **`143.8 KB` raw / `32.8 KB` gz** | **-78.9% raw / -78.3% gz** |
| `qr-*.js` (merged) → `qr-gen` | `528.9 KB` raw / `166.4 KB` gz | **`72.1 KB` raw / `23.7 KB` gz** (passes only) | **-86.4% raw / -85.8% gz on `#pass`** |
| `qr-scan-*.js` (camera only) | *(inside merged `qr`)* | `494.6 KB` raw / `153.9 KB` gz (lazy on scan) | Loaded on demand |
| `appsScriptSource-*.js` | *(inside `OrganizerPortal`)* | `228.8 KB` raw / `51.2 KB` gz (lazy on modal) | Loaded on demand |
| `001_production_upgrade-*.js` | *(inside `OrganizerPortal`)* | `21.5 KB` raw / `5.4 KB` gz (lazy on copy) | Loaded on demand |
| All 10 Organizer Tabs | *(inside `OrganizerPortal`)* | Separate chunks `6.2 KB`–`83.3 KB` raw | Loaded on demand |
| `index-*.js` (initial entry) | `384.5 KB` raw / `95.7 KB` gz | `390.1 KB` raw / `97.6 KB` gz | +1.5% (+1.9 KB gz for recovery/queue logic) |
| **Total `dist/assets` (all lazy + eager)** | `3,103.4 KB` raw / `861.1 KB` gz | `3,156.6 KB` raw / `888.3 KB` gz | Code split shifts ~78% off initial Organizer load |
