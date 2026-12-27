# Synora-26 — Team Portal Authentication, Concurrency & Data Isolation Audit Report

**Date:** 2026-12-26  
**Repository state:** Uncommitted local changes on top of commit `4a1667a` (Migrations `030`, `031`, `032` and frontend/backend edits **not yet pushed or deployed**).  
**Production targets protected:** `kkxhnsqtigeqgcbljniu` (Supabase) and `synorahackathon.netlify.app` (Netlify) were **not** probed, modified, or load-tested.

---

## Executive Summary

A full source-code, RPC, cache, session-lifecycle, and concurrency audit of the Synora-26 Team Portal identified **7 concrete code/database defects** plus **1 live legacy-data uniqueness risk** that could cause stale cross-account cache bleed, stale async state overwrites after logout/account switch, organizer uncheck drift, unguarded mentor-request races, or incomplete sign-out cleanup.

All **7 confirmed code/database defects** have been fixed locally and verified via TypeScript (`tsc --noEmit`), **`76/76` automated unit/contract tests**, production Vite build, `npm audit --omit=dev` (`0` vulnerabilities), and a **dependency-free local mock-staging harness** simulating **500 synthetic participants across 125 teams** (`1,100` login attempts, `0` identity mismatches, `0` cross-team leaks).

> **Production Readiness Verdict:** **CODE HARDENED — LIVE STAGING 500-USER VERIFICATION `NOT TESTED`**.  
> Because no isolated Supabase staging project, Playwright runtime, or `k6` binary is available in this environment, **real Google OAuth + Supabase Auth JWT issuance, real PostgreSQL RLS/row-lock execution, real multi-context Playwright browser tests, and real 5-minute wall-clock traffic pacing are `NOT TESTED`**. Do not treat the local mock harness as proof of live production capacity.

---

## Business Rule Verified: Single-Access Team Leader Login

The Team Portal enforces **single-access Team Leader Google OAuth only** (no shared team password, no simultaneous teammate login):
- Registered **Team Leaders** with `checked_in = true` receive their team portal payload.
- Registered **teammates** receive `ok: false, code: 'TEAMMATE_NOT_ALLOWED'` with a masked leader email and **no private team payload**.
- Unchecked-in leaders receive `ok: false, code: 'CHECKIN_REQUIRED'`.

---

## Quantitative Results Summary

| Metric | Local Mock-Staging Harness (`--mode=mock`) | Isolated Live Staging (Supabase + Playwright) |
|---|---|---|
| Synthetic participants generated | **500** (`125` teams × `4` members/team) | `NOT TESTED` |
| Unique teams | **125** | `NOT TESTED` |
| Total login attempts executed | **1,100** (`350` leader + `750` teammate) | `NOT TESTED` |
| Valid leader logins succeeded | **350 / 350 (100%)** | `NOT TESTED` |
| Valid leader logins failed | **0** | `NOT TESTED` |
| Teammate denials (`TEAMMATE_NOT_ALLOWED`, no payload) | **750 / 750 (100%)** | `NOT TESTED` |
| Teammate private-data leaks | **0** | `NOT TESTED` |
| Exact 9-field team identity matches | **350 / 350 (100%)** | `NOT TESTED` |
| Incorrect team identity matches | **0** | `NOT TESTED` |
| Cross-team tamper attempts blocked | **6 / 6 (100%)** | `NOT TESTED` |
| Cross-team unauthorized reads/writes | **0** | `NOT TESTED` |
| Logout → different-team switch (same client context) | **30 / 30 pairs passed** | `NOT TESTED` |
| Stale delayed Team A response after Team B login | **Blocked (`SYN26-TEST-002` retained)** | `NOT TESTED` |
| Concurrent update isolation (50 teams: PS + submission) | **50 / 50 verified, 0 failures** | `NOT TESTED` |
| 1-slot PS contention race (10 teams simultaneous) | **1 winner, 9 `QUOTA_FULL` rejects** | `NOT TESTED` |
| 6 simultaneous mentor requests (same team, cap 3) | **3 accepted, 3 cleanly rejected** | `NOT TESTED` |
| Network retry idempotency (replayed PS lock + login) | **PASS (`idempotent: true`)** | `NOT TESTED` |
| Mock loopback login latency (`p50` / `p95` / `p99` / `max`) | `36.13 ms` / `86.98 ms` / `94.71 ms` / `95.04 ms` | `NOT TESTED` |
| API error rate (unexpected 5xx / transport errors) | **0%** | `NOT TESTED` |
| PostgreSQL CPU, locks & PgBouncer metrics | N/A (in-memory Node HTTP server) | `NOT TESTED` |

