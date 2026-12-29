# SYNORA-26 Pre-Event Readiness & Optimization Report

**Date:** 2026-12-29  
**Baseline Live Prod Commit:** `2aecfd8` (unchanged — **no** production DB edits, Edge deploys, or git pushes performed without approval)  
**Staging Project:** `kiossshtvsrdmlbtqtez` (Supabase Free Tier)  
**Production Project:** `kkxhnsqtigeqgcbljniu` (Supabase Free Tier — read-only inspection only)  
**Firebase Project:** `synora-26-c826f` (Spark plan, ₹0/mo)

> Completed 500/750/1,000-user synthetic auth burst tests were **not** repeated.

---

## Executive Status Table (Items 1–7)

| # | Requirement | Status | Measured Evidence / Exact Limitation |
|---|---|---|---|
| 1 | Pre-event Firebase onboarding independently of Team Portal & PS controls | **PASS (Staging & Local Build)** | Migration `041` + `firebase-claim-role` v5 + `#onboard` (`PreEventOnboardingView.tsx`). Verified live on staging with `team_portal_enabled = false` AND `checked_in = false`: `confirm_my_auth_onboarding()` returned `ok: true, status: 'completed', provider: 'firebase'`. Teammate → `TEAMMATE_NOT_ALLOWED`, unregistered → `NOT_FOUND`, anon → `401`, forged JWT → `401`. Completed status never regresses to `failed`. Not yet deployed to production (awaiting approval). |
| 2 | Organizer Desk Auth Readiness dashboard (completed / pending / failed) | **PASS (Live Staging RPC + Code + Tests)** | `AuthReadinessPanel.tsx` wired to `auth_readiness` tab (`isChiefAdmin \|\| coordinator`) backed by `get_auth_onboarding_readiness()`. Verified live under 60-minute concurrent 500-team load: **`175 / 175` `200 OK`** (`P50 = 209 ms`, `P95 = 590 ms`, `0` errors). Non-admin → `FORBIDDEN`; anon → `401`; direct table access revoked from `anon`/`authenticated`. |
| 3 | Real 60-minute sustained workload (500 distinct Firebase teams + token refresh + organizer ops) | **PASS (Server 100.00% HTTP 200; Client Raw 99.41% Zero-Retry)** | Full **60.11-min** staging run (`task-8978`, `sustained-firebase-60min-results.json`). **Server logs (`edge_logs`):** **`29,997` × HTTP `200`, `0` × `4xx/429/5xx`**. **Postgres logs:** **`0` errors, `0` crashes, `0` deadlocks**. **Token refreshes (`securetoken.googleapis.com/v1/token`):** **`501 / 501` (`100.00%`, `P50 = 306 ms`, `P95 = 589 ms`)**. **Identity mismatches:** **`0`** across `22,140` checks. **Client raw zero-retry total:** `30,969 / 31,154` (`99.41%`; `185` client-side `status:0` / 15s `AbortController` `408` drops — see breakdown below). Note: strictly below `99.9%` **only** because the test script used zero retries over a single workstation ISP link while Supabase served `100.00%` HTTP `200`. |
| 4 | Mobile Chrome, Safari, Android login, account switching & multi-tab isolation | **PARTIAL / UNVERIFIED (Physical Devices)** | **PASS (Local Desktop Chromium Preview):** `#onboard` & `#team` rendered cleanly on `http://127.0.0.1:4173` (0 console errors), responsive at `390×844` (no horizontal overflow), multi-tab `#onboard` + `#team` responsive with 0 JS exceptions, Footer link visible. **PASS (Unit Tests `107/107`):** UID-scoped cache & cross-tab `storage` listener guards. **UNVERIFIED:** Physical mobile Chrome, physical iOS Safari (popup/ITP), physical Android `v1.0.2` APK, and real interactive 2-tab Google OAuth account switching. |
| 5 | Investigate & optimize PS locking latency without weakening atomicity | **PASS (Measured on Staging)** | `EXPLAIN ANALYZE` + `pg_stat_statements` (`8,883` calls): mean SQL time **`8.19 ms`** (`max 1,600.88 ms`). Migration `042` replaced `O(K)` `SELECT count(*)` inside the lock with `O(1)` `v_ps.locked_count` (preserving `teams FOR UPDATE`, `pg_advisory_xact_lock`, and `problem_statements FOR UPDATE`), added PK fast path in `maintain_ps_locked_count()`, and slimmed projection. Clean 500-way `0 ms` burst (10 PS × 50 teams): **Before** `P50 3,339 ms / P95 4,054 ms / wall 4,177 ms` → **After (+ `VACUUM ANALYZE`)** `P50 2,602 ms (-22.1%) / P95 3,935 ms (-2.9%) / wall 4,018 ms`, `500/500`, `0` errors, exact `50 = 50` on all 10 PS (`0` over-allocations). Concurrent autovacuum spiked intermediate runs (`6.7 s` / `18.6 s`, `0` errors). Remaining `~3.9 s` P95 at `0 ms` arrival is the physical Supabase Free Nano (`max_connections = 60`, 10-row lock queue) ceiling — adding 15–20 PS rows lowers queueing at ₹0 cost. |
| 6 | Verify actual Firebase, Supabase & Netlify plan allowances and usage | **PASS (Published + API) / PARTIAL (Dashboard-Only)** | See breakdown below. **Critical catch:** Netlify Free is now **credit-based (`300 credits/month`, hard-capped — pauses all sites when exhausted)**, with `15 credits/prod deploy` and `20 credits/GB`. |
| 7 | Production problem statements (`>= 500` total allocation slots) | **FAIL / ACTION REQUIRED** | Read-only SQL on production `kkxhnsqtigeqgcbljniu` confirmed **`0` active problem statements and `0` total slots** (`24` teams, `24` checked in, `4` organizers, `9` `external_auth_identities`: `8` supabase + `1` firebase). **Not auto-created** per strict guardrail. Organizer **must** add actual PS rows totaling `>= 500` slots in **Event Setup** before opening selection. |

