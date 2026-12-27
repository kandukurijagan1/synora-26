# SYNORA-26 (`CRISPR '26`) — Production Scalability Audit Report

**Audit Baseline Commit:** `4a1667a` (`main` / `origin/main`)  
**Target Capacity:** 300 genuinely concurrent active users (500 safety margin)  
**Stack:** React 18.3 + TypeScript + Vite 6 + Netlify + Supabase (Postgres 17, Free tier) + Google Apps Script (`Code.gs`, `CollegeMailer.gs`)  
**Status of Real 300/500 Staging Load Verification:** **UNVERIFIED** (no isolated staging Supabase project or `k6` binary is available in this environment; see [LOAD_TEST_REPORT.md](./LOAD_TEST_REPORT.md))

---

## Executive Summary

A full source-code audit against HEAD `4a1667a` confirmed **17 P0/P1 scalability, concurrency, and reliability bottlenecks** plus **9 P2/medium-low items**. Every confirmed code-level issue has been remediated in this optimization pass without weakening RLS, registration closure gates, payment verification, or data integrity.

**Critical Infrastructure Honesty Check:**
- Software optimizations eliminate blocking Google Apps Script waits, duplicate submissions, full-table scans, lock contention, hot-row rate-limit contention, unauthenticated WebSockets, and `~534 KB` of unnecessary organizer bundle bloat.
- **Software cannot bypass provider-enforced quotas.** Supabase **Free tier** enforces **200 concurrent Realtime WebSocket connections**, **100 Realtime msg/s**, **~60 direct Postgres connections** (pooled via Supavisor), **500 MB DB**, **1 GB Storage**, and **5 GB egress/month**.
  - **Public, Registration, Digital Pass, Team Portal, and Stage Leaderboard views use `0` Realtime WebSockets** — so 300–500 attendees stay safely at `0` WS.
  - Only **authenticated Organizer / Judge desk tabs** open `1–3` WS each. At `10–25` staff tabs (`15–60` WS), Free tier Realtime holds; if **more staff/judges** open multiple tabs simultaneously or if you require dedicated compute, **daily backups**, and **no project auto-pause**, upgrade to **Supabase Pro (\$25/month)** (500 Realtime WS, 500 msg/s, 8 GB DB, 100 GB Storage, 250 GB egress).

---

## Confirmed Findings & Remediation Matrix

### P0 — Critical Blockers