> **Mock Harness Note:** `load-tests/team-portal-500-isolation.mjs --mode=mock` runs against an in-process Node `http.createServer` on `127.0.0.1` using pooled keep-alive sockets (`maxSockets: 128`, `0` retries). Staggered waves compressed the 5-minute window to `182.9 ms` wall time; simultaneous 500 sessions finished in `137.8 ms`; 100-login burst finished in `23.8 ms`. These timings measure harness logic and identity-guard correctness, **not** Supabase/PostgreSQL latency or capacity.

---

## Test Matrix (PASS / FAIL / NOT TESTED)

| # | Test Requirement | Status | Evidence |
|---|---|---|---|
| 1 | 500 participants across 125 teams, independent expected dataset | `PASS` (mock) | `load-tests/team-portal-500-isolation.mjs` |
| 2 | 100 logins/min × 5 min schedule (compressed mock waves) | `PASS` (mock) | `500/500` OK, `182.9 ms` wall |
| 3 | 100 logins/min × 5 min real wall-clock pacing on staging | `NOT TESTED` | Requires isolated Supabase staging + token JSON |
| 4 | 500 simultaneous authenticated sessions (9-field identity check) | `PASS` (mock) | `500/500` OK, `0` mismatches/leaks |
| 5 | 100 login burst in < 10 seconds | `PASS` (mock) | `100/100` OK in `23.8 ms` |
| 6 | Same-team leader + 3 teammates simultaneous login (25 teams) | `PASS` (mock) | `25/25` (1 leader OK, 3 `TEAMMATE_NOT_ALLOWED`) |
| 7 | Logout → different team login in same client wrapper (30 pairs) | `PASS` (mock) | `30/30` pairs, `cacheSize === 1` |
| 8 | Stale delayed Team A response arriving after Team B login | `PASS` (mock) | `acceptedStaleResponse: false`, Team B retained |
| 9 | Cross-team tamper (PS, submission, mentor, cert, trim/case, admin RPC) | `PASS` (mock) | `6/6` rejected HTTP `403`, `0` leaks |
| 10 | Concurrent updates (50 teams PS+submission, 10-way PS race, 6 mentor clicks) | `PASS` (mock) | `50/50`, `1/9` PS race, `3/6` mentor cap |
| 11 | Network-interruption retry idempotency | `PASS` (mock) | `idempotentReplayOk: true` |
| 12 | Static/contract audit of Migration `032` SQL hardening & grants | `PASS` | `tests/team-portal-isolation.test.mjs` (`8` balanced `$$`) |
| 13 | Static/contract audit of `supabaseApi.ts`, `platformService.ts`, `TeamPortalView.tsx` | `PASS` | `tests/team-portal-isolation.test.mjs` |
| 14 | Production-refusal guard (`kkxhnsqtigeqgcbljniu`, `synorahackathon.netlify.app`) | `PASS` | Throws `REFUSED: SUPABASE_STAGING_URL targets production` |
| 15 | Full regression suite (`typecheck`, `npm test`, `vite build`, `npm audit`) | `PASS` | `0` TS errors, `76/76` tests, build `8.53s`, `0` vulns |
| 16 | Real Google OAuth + Supabase Auth JWT issuance (500 users) | `NOT TESTED` | No staging Supabase / OAuth test accounts |
| 17 | Live PostgreSQL RLS, `FOR UPDATE` locks & PgBouncer saturation | `NOT TESTED` | Migration `032` not yet applied to staging/prod |
| 18 | Playwright multi-context browser tests (`localStorage`, `sessionStorage`, tabs) | `NOT TESTED` | `playwright` is not installed (`npx --no-install` checked) |
| 19 | Simultaneous real desktop + mobile browser logins | `NOT TESTED` | Requires Playwright + live staging |
| 20 | `k6` staging concurrent API workload | `NOT TESTED` | `k6` binary is not installed in PATH |