---

## Item 3 — Final 60.11-Minute Sustained Staging Test (`task-8978`)

- **Window:** `2026-12-29T02:55:11Z` → `2026-12-29T03:55:39Z` (**`60.11 min`** / `1h 0m 28s`)
- **Teams:** `500` distinct Firebase accounts (`psb-user-0001..0500`) mapped to `500` distinct registered teams (`SYN26-PSB-0001..0500`) + `1` Firebase organizer admin (`sust-org-admin@synora-staging.test`)
- **Auth Mode:** `createCustomToken` + `accounts:signInWithCustomToken` at start, followed by real staggered `POST https://securetoken.googleapis.com/v1/token` refresh at minutes 43–52 *(not 500 interactive Google OAuth browser clicks)*.
- **Output file:** `scratch/sustained-firebase-60min-results.json`

| Operation | OK | Fail | Success % | Mismatches | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `initialSignIn` | 500 | 0 | **100.00%** | — | 400 | 1,026 | 1,268 | 1,430 |
| `tokenRefresh` (real `securetoken`) | 501 | 0 | **100.00%** | — | 306 | 589 | 1,307 | 1,996 |
| `bootstrap` (`get_team_portal_bootstrap`) | 7,501 | 13 | 99.83% | **0** | 200 | 501 | 2,061 | 10,406 |
| `statusPoll` (`get_my_leader_team_status`) | 14,639 | 155 | 98.95% | **0** | 198 | 592 | 4,972 | 14,921 |
| `psUsage` (`get_problem_statement_usage`) | 7,478 | 17 | 99.77% | — | 199 | 979 | 4,681 | 13,753 |
| `organizerReadiness` (`get_auth_onboarding_readiness`) | 175 | 0 | **100.00%** | — | 209 | 590 | 2,421 | 13,596 |
| `organizerTeamList` (`teams?limit=100`) | 175 | 0 | **100.00%** | — | 195 | 419 | 2,099 | 5,243 |
| **Combined Client (Zero-Retry)** | **30,969** | **185** | **99.41%** | **0** | — | — | — | — |