| ID | Finding | Affected Files & Lines (`4a1667a`) | Root Cause | Implemented Fix |
|---|---|---|---|---|
| **P0-1** | Blocking Apps Script mirror + Base64 double-upload on registration | `src/services/api.ts:1394-1420, 1486-1488` | Client awaited `fetch(scriptUrl)` (12s timeout) after Supabase commit and re-uploaded Base64 receipts URL-encoded (+33% overhead); failures silently dropped Sheet rows & emails | Added durable `public.registration_sync_queue` (Migration `030`) + `supabase/functions/sync-worker/index.ts`; `api.ts` returns immediately after Supabase commit and sends metadata-only best-effort ping (`keepalive: true`) |
| **P0-2** | No idempotency key, synchronous double-submit lock, or dropped-response recovery | `src/components/home/RegistrationSection.tsx:168, 1200-1285` | Async React state `isSubmitting` allowed fast double-taps; random `team_id` generated per click; network drop after commit showed error with no recovery | Added `teams.idempotency_key` partial unique index (`030`), `submitInFlightRef`, persistent `pendingRegRef` key, and automatic `fetchMyRegisteredTeamFromSupabase(true)` recovery on `DUPLICATE_LEADER` / `23505` / network error |
| **P0-3** | Uncached `get_registration_gate_status` full-table scans & duplicate submit checks | `src/services/platformService.ts:258-344`, `RegistrationSection.tsx:350-365`, `022:90-96` | `fetchRegistrationGateStatus` ignored `force` (no TTL cache / dedup); called twice back-to-back on submit; SQL full-scanned `public.teams` | Added `registrationGateCache` (`30s` TTL + dedup), `20s` visibility cooldown, stopped polling once registered, `skipGateRecheck`, and O(1) `public.registration_counters` table in Migration `030` |
| **P0-4** | Global registration serialization lock held too long + redundant RLS gate scan | `029:424`, `022:405-430` | `INSERT` RLS ran `is_registration_currently_open()` (full scan #1), then `enforce_registration_open()` held `event_config FOR NO KEY UPDATE` while running `auth_has_role`, rate limits, full scan #2, and dup-leader check | Refactored `enforce_registration_open()` to run validation, rate limit, per-leader `pg_advisory_xact_lock`, and dup-leader check **before** acquiring `FOR NO KEY UPDATE`; checks O(1) counters inside lock; dropped redundant RLS scan (trigger always runs atomically) |
| **P0-5** | Drive uploads (1–4s each) inside global `ScriptLock` | `google-apps-script/Code.gs:4314, 4483-4494` | `saveReceiptToDrive()` ran inside `ScriptLock`, stalling concurrent check-ins, evaluations, and registrations | Moved Drive uploads **before** `scriptLock.tryLock(10000)` and added support for `supabase://receipts/...` Storage path references from `sync-worker` |
| **P0-6** | `processPendingRegistrationEmails` bugs & unbounded runtime | `google-apps-script/Code.gs:1630-1859` | Ran `repairSheetColumnsAndTimestamps()` every minute, lacked batch/runtime cap (6-min hard kill left rows stuck `"Sending"`), infinite retry on `"Pending"`, fail-open quota catch | Removed repair call from hot loop, added `MAX_EMAILS_PER_RUN = 15`, `MAX_RUNTIME_MS = 240000`, `sending_ts_` 10-min stale recovery, `mail_retry_` 5-attempt dead-letter, fail-closed quota check, dropped false-positive `"pending"` cell scan |
| **P0-7** | `resend_registration_email` dead-end on unmirrored teams & missing lock | `admin-comms/index.ts:881-967`, `Code.gs:5021-5115` | Failed 502 if team wasn't yet in Sheet; no `ScriptLock`; burned team rate-limit slot before config/existence check; no `email_dispatch_log` entry | Added `ScriptLock` + Supabase-verified fallback metadata in `Code.gs`, validated config/team before consuming `resend_mail_team`, added `AbortSignal.timeout(15_000)` and `email_dispatch_log` audit writes |

### P1 — High Impact Bottlenecks

| ID | Finding | Affected Files (`4a1667a`) | Implemented Fix |
|---|---|---|---|
| **P1-1** | Hot-row contention in `consume_rate_limit` / `get_public_pass` | `023:59, 70, 90, 114`, `017:193-201` | Sharded `pass_global` across 8 buckets (`375/min` each = `3,000/min`), PK lookup `t.team_id = v_upper` before `upper()`, added `FOR UPDATE SKIP LOCKED` to cleanup |
| **P1-2** | Expression-index mismatches & concurrent cross-column UTR race | `029:242-299, 637, 677, 712, 888`, `004:21` | Split `OR` into two index-friendly `EXISTS` without `coalesce()` inside `normalize_utr()`, added per-UTR `pg_advisory_xact_lock`, aligned `storage.objects` policy to `idx_teams_leader_email_norm`, bare PK/`problem_statement_locked = true` predicates |
| **P1-3** | Non-HOT `heartbeat_active_session` churn & `App.tsx` heartbeat storms | `016:450, 506-507`, `src/App.tsx:121-137, 287-339` | Skipped no-op `UPDATE` inside 30s when view/meta unchanged; bounded cleanup `LIMIT 500 SKIP LOCKED`; added `20s` client cooldown, removed `registrationStep` from teardown deps, ignored hidden UPI tab switch in `pagehide` beacon |
| **P1-4** | Guaranteed-failing direct `receipts` upload for non-staff + dead Base64 fallback | `src/services/supabaseApi.ts:166-189, 279-309` | Skipped direct `receipts` upload unless session is verified staff; ran Edge Function uploads in parallel (`Promise.allSettled`) with 1 jittered retry; removed dead RLS-blocked Base64 update and surfaced explicit `receiptUploadFailed`/`idCardUploadFailed` |
| **P1-5** | Upload validation/spinner/compression bugs & edit-mode re-uploads | `RegistrationSection.tsx:700-912`, `TeamPortalView.tsx:860` | Added MIME allowlist (`jpeg/png/webp`), `5 MB` cap, `reader.onerror`/`img.onerror`, `e.target.value=''`, `1024px @ 0.68` (legible UTRs), canvas zeroing, cached edit-mode uploaded URLs across retries, aligned `TeamPortalView` `accept` to `pdf/png/jpeg` |
| **P1-6** | Unauthenticated Realtime WS on `#organizer`, no reconnect backoff, duplicate score fetches | `OrganizerPortal.tsx:194`, `supabaseApi.ts:952, 1308, 2197, 2531`, `CertificateHub.tsx:176`, `OrganizerAnalyticsHub.tsx:80`, `JudgingLeaderboard.tsx:165` | Gated Realtime & offline flush behind `if (!isAuthenticated)`; added `createResilientChannel` exponential backoff + status callback + `judge_email=eq.` filter; invalidated `teamsCache` on Realtime events; debounced roster writes (`2s`) and score reloads (`1.5s`); eliminated duplicate `fetchJudgeScores()` calls; `forceConfig=false` on JudgingLeaderboard |
| **P1-7** | Bundle bloat (`OrganizerPortal` `680 KB`, merged `qr` `529 KB`) | `OrganizerPortal.tsx`, `EventConfigManager.tsx`, `vite.config.ts` | Lazy-loaded all 10 organizer tabs, dynamic-imported `appsScriptSource.ts` (`234 KB`), `001_production_upgrade.sql` (`22 KB`), and `html5-qrcode`; split `qr` into `qr-gen` and `qr-scan` |
| **P1-8** | `send-certificate-email` claim leak, no timeouts, no idempotency in `CollegeMailer.gs` | `send-certificate-email/index.ts`, `CollegeMailer.gs`, `CertificateHub.tsx` | Wrapped dispatch in `try/finally` to revert `certificate_emailed_at` on any error; added `AbortSignal.timeout(30_000)` + 1 retry + Resend/Brevo quota fallback + `email_dispatch_log` error check; added `cm_idem_` dedup + explicit `rate_limited` status in `CollegeMailer.gs`; fixed `"5 workers"` copy to `"2 safe workers"` |
| **P1-9** | `admin-comms` campus Wi-Fi NAT starvation & unbounded fetch waits | `admin-comms/index.ts:207-483, 770` | Raised `ticket_ip` to `40/10m` (keeping `ticket_email` `3/10m`); keyed `notify_admin_event` limits by `authUser.id` instead of shared IP; added `AbortSignal.timeout(8_000)` (`15_000` for resend) |
| **P1-10** | Lost-update race in `sync_judge_scores_from_multi` | `027:76-127` | Added per-team `pg_advisory_xact_lock(hashtext('sync_js_' || v_team_id))` before computing multi-judge average |

### P2 — Medium / Low Optimizations Completed

- **Index hygiene (`030`):** Dropped unused/redundant `idx_teams_member_details_gin`, `idx_multi_judge_team`, `idx_user_pings_broadcast_exp`; added `idx_email_log_status_created` and `idx_audit_logs_action_created`.
- **Pagination:** Added `PAGE_SIZE = 500` `.range()` pagination to `listTeamsFromSupabase()` and `visibleRowLimit = 75` pagination to `CertificateHub.tsx`.
- **Duplicate polling & loops:** Skipped `fetchActiveSessions` on `setup` tab, skipped `loadAll()`/`runHealthCheck()` in `EventConfigManager` `live-only` mode, switched `StageLeaderboardView` to `fetchEventConfig(false)`, added `15s` visibility cooldown in `TeamPortalView`.
- **Apps Script safety:** Bounded `bulkMarkAttendance`/`bulkUnmarkAttendance` to concurrency `3`, deduplicated `syncWithGoogleSheet()` + stopped stale Sheet `checkedIn: true` from reverting Supabase unchecks, stripped Base64 in `saveToAttendanceRoster()`, stopped falling back to GAS on invalid non-Pass-ID formats, upgraded `getScriptLockWithRetry()` to exponential backoff + jitter.
- **Memory & CPU:** Zeroed `sharedCanvas` in `buildTeamCertificatesZip()` `finally`, stopped `CanvasBackground` rAF loop while `document.hidden`, removed redundant dynamic import in `CertificateHub`, dropped redundant pre-`EXISTS` query in `submit_team_feedback`.

---

## Remaining Limitations & Live Telemetry Gaps

1. **Live Production DB Telemetry Post-Restart:** Database `max_connections`, live `EXPLAIN ANALYZE` plans, current table/index sizes, and live Realtime connection cap were **not freshly queried** because the Supabase MCP connector was unavailable in this session. Exact read-only diagnostic SQL queries are provided in [EVENT_DAY_MONITORING_GUIDE.md](./EVENT_DAY_MONITORING_GUIDE.md).
- **Legacy Duplicate Test Data (`leader_email`):** Per prior inspection, `18` test rows share `kandukurijagan7@gmail.com`. Therefore Migration `030` intentionally leaves the `idx_teams_leader_email_unique` DDL **commented out** until those test rows are removed.
- **Additional 500/750/1,000-User Enhancements Added (Migration `031` + Traffic Manager):** See [LOAD_BALANCING_ARCHITECTURE.md](./LOAD_BALANCING_ARCHITECTURE.md), [PERFORMANCE_OPTIMIZATION_REPORT.md](./PERFORMANCE_OPTIMIZATION_REPORT.md), [FREE_TIER_CAPACITY_REPORT.md](./FREE_TIER_CAPACITY_REPORT.md), and [DEPLOYMENT_AND_ROLLBACK_GUIDE.md](./DEPLOYMENT_AND_ROLLBACK_GUIDE.md).
- **Deep SRE Pass Fixes (6 Confirmed Additional Issues):**
  1. `src/services/platformService.ts:1776-1801` + `src/App.tsx`: `sendAdminExitBeacon()` previously sent unauthenticated `POST /functions/v1/admin-comms` (`401` cold-start storm on every tab close!); now caches Bearer token via `setCachedAuthBearerToken` and skips completely when unauthenticated.
  2. `src/services/supabaseApi.ts`: `createResilientChannel()` now appends a unique per-mount suffix (`${channelName}-${++realtimeChannelSeq}`) to stop StrictMode/sibling channel name collisions, and resets `trafficController.setRealtimeHealth('UNUSED')` when `teams-realtime-sync` unmounts.
  3. `src/services/storageService.ts`: added 1 transient jittered retry (using CSPRNG `crypto.getRandomValues` — zero `Math.random()`) inside `uploadFileToStorage()` for mobile blips during peak traffic.
  4. `src/components/organizer/LivePresencePanel.tsx:163`: guarded 5s ticker with `if (!document.hidden)` and scaled 20s poll by `trafficController.getPollingMultiplier()`.
  5. `src/components/organizer/SystemHealthPanel.tsx`: switched fixed `setInterval` to dynamic `setTimeout` reschedule reading live `getPollingMultiplier()`.
  6. Added `visibleLimit = 75` pagination (`"Show more"`) to the 4 remaining unpaginated Organizer hubs: `RegistrationsHub.tsx`, `SubmissionsHub.tsx`, `ProblemStatementTrackerPanel.tsx`, and `FeedbackAnalyticsPanel.tsx` (joining `CertificateHub.tsx`, `LivePresencePanel.tsx`, and `OrganizerPortal.tsx`).
3. **Sync Worker Scheduler:** `supabase/functions/sync-worker/index.ts` is implemented and ready, but **must be deployed and scheduled** (e.g., every 1 min via `pg_cron` + `pg_net` or external cron) with `SYNC_WORKER_SECRET`, `APPS_SCRIPT_URL`, and `APPS_SCRIPT_ADMIN_KEY` before it drains `registration_sync_queue`.
4. **Google Apps Script Platform Ceiling:** Regardless of code optimization, Google Apps Script enforces ~30 simultaneous executions, 6-minute execution limit, and Gmail daily quotas (~100/day free Gmail; ~1,500/day Google Workspace). Because registrations now commit to Supabase first, a GAS outage or quota cap **cannot lose registrations**.
5. **Unverified 300/500 Real Staging Capacity:** Real-network 300-user/30-min and 500-user/15-min staging tests have **not** been executed against live Supabase. Treat real capacity as **UNVERIFIED** until `load-tests/k6/synora-mixed-load.js` passes on an isolated staging project.

---

## Infrastructure & Cost Assessment

| Component | Current Tier / Limit | 300 Active Users Fit? | Upgrade Path (Only If Needed) |
|---|---|---|---|
| **Netlify Hosting** | Free CDN (`100 GB`/mo bandwidth, immutable `/assets/*` headers in `netlify.toml`) | Yes (static SPA + code-split chunks) | Pro \$19/mo only if >100 GB bandwidth |
| **Supabase Database & Pooler** | Free (`500 MB` DB, ~60 direct / pooled Supavisor, micro compute) | Borderline for heavy simultaneous writes/bursts; **unverified** | **Pro \$25/mo** (8 GB DB, dedicated compute headroom, daily backups, no auto-pause) |
| **Supabase Realtime** | Free (`200` concurrent WS, `100` msg/s) | Yes for `0`-WS public/team/stage + ≤20 staff tabs | **Pro \$25/mo** (500 concurrent WS, 500 msg/s) |
| **Supabase Storage & Egress** | Free (`1 GB` storage, `5 GB` egress/mo) | Tight for 300 teams × receipts/IDs/decks | Pro \$25/mo (100 GB storage, 250 GB egress) |
| **Supabase Edge Functions** | Free (`500K` invocations/mo) | Yes | Included in Pro (`2M`/mo) |
| **Google Workspace Mailer (`CollegeMailer.gs`)** | ~1,500 emails/day (1 email/team w/ ZIP) | Yes for 300 teams (~20% of quota) | Brevo/Resend backup keys already supported |