---

## Confirmed Issues Found & Fixes Implemented

| # | Severity | Affected File(s) & Line(s) | Root Cause | Implemented Fix |
|---|---|---|---|---|
| 1 | **Critical** | `src/services/supabaseApi.ts:1721-1788` | `myRegisteredTeamCache` and `myRegisteredTeamInFlight` were single un-keyed globals; rapid logout → Team B login within 4 s or while Team A's fetch was in flight could serve Team A's `TeamTicket` to Team B. | Replaced with email-keyed `myRegisteredTeamCacheByEmail` / `myRegisteredTeamInFlightByEmail` + monotonic `myRegisteredTeamEpoch`; `invalidateMyRegisteredTeamCache()` clears both maps and increments epoch so in-flight responses from prior sessions cannot write back. |
| 2 | **Critical** | `src/services/supabaseApi.ts:1694-1702, 1761-1770, 1945-1955` | `fetchMyLeaderTeamFromSupabase()`, `fetchMyRegisteredTeamFromSupabase()`, and `fetchMyLeaderTeamStatusFromSupabase()` trusted returned `leader_email` without verifying it matched the active Supabase Auth session email. | Added defense-in-depth comparison `returnedLeader !== sessionEmail`; rejects with `code: 'IDENTITY_MISMATCH'` (or `{ ok: false }` in status sync) and wipes the identity cache immediately. |
| 3 | **High** | `src/components/team/TeamPortalView.tsx:109-250, 351-368, 430-465, 510-566, 980-990` | No monotonic generation/identity guard across async auth, feedback, status, PS lock, deck upload, project submission, certificate ZIP download, and feedback callback; `Logout`/`Switch account` left stale form state (`repoUrl`, `demoUrl`, `deckUrl`, `techStack`, `summary`, `selectedPS`) and cache; `storage` listener ignored cross-tab logout and cross-tab account switches. | Added `authGenRef`, `activeLeaderEmailRef`, `activeTeamIdRef`, and `clearPortalIdentityState()` (wipes ticket, form fields, messages, loading flags, `synora_team_portal_session_v1`, and cache). Guarded every async callback and `handleDeckUpload`/`handleDownloadCertificate`/`onSubmitted`. Wired `clearPortalIdentityState(null) + signOutSupabaseAuth('local')` on both `Logout` and `Switch account`. Extended `storage` event to detect both cross-tab logout (`!e.newValue`) and cross-tab account switch (changed `teamId`/`leaderEmail`). |
| 4 | **High** | `src/components/team/TeamPortalView.tsx:449-461` | `syncTeamStatus` merged `checkedIn: Boolean(latest.checkedIn \|\| prev.checkedIn)`, preventing organizer unchecks from syncing and risking stale `true` retention across state updates. | Merges only when `prev && prev.teamId === latest.teamId` and uses server-authoritative `checkedIn: Boolean(latest.checkedIn)` and `problemStatement: latest.problemStatement`. |
| 5 | **Medium** | `src/services/platformService.ts:1318-1333` | `signOutSupabaseAuth()` did not clear `cachedExitBearerToken`, `myRegisteredTeamCache`, `feedbackIdsCache`, `feedbackAnalyticsCache`, or `localStorage['synora_team_portal_session_v1']`. | Immediately clears all four memory caches/tokens and removes `synora_team_portal_session_v1` before calling `clearMyActiveSession()` and `supabase.auth.signOut({ scope })`. |
| 6 | **Medium** | `supabase/migrations/032_team_portal_isolation_hardening.sql` (hardening `003_leader_google_auth.sql` & `016`) | `get_my_leader_team()`, `get_my_registered_team()`, and `get_my_leader_team_status()` used `set search_path = public` without explicit `auth.uid() is not null`; `create_mentor_request_google()` lacked `set search_path = pg_catalog, public, pg_temp`, `upper(btrim(p_team_id))` normalization, and row locking (`for update`), allowing concurrent double-clicks to exceed the 3-open-request cap. | Created additive, idempotent Migration `032` setting `pg_catalog, public, pg_temp` on all 4 `SECURITY DEFINER` RPCs, enforcing `auth.uid() is not null`, normalizing `p_team_id` with `upper(btrim(...))`, locking the owning `teams` row `FOR UPDATE`, stripping secret/base64 fields, and revoking `public, anon` execute privileges. |
| 7 | **Medium** | `src/services/supabaseApi.ts:2003-2013` | `lockProblemStatement()` swallowed real errors from `lock_team_problem_statement_google` and silently fell through to legacy password RPCs. | Only falls through when the error indicates the RPC function is absent (`could not find the function` / `lock_team_problem_statement_google`); all real auth/quota/DB errors are returned immediately. |

