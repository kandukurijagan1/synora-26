# SYNORA-26 — Performance Optimization Report

**Baseline Commit:** `4a1667a`  
**Verification:** `typecheck` exit `0`, **`71/71` tests passed**, `vite build` exit `0`, `npm audit --omit=dev` **`0 vulnerabilities`**, `Code.gs` & `CollegeMailer.gs` syntax verified, and `TrafficController` runtime behavior verified via Node `--experimental-strip-types`.

---

## 1. Bundle Splitting & Initial Payload (Exact Vite Build Output)

| Asset / Chunk | Baseline (`4a1667a`) | Optimized (Latest) | Impact |
|---|---|---|---|
| `OrganizerPortal-*.js` | `680.3 KB` raw / `151.2 KB` gz | **`147.25 kB` raw / `33.63 kB` gz** | **-78.4% raw / -77.8% gz** |
| `qr-*.js` (merged) → `qr-gen` | `528.9 KB` raw / `166.4 KB` gz | **`73.81 kB` raw / `24.51 kB` gz** | **-86% raw on `#pass`** |
| `qr-scan-*.js` (camera only) | *(inside merged `qr`)* | `506.51 kB` raw / `158.05 kB` gz | Loaded only on Scan click |
| `appsScriptSource-*.js` | *(inside `OrganizerPortal`)* | `238.57 kB` raw / `53.22 kB` gz | Loaded only on Script modal |
| `001_production_upgrade-*.js` | *(inside `OrganizerPortal`)* | `21.97 kB` raw / `5.51 kB` gz | Loaded only on SQL copy |
| `EventConfigManager-*.js` | *(inside `OrganizerPortal`)* | `79.49 kB` raw / `18.03 kB` gz | Includes `SystemHealthPanel`; lazy |
| Remaining 9 Organizer Tabs | *(inside `OrganizerPortal`)* | `6.34 kB`–`85.26 kB` each | Loaded on tab click |
| `index-*.js` (entry) | `384.5 KB` raw / `95.7 KB` gz | `409.68 kB` raw / `103.00 kB` gz | +7.3 KB gz adds `TrafficController`, idempotency, recovery, SWR |

---

## 2. Network, Caching & Backend Load Reduction

| Optimization | Before (`4a1667a`) | After |
|---|---|---|
| **Static PNG/JPG/ICO CDN caching** (`certificate-template.png` `613 KB`, QRs, logo) | No explicit `Cache-Control` | `max-age=86400, stale-while-revalidate=604800` in [`netlify.toml`](./netlify.toml) & [`public/_headers`](./public/_headers) |
| **Registration critical path** | Awaited 12s GAS mirror + re-uploaded Base64 (+33% payload) | Supabase-first commit returns immediately; durable `registration_sync_queue` (`030`) + metadata-only `P3` circuit-broken mirror |
| **Gate status checks** | Uncached full-table scan of `teams`, double-called on submit | O(1) `registration_counters` + `30s` strict TTL cache (NO stale auth!) + single submit check (`skipGateRecheck`) |
| **Public read-only caches** | TTL only | **SWR (`swrMs`) + in-flight coalescing** on `eventConfig`, `problemStatements`, `psUsage`, `rubrics`, `leaderboard` |
| **Adaptive polling** | Fixed intervals | Scaled by `trafficController.getPollingMultiplier()` (`1.0x → 3.5x`) + hidden-tab pause + randomized jitter on `StageLeaderboardView`, `TeamPortalView`, `LiveAnnouncementBanner` |
| **Attendance backup to Sheets** | N browser HTTP calls (`Promise.all` unbounded) | `trg_enqueue_attendance_backup` (`031`) + `sync-worker` draining in **1 batched `batchcheckin` call** (`1 ScriptLock`) |
| **Document uploads** | Guaranteed-failing direct upload for non-staff + dead Base64 update | Staff-only direct upload, parallel `Promise.allSettled` Edge upload + 1 jittered retry, `1024px @ 0.68` legible compression |
| **Realtime WebSockets** | 1 unauth WS on `#organizer`, no reconnect backoff, duplicate score fetches | `0` WS on public/team/stage/login; auth-gated + `judge_email=eq.` filter + exponential reconnect backoff + `1.5s` debounce + `2s` roster write debounce |
| **Database locking & hot rows** | Full lock held during validation/scan; single `pass_global` row; non-HOT 30s heartbeats; judge sync race | Lock-free pre-validation + per-leader/UTR/team advisory locks; 8-shard `pass_global`; 30s no-op heartbeat skip; `SKIP LOCKED` cleanup; split index-friendly UTR `EXISTS` |
| **Organizer UI DOM** | Unpaginated organizer tables | `visibleLimit = 75` pagination across `CertificateHub`, `RegistrationsHub`, `SubmissionsHub`, `ProblemStatementTrackerPanel`, and `FeedbackAnalyticsPanel`; `PAGE_SIZE = 500` `.range()` DB pagination |
| **Exit beacon & WS collisions** | Unauth `401` exit beacons on every tab close; static channel names; unguarded 5s ticker | `sendAdminExitBeacon` requires cached JWT; unique per-mount WS channel suffixes + `UNUSED` reset; `document.hidden` guards + dynamic `setTimeout` polling; transient CSPRNG retry in `storageService.ts` |

---

## 3. Remaining Verified Limits
- Real network **500 / 750 / 1,000** user latency, Postgres CPU/pooler behavior, Storage growth, and Realtime WS behavior are **UNVERIFIED** against live Supabase staging. See [LOAD_TEST_REPORT.md](./LOAD_TEST_REPORT.md) and [FREE_TIER_CAPACITY_REPORT.md](./FREE_TIER_CAPACITY_REPORT.md).