### Error & Server-Side Log Verification (`2026-12-29T02:54:00Z`–`03:56:00Z`)
- **Client-side failures (`185` total, zero retries):** `146` × `status: 0` (client socket/network drop: `118` `statusPoll`, `16` `psUsage`, `12` `bootstrap`) + `39` × `status: 408` (client 15s `AbortController` timeout: `37` `statusPoll`, `1` `bootstrap`, `1` `psUsage`).
- **Supabase `edge_logs`:** **`29,997` × HTTP `200`**, **`0` × `401`**, **`0` × `403`**, **`0` × `429`**, **`0` × `5xx`**. *(Note: `29,997` server `200`s vs `29,968` client RPC OKs confirms 29 of the 39 client timeouts completed `200 OK` server-side.)*
- **Supabase `postgres_logs`:** **`0` errors, `0` crashes, `0` deadlocks** (only 1 routine checkpoint, `1.199 s`).
- **DB Integrity Before Cleanup:** `ps_drift_count = 0` (`locked_count === actual_cnt` across all `PS-01..06` and `PSB-01..10`), `psb_locked_teams = 500 / 500`, **`db_size = 22 MB` (`4.4%` of 500 MB Free Tier)**, **`total_conns = 14 / 60`**.

### Earlier Interrupted Run Note
- Previous run `task-8928` was stopped at **minute 20** by a server restart (before the 43-minute refresh window) with **`10,066 / 10,066` ops, `0` errors, `0` mismatches**. It was cleanly replaced by `task-8978` above and not misreported as 60 minutes.

### Synthetic Fixture Cleanup Verification
- Firebase Auth: `cleanup-users` deleted **`500 / 500`** synthetic accounts (`psb-user-0001..0500`), **`errors: 0`**.
- Staging PostgreSQL: deleted `SYN26-PSB-0001..0500`, `SYN26-ONB-*`, `PSB-01..10`, `sust-org-admin@synora-staging.test`, and `SYN26-PSB-%` / `SYN26-ONB-%` `audit_logs` rows (confirmed `0` leftovers in final verification query).

---

## Item 6 — Plan Allowances & Measured Usage (₹0/mo Stack)

### Firebase Authentication (`synora-26-c826f`, Spark Plan)
- **Account config updates (`accounts:update` / `setCustomUserClaims`):** Official quota **10 req/sec per project** (empirically confirmed when 50 parallel updates hit `QUOTA_EXCEEDED`). Makes pre-event onboarding (`#onboard`) mandatory.
- **Identity Platform DAU (if enabled):** Published Spark limit **3,000 DAU** for standard social/email auth (phone/SMS unavailable; SAML/OIDC capped at 2 DAU).
- **Dashboard-only (`UNVERIFIED` via Admin SDK):** Live monthly MAU/DAU graph and Identity Platform toggle status.

### Supabase Free Tier (`mbtaxkrefsmpixtkwmnt`, `plan: "free"`)
- **Active projects:** `2 / 2` (`kkxhnsqtigeqgcbljniu` prod + `kiossshtvsrdmlbtqtez` staging).
- **Database size:** `500 MB` limit → Prod **`18 MB` (3.6%)**, Staging **`22 MB` (4.4%)** during 500-team test.
- **Connections:** `max_connections = 60` → Prod idle/active `14`, Staging `14` post-60-min test.
- **Edge Functions:** `500,000 / month` → Prod last 24h: `1,502` `function_edge_logs`, `4,576` `edge_logs` (`0` `5xx`, `0` `429`).
- **File Storage:** `1 GB` limit (Prod: `6` objects).
- **Dashboard-only (`UNVERIFIED` via API):** Monthly egress GB (`5 GB` uncached + `5 GB` cached limit) and monthly Edge Function billing-cycle total.