### Regression Note Found During Verification
- Existing test `tests/security-and-contracts.test.mjs:1370` asserts `/if \(!ticket \|\| !isTeamQualified\) return;/` in `TeamPortalView.tsx`. Split our combined guard into two separate `if` statements so both the existing contract test and the new `activeTeamIdRef` check pass.

---

## Known Data Risk (Action Required Before Production Event)

- **Duplicate legacy test `leader_email` rows:** Per prior live database audit, **`18` legacy test rows** in `public.teams` share `leader_email = 'kandukurijagan7@gmail.com'`. Because `get_my_leader_team()` selects `limit 1` ordered by `checked_in desc, registered_at desc`, duplicate `leader_email` rows can make the portal open whichever matching team ranks first.
- **Required fix:** Delete those test rows manually in Supabase after review, then uncomment and apply `idx_teams_leader_email_unique` from `supabase/migrations/030_scalability_queue_indexes_and_locks.sql`. Do **not** delete live data automatically.

---

## Verification Evidence

Commands executed on 2026-12-26 (local workspace, uncommitted edits on top of `4a1667a`):

| Command | Exit | Key Result |
|---|---|---|
| `npm run typecheck` | `0` | Zero TypeScript errors |
| `npm test` | `0` | **`76/76` passed**, `0` failed (`3,379.2 ms`) |
| `npm run build` | `0` | Built cleanly in `8.53 s` (`TeamPortalView`: `40.09 kB` / `11.44 kB` gzip) |
| `npm audit --omit=dev --audit-level=moderate` | `0` | `found 0 vulnerabilities` |
| `node load-tests/team-portal-500-isolation.mjs --mode=mock` | `0` | `allMockScenariosPassed: true`, `0` mismatches, `0` leaks, `verifiedLiveStaging: false` |

---

## Next Steps to Achieve Full Live-Staging Sign-Off

1. Apply pending migrations in order on an **isolated Supabase staging project** (and later production after staging passes):
   - `supabase/migrations/030_scalability_queue_indexes_and_locks.sql`
   - `supabase/migrations/031_priority_background_queue_and_health.sql`
   - `supabase/migrations/032_team_portal_isolation_hardening.sql`
2. Provision 500 synthetic staging auth accounts (125 leaders + 375 teammates) in the isolated staging project and run:
   ```powershell
   $env:SUPABASE_STAGING_URL="https://<staging-ref>.supabase.co"
   $env:SUPABASE_STAGING_ANON_KEY="<staging-anon-key>"
   $env:STAGING_TOKENS_JSON="C:\path\to\staging-tokens.json"
   node load-tests/team-portal-500-isolation.mjs --mode=staging
   ```
3. Run Playwright multi-context browser verification (independent desktop + mobile contexts, logout/switch, multi-tab sync) and real 5-minute `k6` pacing against the staging deployment (never production).
4. Clean up the 18 duplicate test `leader_email` rows and enable the unique `leader_email` index from Migration `030`.
5. Say **`push`** when ready to commit and push the verified local changes to `origin/main` (deployment still requires applying Migrations `030`–`032` and updating Apps Script if modified).
