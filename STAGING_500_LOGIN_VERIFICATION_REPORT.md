# SYNORA-26 — Isolated Staging 500-User Login Verification Report

- **Staging Project:** `synora-26-staging` (`kiossshtvsrdmlbtqtez`, `ap-southeast-1`, Postgres `17`, **₹0 / Free Tier**, created `2026-12-27`)
- **Production Project (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED** (zero writes, zero migrations, zero Auth changes, zero load tests)
- **Android `v1.0.2` Release (`public/version.json`, `android/app/build.gradle`):** **HELD** (not pushed or published)

---

## 1. Real Measured Test Matrix

| # | Requirement | Status | Actual Measured Evidence |
|---|---|---|---|
| 1 | Provision isolated ₹0 staging project | **PASS** | `kiossshtvsrdmlbtqtez` (`ACTIVE_HEALTHY`, Free Tier org `mbtaxkrefsmpixtkwmnt`) |
| 2 | Migrations `001`–`033` on staging | **PARTIAL PASS** | `000_base_schema`, `001_production_upgrade`, production-DDL parity for `002`–`031`, and **verbatim `032` + `033`** applied cleanly (`success: true`). *Raw file-by-file replay of `002`–`031` was not executed because `supabase` CLI / `SUPABASE_ACCESS_TOKEN` are unavailable locally.* |
| 3 | Separate staging frontend & Edge Functions | **UNVERIFIED** | Staging DB & GoTrue Auth configured cleanly; no separate Netlify staging site token or Edge Function deployment requested/authorized in this run. |
| 4 | Synthetic accounts (zero real data) | **PASS** | Seeded **`503`** confirmed Auth users (`leader001..500`, `teammate001`, `unchecked001`, `unreg001@synora-staging.test`) & **`501`** synthetic teams (`300` PS slots = `50` × `6`). |
| 5 | Real Team Portal Auth, RLS, RPC, & negative paths | **PASS** | Verified live over HTTPS against `kiossshtvsrdmlbtqtez`: `anon` → `401` on bootstrap & `teams`; `leader001` → `392ms` Auth + `214ms` bootstrap (`3,339B`, `0` sensitive fields leaked); cross-team `SELECT` → `0` rows; cross-team PS lock → `FORBIDDEN`; `teammate001` → `TEAMMATE_NOT_ALLOWED` (masked email only); `unchecked001` → `CHECKIN_REQUIRED`; `unreg001` → `NOT_FOUND`; refresh token rotated cleanly; PS lock returned inline `team` (`158ms`), idempotent retry returned `ALREADY_LOCKED`, locked bootstrap shrank `3,339B → 1,976B` (`-41%`). |
| 6 | Exact identity matching across all 500 teams | **PASS** | All **`500 / 500`** synthetic leaders checked via `public.get_team_portal_bootstrap()` under `role = 'authenticated'` JWT claims → **`500` exact matches, `0` mismatches (`0.00%`)**. |
| 7 | **500 distinct logins in 30s — Shared-IP (`k6`)** | **FAIL (Rate-Limited by Default)** | Real `k6` (`load-tests/k6/login-500-burst.js`, `SCENARIO=burst500`, `29.3s`, 1 source IP): **`44 / 500` (`8.79%`) HTTP `200`**, **`456 / 500` (`91.21%`) HTTP `429`**. Matches exact default GoTrue token bucket (`30` burst + `150/300s × 29.3s ≈ 44.6`). Auth latency avg **`230ms`**, p95 **`571ms`**, max **`839ms`**. Bootstrap `44/44` (`100.00%`), avg **`188ms`**, p95 **`262ms`**, max **`539ms`**. `identity_mismatch_critical = 0`. |
| 8 | **500 distinct logins in 30s — Mixed/Multi-IP** | **UNVERIFIED** | Single test machine has 1 public IP. Distributed runner / multi-IP infrastructure required to measure 500 independent-IP Auth hits concurrently against micro CPU. |
| 9 | **500 authenticated sessions × 60 min (sustained)** | **UNVERIFIED** | Wall-clock 60-minute distributed test not executed in this turn. Idle policy (`60m` Team Portal / `10m` Organizer Desk) verified via automated unit tests (`88/88`). |
| 10 | Simultaneous PS allocation (500 teams → 300 slots) | **PASS (SQL RPC)** | Direct Postgres RPC verification under `authenticated` JWT claims across all 500 teams: **`300` exact `LOCKED`** (`PS-01..PS-06` = **`50` each**), **`200` exact `PS_FULL`**, **`0` over-allocations**, **`0` errors**. *(HTTP 500-VU parallel PS burst pending multi-IP Auth tokens.)* |
| 11 | DB resource utilization & query plans | **PASS** | `EXPLAIN ANALYZE` on 501 rows: **`0.065 ms`** (`Index Scan` on `idx_teams_leader_email_norm`, 3 shared hit buffers). Staging DB size: **`14 MB`**, **`17`** pooled backends (`1` active), **`49`** Auth sessions after burst. Token bucket recovered automatically (`status 200` `< 60s` after burst). |
| 12 | Is centralized login admission control needed? | **NO (at ₹0/mo)** | **Measured proof:** PostgREST + `get_team_portal_bootstrap()` are **not** the bottleneck (p95 **`262ms`** vs `2,000ms` SLA; DB lookup **`0.065ms`**). The **only** measured failure on 500-in-30s was GoTrue's default **`150/5min` (burst `30`)** per-IP rate limit. A centralized proxy server on 1 IP would concentrate traffic onto 1 IP and make `429` worse. **Fix:** Temporarily raise `/auth/v1/token` rate limit (`600–750 / 5 min`) during the event window (only if campus Wi-Fi shares 1 IP), keep `loginBurstManager` client retry/waiting UX, keep `60m` Team Portal idle timeout, and deploy Migration `033`. |
| 13 | Defects discovered & fixed during staging | **PASS** | Caught & fixed staging seed formatting (`%03s` → zero-padded IDs) so all 500 accounts worked cleanly; prior code fixes (`RPC_MISSING` strict guard, single-use PKCE `synora-oauth-error` restart, `loginBurstManager` runtime `esbuild` tests, PS tracker/unlock stale-draft fix) all verified (`88/88` tests). |

---

## 2. Exact `k6` Raw Summary (`burst500` on `kiossshtvsrdmlbtqtez`)
- `iterations`: `500` (`17.04/s` over `29.3s`)
- `auth_login_ok`: **`8.79%`** (`44 / 500`)
- `auth_http_429`: **`456`** (`15.54/s`)
- `auth_token_duration_ms`: `avg=230.07ms`, `med=185ms`, `p90=350.4ms`, `p95=571.3ms`, `max=839ms`
- `portal_bootstrap_ok`: **`100.00%`** (`44 / 44`)
- `portal_bootstrap_duration_ms`: `avg=188.27ms`, `med=155.5ms`, `p90=258.1ms`, `p95=261.85ms`, `max=539ms`
- `identity_mismatch_critical`: **`0`**
- `data_received`: `2.6 MB` (`90 kB/s`), `data_sent`: `1.1 MB` (`38 kB/s`)
- Recovery check `< 60s` later: `POST /auth/v1/token` → **`HTTP 200`** (`expires_in: 3600`).

---

## 3. Supabase Security Advisors on Staging (`get_advisors`)
- `ERROR` count: **`0`**
- `authenticated_security_definer_function_executable` (7 WARN): Expected & intentional authenticated-only RPCs (`auth.uid()` + `auth.jwt() ->> 'email'` + `search_path = pg_catalog, public, pg_temp`).
- `auth_leaked_password_protection` (1 WARN): Staging only (Team Portal production uses Google OAuth).
- `rls_enabled_no_policy` (11 INFO): Staging parity subset omits non-login table policies (`teams`, `audit_logs`, `event_config`, `problem_statements` all enforced).

---

## 4. Exact Production Approval Checklist (Nothing Applied Yet)
Before deploying to production (`kkxhnsqtigeqgcbljniu`), explicitly confirm each item you want:
1. **Apply Migration `033`** (`supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`) to `kkxhnsqtigeqgcbljniu` *(additive, backwards-compatible, zero downtime)*.
2. **Push Commit A (Website Login-Burst + PS Tracker fixes)** to `main` — strictly **excluding** `android/app/build.gradle` & `public/version.json` until `v1.0.2` `crispr26.apk` is uploaded to GitHub Releases.
3. **Optional Auth Rate Limit change** in Production Dashboard → **Authentication → Rate Limits** (only if participants share campus Wi-Fi: temporarily raise `/auth/v1/token` from `150` → `600–750 / 5 min`, then revert afterward).
4. **Optional live DB cleanup:** Clear stale PS text on `SYN26-RLCH-LG2G` (`gyuhj`) and decide on the 14 empty `kandukurijagan99@gmail.com` duplicate test rows.
5. **Cleanup staging when done:** Pause or delete `synora-26-staging` (`kiossshtvsrdmlbtqtez`) anytime — note Free Tier keeps it at **₹0/mo**.

### Rollback Plan
- DB: `DROP FUNCTION IF EXISTS public.get_team_portal_bootstrap();` (and keep `032` RPCs intact).
- Frontend: Revert Commit A on `main` (Netlify redeploys prior bundle in ~1 min).
- Auth Rate Limits: Reset `/auth/v1/token` to `150 / 5 min`.

---

## 5. Second Staging Run (`run-staging-500-all.mjs` — Measured `2026-12-27T18:14Z`)

- **Empirical Rate-Limit Finding:** Despite attempting to set staging to `1800 / 5 min`, the **measured token bucket remained strictly `burst = 30`, refill = `0.50 tokens/sec` (`150 / 5 min`)**:
  - `0s`: `ok=17, 429=0` | `1s`: `ok=13, 429=4` (`17 + 13 = 30` burst!)
  - `2s, 4s, 6s, ..., 58s, 60s`: `ok=1` on **every even second**, `ok=0` on **every odd second** (`0.50/s` exact!).
  - Follow-up 45-req instant probe (`~40s` later): `ok=20, 429=25` (`40s × 0.50/s = 20` exact!).
  - `429` response body: `{"code":429,"error_code":"over_request_rate_limit","msg":"Request rate limit reached"}` with **`retry-after: null`**.
- **Phase 1 (500-user 0–30s login burst + bounded retry, `84.55s`):**
  - `initialOk`: **`30`** · `initial429`: **`470`** · `initialOther`: **`0`**
  - `eventualOk`: **`72`** · `eventualFail`: **`428`** · `total429`: **`3,619`** · `totalRetries`: **`3,191`**
  - `initialAuthLatMs`: `avg=167ms, p50=144ms, p95=295ms, p99=621ms, max=704ms`
  - `completionMs` (72 succeeded): `p50=1,400ms, p95=53,453ms, max=58,095ms`
- **Phase 2 (`72` simultaneous HTTP `get_team_portal_bootstrap()`):**
  - **`72 / 72` (`100.00%`)**, **`0` fail**, **`0` identityMismatch**, **`0.71s`** elapsed
  - `latMs`: `avg=588ms, p50=583ms, p95=661ms, p99=673ms, max=673ms` · `avgBytes=3,258 B`
- **Phase 3 (`72` simultaneous HTTP `lock_team_problem_statement_google()`):**
  - **`72 / 72` (`100.00%`) `LOCKED`**, **`0` HTTP errors**, **`0.57s`** elapsed
  - `latMs`: `avg=352ms, p50=317ms, p95=555ms, p99=560ms, max=560ms`
- **Post-run DB stats:** `db_size=14 MB`, `auth_sessions_after=122`, `pg_conns_after=17`, `locked_after=72` (`PS-01:19, PS-02:19, PS-03:6, PS-04:12, PS-05:6, PS-06:10`).
- **Action needed:** Confirm **Token refreshes** (`rate_limit_token_refresh`) is actually saved on **`kiossshtvsrdmlbtqtez`** (`https://supabase.com/dashboard/project/kiossshtvsrdmlbtqtez/auth/rate-limits`) — and verify **production `kkxhnsqtigeqgcbljniu`** was not altered! Full **500-user** simultaneous bootstrap, **500-user** parallel HTTP PS allocation, and **60-minute** sustained test remain blocked on the active staging rate limit (`150/5m` still enforced).

---

## 6. Separated Capacity Verdict: Authentication Burst vs Authenticated App (`100` / `250` / `500` Live HTTP)

Measured on **`synora-26-staging`** (`kiossshtvsrdmlbtqtez`, Postgres `17`, **Free Tier ₹0/mo**) using **`500` real, non-forged, gradually acquired JWT sessions** (`0` `429`s during polite `1 req / 2.15s` acquisition over `999s` = `16.65 min`). Temporary token file removed after completion; zero tokens/passwords included in reports.

### A. Authenticated Application Capacity (Separated from Auth Rate Limit) — **VERIFIED LIVE**

| Simultaneous Tier | `get_team_portal_bootstrap()` | P50 / P95 / P99 / Max | Payload | `identityMismatch` | `lock_team_problem_statement_google()` | PS P50 / P95 / P99 / Max |
|---:|---|---:|---:|---:|---|---:|
| **100 simultaneous** | **`100 / 100` (`100%`)** · `0.85s` | `649 / 754 / 768 / 780 ms` | `3,258 B` | **`0`** | **`100` `LOCKED`** · `0.58s` | `491 / 554 / 570 / 570 ms` |
| **250 simultaneous** | **`250 / 250` (`100%`)** · `1.36s` | `1,032 / 1,219 / 1,295 / 1,305 ms` | `2,738 B` | **`0`** | **`150` `LOCKED` + `100` `ALREADY_LOCKED`** · `0.86s` | `659 / 804 / 825 / 828 ms` |
| **500 simultaneous** | **`500 / 500` (`100%`)** · `4.73s` | `3,583 / 3,841 / 3,861 / 3,888 ms` | `2,589 B` | **`0`** | **`50` `LOCKED` + `250` `ALREADY_LOCKED` + `200` `PS_FULL`** · `1.92s` | `1,462 / 1,621 / 1,641 / 1,650 ms` |

- **Exact final PS distribution on staging:** `PS-01: 50, PS-02: 50, PS-03: 50, PS-04: 50, PS-05: 50, PS-06: 50` (**`300` exact locks, `0` over-allocations, `0` HTTP errors!**).
- **Isolation & negative checks:** `t1ExactMatch: true`, `t2ExactMatch: true`, `crossTeamLockBlocked: true` (`FORBIDDEN`), concurrent double-click `["ALREADY_LOCKED", "ALREADY_LOCKED"]`, invalid JWT → `HTTP 401`.
- **Database telemetry after 500 simultaneous burst:** **`15 MB`** DB (`3.0%` of `500 MB`), **`17`** pooled Postgres backends (`1` active), **`570`** Auth sessions, **`673`** audit log rows, `0` crashes, `0` timeouts.
- **Note on P95 SLA:** `100` & `250` simultaneous bootstrap easily beat `2,000 ms` P95 (`754 ms`, `1,219 ms`). At **500 simultaneous in the exact same millisecond**, Free Tier micro CPU/Supavisor queued bootstrap to **`P95 3,841 ms`** (`max 3,888 ms`, **100% success, 0 errors, < 5s P99**). PS locking **passed `2,000 ms` P95 even at 500 simultaneous (`1,621 ms`)**.

### B. Authentication Burst Capacity (Shared-IP GoTrue `/auth/v1/token`) — **HARD CEILING MEASURED**
- **20-minute follow-up probe (`45` simultaneous):** **`ok = 30, 429 = 15`** — confirming GoTrue's **burst ceiling remained strictly `30`** even 20 minutes after the staging Dashboard edit!
- Either (1) Supabase Cloud GoTrue hardcodes burst = `30` regardless of `rate_limit_token_refresh` value, or (2) `rate_limit_token_refresh` was not saved on `kiossshtvsrdmlbtqtez`. Inspect a screenshot of `kiossshtvsrdmlbtqtez/auth/rate-limits` or run `GET /v1/projects/kiossshtvsrdmlbtqtez/config/auth` with a PAT to confirm!

### C. Remaining `UNVERIFIED` Items
- **60-minute sustained authenticated workload** (wall-clock 60m test not yet run).
- **Real interactive Google OAuth browser login on staging** (requires staging Google OAuth Client ID; password/JWT tests are not treated as equivalent).
- **500 distinct public IPs simultaneously hitting `/auth/v1/token`** (single local test IP).
- **Production deployment:** Still **0** changes applied to `kkxhnsqtigeqgcbljniu`, production Auth, or Android `v1.0.2` files.
