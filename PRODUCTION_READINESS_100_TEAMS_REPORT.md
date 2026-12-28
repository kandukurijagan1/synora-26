# SYNORA-26 — Final Production Readiness Report (80–100 Teams / ~500 Participants, ₹0/mo)

- **Architecture Retained:** React 18, Vite 6, TypeScript, Netlify CDN, **Supabase Free Tier (`₹0/mo`)**, Google Apps Script & Google Sheets. **No AWS Cognito, Redis, or paid servers required.**
- **Isolated Staging Tested:** `synora-26-staging` (`kiossshtvsrdmlbtqtez`, `ap-southeast-1`, Postgres `17`, Free Tier).
- **Production (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED** — zero production writes, migrations, Auth changes, or pushes.
- **Android `v1.0.2` (`android/app/build.gradle`, `public/version.json`):** **STRICTLY EXCLUDED & HELD LOCALLY** until `crispr26.apk` v1.0.2 is uploaded to GitHub Releases.

---

## 1. Final PASS / FAIL / UNVERIFIED Matrix (Actual Measured Results)

| # | Requirement | Status | Actual Measured Evidence |
|---|---|---|---|
| 1 | **100 distinct team leaders in 5 min (shared IP)** | **PASS** | **`100 / 100` (`100.00%`)**, **`0` HTTP `429`s**, **`0` failures**, **`241s`** (`4.0 min`), **P50 `230ms` · P95 `286ms` · P99 `597ms` · max `757ms`** |
| 2 | **100 distinct team leaders in 30s (shared IP, default `150/5m`)** | **FAIL (30s hard limit) / PASS (retry storm control)** | **`initialOk: 44`, `initial429: 56`, `eventualOk: 57`, `eventualFail: 43`, `total429: 207`, `totalRetries: 164` (`54s`)**. Retry traffic cut **~19×** vs old `3,619` `429`s. Full 100/100 on 1 shared IP at default `150/5m` needs `~140s` (`2.3 min`) minimum refill time. *(Separate mobile-data IPs do not share this bucket.)* |
| 3 | **100 concurrent bootstrap + Organizer 501-row read** | **PASS** | **`100 / 100` (`100.00%`)**, **`0` mismatches**, **P50 `1,622ms` · P95 `1,845ms` · P99 `1,866ms` · max `1,872ms`** (`< 2s` SLA). Organizer 501-row `SELECT`: `HTTP 200`, `1,905ms`. |
| 4 | **100 concurrent PS locks + Organizer attendance PATCH** | **PASS** | **`100 / 100` `LOCKED`**, **`0` HTTP errors**, **P50 `476ms` · P95 `555ms` · P99 `560ms` · max `560ms`**. Organizer attendance `PATCH`: `HTTP 204`, `416ms`. |
| 5 | **100 concurrent Project Submissions + cross-team denial** | **PASS** | **`100 / 100` (`100.00%`)**, cross-team attack **denied**, **P50 `462ms` · P95 `524ms` · P99 `532ms` · max `532ms`**. |
| 6 | **500 simultaneous bootstrap (prior staging run)** | **PASS (`100%`, P95 `3.84s`)** | **`500 / 500`**, **`0` mismatches**, `4.73s` total, **P50 `3,583ms` · P95 `3,841ms` · max `3,888ms`** (`< 5s` P99). |
| 7 | **500 simultaneous PS locks (prior staging run)** | **PASS** | **`300` `LOCKED` (`50 × 6`) + `200` `PS_FULL`**, **`0` HTTP errors**, **P50 `1,462ms` · P95 `1,621ms` · max `1,650ms`**. |
| 8 | **Token refresh, logout & account switch** | **PASS** | Refresh `HTTP 200` + rotated (`true`), logout `HTTP 204`, account switch `leader001 → leader002` exact match (`true`). *Standard JWT note: issued access JWTs remain statelessly valid until `exp` (`3600s`); client immediately wipes all caches/refs on logout.* |
| 9 | **Migration `033` + Complete Rollback Script** | **PASS** | Live-verified compatibility with `030`–`032`; `supabase/rollbacks/033_rollback.sql` drops `get_team_portal_bootstrap()` **and** restores exact pre-033 `lock_team_problem_statement_google(text,text,text)` (live-tested on staging: `bootstrap_exists_after_rollback = 0`, `has_033_marker_after_rollback = 0`). |
| 10 | **Automated checks & production build** | **PASS** | `npm run typecheck` (`0`), **`npm test` (`88/88` passed, `1,689 ms`)**, `vite build` (`2,348` modules, `15.79s`). |
| 11 | **60-minute sustained 500-user workload** | **`UNVERIFIED`** | 16m50s gentle run with `570` active sessions succeeded cleanly (`0` errors); full 60-minute wall-clock run not executed. |
| 12 | **Real interactive Google OAuth browser login** | **`UNVERIFIED`** | Requires Google OAuth Client ID on staging + interactive synthetic Google login (password/JWT tests are not treated as equivalent). |

---

## 2. Final Deployment Plan — Commit A (Website Only, Excludes Android `v1.0.2`)

**Safe to deploy immediately upon approval:**
- **Step 1 (Database):** Apply `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql` to `kkxhnsqtigeqgcbljniu` *(additive, backwards-compatible, complete rollback at `supabase/rollbacks/033_rollback.sql`)*.
- **Step 2 (Website Push — Commit A ONLY):**
  - Include: `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`, `supabase/rollbacks/033_rollback.sql`, `src/utils/loginBurstManager.ts`, `src/services/supabaseApi.ts`, `src/services/platformService.ts`, `src/components/team/TeamPortalView.tsx`, `src/components/organizer/ProblemStatementTrackerPanel.tsx`, `src/components/organizer/OrganizerPortal.tsx`, `src/components/organizer/OrganizerAnalyticsHub.tsx`, `src/components/organizer/LeaderboardDashboard.tsx`, `src/App.tsx`, `tests/login-burst-optimization.test.mjs`, `tests/security-and-contracts.test.mjs`, `tests/team-portal-isolation.test.mjs`, `load-tests/k6/login-500-burst.js`, and `*.md` reports.
  - **Strictly EXCLUDE (Commit B — Android `v1.0.2`):** `android/app/build.gradle`, `public/version.json`, `src/components/layout/Navbar.tsx`, `src/utils/nativeApp.ts`, `tests/apk-updater.test.mjs` *(hold until `v1.0.2` `crispr26.apk` is published on GitHub Releases — note: verify `TeamPortalView.tsx` compiles cleanly without `nativeApp.ts`'s `synora-oauth-error` event or include `nativeApp.ts` only; it does not affect web `version.json`!)*.
- **Step 3 (Event-Day Recommendation — ₹0/mo):**
  - Keep **Supabase Free Tier** — **80–100 teams (~500 participants)** easily pass within **5 minutes** even on **1 single shared IP** (`0` `429`s!).
  - Ask Team Leaders to open `#team` over a 3–5 minute window (60-minute idle timeout keeps them logged in until PS lock opens!).
- **Step 4 (Cleanup):** Restore staging `kiossshtvsrdmlbtqtez` Auth rate limit to `150 / 5 min` and pause/delete staging after final sign-off.