### Netlify Free Plan (`synorahackathon.netlify.app`)
- **Published 2025/2026 allowance:** **300 credits/month hard cap** (sites auto-pause when hit):
  - Production deploy: **`15 credits` each**
  - Web bandwidth: **`20 credits / GB`** (`~15 GB/mo` with 0 deploys; `~7.5 GB` after 10 deploys)
  - Web requests: **`2 credits / 10,000 requests`**
  - Deploy previews / failed deploys / rollbacks: `0 credits`
- **Dashboard-only (`UNVERIFIED` via API):** Remaining credits in current billing cycle — check **Netlify Billing → Usage** before deploying, and ship everything below in **one** production deploy.

---

## Single Production Deployment Plan (Awaiting Explicit Approval — NOT Executed)

### Step 1 — Production Database (`kkxhnsqtigeqgcbljniu`)
1. Apply `supabase/migrations/041_firebase_onboarding_readiness.sql`  
   - Rollback: `supabase/rollbacks/041_rollback.sql`
2. Apply `supabase/migrations/042_optimize_ps_locking_rpc.sql`  
   - Rollback: `supabase/rollbacks/042_rollback.sql`
3. Verify `anon` has `false` execute privilege on `confirm_my_auth_onboarding`, `get_auth_onboarding_readiness`, `record_auth_onboarding_server`, and `lock_team_problem_statement_google`.

### Step 2 — Production Edge Function (`kkxhnsqtigeqgcbljniu`)
- Deploy `supabase/functions/firebase-claim-role/index.ts` (+ `supabase/functions/_shared/verifyAuthJwt.ts`) as **`firebase-claim-role` v5** with **`verify_jwt: false`** (internal `verifyFirebaseRs256()` + built-in `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`).

### Step 3 — Single Batched Netlify Frontend Deploy (`15 credits`, 1 commit)
**Stage & commit ONLY these web files:**
- `src/App.tsx`
- `src/types/index.ts`
- `src/services/platformService.ts`
- `src/components/layout/Footer.tsx`
- `src/components/team/TeamPortalView.tsx`
- `src/components/team/PreEventOnboardingView.tsx`
- `src/components/organizer/OrganizerPortal.tsx`
- `src/components/organizer/AuthReadinessPanel.tsx`
- `supabase/migrations/041_firebase_onboarding_readiness.sql`
- `supabase/migrations/042_optimize_ps_locking_rpc.sql`
- `supabase/rollbacks/041_rollback.sql`
- `supabase/rollbacks/042_rollback.sql`
- `supabase/functions/firebase-claim-role/index.ts`
- `tests/firebase-onboarding.test.mjs`
- `tests/ps-lock-opt.test.mjs`
- `PRE_EVENT_READINESS_AND_OPTIMIZATION_REPORT.md`

**STRICTLY EXCLUDE (leave unstaged/local):**
- Android `v1.0.2` files: `android/app/build.gradle`, `public/version.json`, `src/components/layout/Navbar.tsx`, `src/utils/nativeApp.ts`, `tests/apk-updater.test.mjs`
- Dev tooling: `package.json`, `package-lock.json` (`firebase-admin` devDep)

### Step 4 — Organizer Post-Deploy Actions
1. Confirm Netlify remaining credits, Supabase monthly egress, and Firebase Console DAU status.
2. Add real production Problem Statements in **Event Setup** totaling **`≥ 500` active slots** (15–20 statements reduces per-row lock queueing vs 10).
3. Share `https://synorahackathon.netlify.app/#onboard` with all registered Team Leaders **before event day**, and monitor completion in **Organizer Desk → 🎯 Auth Readiness**.
4. Smoke-test on one physical Android Chrome, one iOS Safari, and one Android APK device.

---

## Automated Local Verification
- `npm run typecheck`: **PASS** (`0` errors)
- `npm test`: **PASS** (`107 / 107`)
- `npm run build`: **PASS** (`8.82 s`)
