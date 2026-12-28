# SYNORA-26 — Team Portal Identity Isolation & Security Report

- **Tested Environment:** Isolated staging `kiossshtvsrdmlbtqtez` (Postgres `17`, `503` synthetic confirmed Auth users, `501` synthetic teams, **zero real participant data**).
- **Production (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED.**
- **Automated Regression Suite:** **`89 / 89` PASSED** (`tests/team-portal-isolation.test.mjs`, `tests/login-burst-optimization.test.mjs`, `tests/security-and-contracts.test.mjs`, etc.).

---

## 1. Identity Isolation & Authorization Test Matrix

| # | Control / Attack Vector | Verification Method | Actual Result | Status |
|---|---|---|---|---|
| 1 | **All 500 synthetic leaders map to exact team** | `public.get_team_portal_bootstrap()` under `role = 'authenticated'` JWT claims (SQL) + live HTTPS batches (`100`, `250`, `500` sim) | **`500 / 500` exact `team_id` match · `0` mismatches (`0.00%`)** | **PASS** |
| 2 | **Unauthenticated (`anon`) access blocked** | Live HTTPS `POST /rest/v1/rpc/get_team_portal_bootstrap` & `GET /rest/v1/teams` | **`HTTP 401`** on both | **PASS** |
| 3 | **Invalid / tampered JWT rejected** | Live HTTPS `Authorization: Bearer invalid.jwt.token` | **`HTTP 401`** | **PASS** |
| 4 | **Cross-team `SELECT` blocked by RLS** | Live HTTPS as `leader001` querying `leader002`'s team | **`0` rows returned** | **PASS** |
| 5 | **Cross-team PS lock blocked server-side** | Live HTTPS `leader001` calling `lock_team_problem_statement_google(p_team_id = leader002)` | **`ok: false, code: 'FORBIDDEN'`** | **PASS** |
| 6 | **Cross-team project submission blocked** | Live HTTPS `submit_team_project_google()` targeting another team (`run-100-teams-staging.mjs`) | **Denied (`crossTeamDenied: true`)** | **PASS** |
| 7 | **Non-leader teammate denied portal access** | Live HTTPS as `teammate001@synora-staging.test` | **`TEAMMATE_NOT_ALLOWED`** (masked leader email only: `xx••••@...`) | **PASS** |
| 8 | **Unchecked-in leader denied portal activation** | Live HTTPS as `unchecked001@synora-staging.test` | **`CHECKIN_REQUIRED`** | **PASS** |
| 9 | **Unregistered Google account denied** | Live HTTPS as `unreg001@synora-staging.test` | **`NOT_FOUND`** | **PASS** |
| 10 | **No sensitive columns leaked in bootstrap** | Payload key audit on `033` + `034` (`3,339B → slim`) | **`0` sensitive fields** (`txn_id`, receipts, ID cards, hashes, tokens excluded) | **PASS** |
| 11 | **Concurrent double-click same team PS lock** | Parallel `PS-01` + `PS-02` by `leader001` | **`["ALREADY_LOCKED", "ALREADY_LOCKED"]`** (no overwrite, no duplicate) | **PASS** |
| 12 | **Token refresh rotation** | Live HTTPS `grant_type=refresh_token` | **`HTTP 200`, `refreshRotated: true`** | **PASS** |
| 13 | **Logout & account switching (`leader001 → leader002`)** | Live HTTPS logout + `leader002` bootstrap + unit tests | Logout **`HTTP 204`**, switch exact match **`true`**; client clears caches/refs/localStorage immediately | **PASS** |
| 14 | **Strict `RPC_MISSING` fallback guard** | Automated test (`tests/login-burst-optimization.test.mjs`) | Falls back **only** on `PGRST202`/`42883`; **never** on `401/403/42501/PGRST3*/jwt/unauthorized/forbidden` | **PASS** |
| 15 | **UID-scoped cache + epoch + `IDENTITY_MISMATCH` guards** | Code + automated test (`tests/team-portal-isolation.test.mjs`) | Keyed by `${sessionUserId}:${sessionEmail}` + monotonic `myRegisteredTeamEpoch` + **`4`** `IDENTITY_MISMATCH` guards in `src/services/supabaseApi.ts` | **PASS** |
| 16 | **Browser multi-tab / interactive Google OAuth switching** | Real browser Playwright with live Google OAuth | Not executed (no staging Google OAuth Client ID) | **UNVERIFIED** |

---

## 2. Database & Migration `032` / `033` / `034` Security Controls
- **`SECURITY DEFINER` hygiene:** Every RPC sets `search_path = pg_catalog, public, pg_temp`, verifies `auth.uid()` and `lower(btrim(auth.jwt() ->> 'email'))`, revokes `execute` from `public, anon` (except intentionally public `get_problem_statement_usage()`), and grants `authenticated, service_role` explicitly.
- **Transactional quota protection:** `lock_team_problem_statement_google()` retains advisory lock + `FOR UPDATE` + exact `COUNT(*)` inside the write transaction. Migration `034`'s `locked_count` column accelerates **reads only** (`O(1)` trigger-maintained counter).
- **Stateless JWT note (expected behavior):** Calling `/auth/v1/logout` returns `204` and revokes the refresh session, while an already-issued access JWT stays cryptographically valid until `exp` (`3600s`). Client immediately wipes identity caches, `authGenRef`, and `localStorage` session on logout.

---

## 3. Supabase Security Advisors Snapshot (`kiossshtvsrdmlbtqtez`)
- **`ERROR` count:** **`0`**
- **`WARN` (7):** `authenticated_security_definer_function_executable` — expected authenticated RPCs guarded internally by `auth.uid()`.
- **`WARN` (1):** `auth_leaked_password_protection` — staging password test fixture only; production Team Portal uses Google OAuth.
- **`INFO` (11):** `rls_enabled_no_policy` on non-login staging parity tables (`teams`, `audit_logs`, `event_config`, `problem_statements` policies all active).

---

## 4. Open Security Note (Production — Requires Approval)
- **18 duplicate test rows** under `kandukurijagan99@gmail.com` exist on production `kkxhnsqtigeqgcbljniu` (`14` empty, `4` with judge scores/feedback; plus stale unlocked draft PS text on `SYN26-RLCH-LG2G`). Public signups are already blocked by the `DUPLICATE_LEADER` trigger. **All live rows remain untouched pending explicit organizer approval.**
- Organizer Desk retains the stricter **10-minute** idle logout (`8-minute` warning); Team Portal uses **60 minutes** (`55-minute` warning).
