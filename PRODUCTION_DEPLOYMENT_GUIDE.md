# SYNORA-26 — Production Deployment & Rollback Guide (Commit A Only)

> **Release Separation Mandate:** This deployment contains **Commit A (Website Login-Burst, Migrations `033`–`034`, & PS Tracker Fixes)** ONLY. **Commit B (Android `v1.0.2` APK)** MUST stay held locally until `release/crispr26.apk` (`v1.0.2`) is uploaded to GitHub Releases.

---

## 1. Pre-Deployment Checklist (Requires Explicit Approval)
- [ ] Staging verification complete (`034` 500-team A/B benchmark + recovery probe reviewed in `500_TEAM_LOAD_TEST_REPORT.md`).
- [ ] Automated suite green: `npm run typecheck` (`0` errors), `npm test` (`89/89` pass), `npm run build` (`dist/` built cleanly).
- [ ] Confirm production `kkxhnsqtigeqgcbljniu` backup/PITR note: `033` & `034` are **additive, backwards-compatible, non-destructive** (zero rows deleted).
- [ ] Confirm `kkxhnsqtigeqgcbljniu` currently has `locked_without_code = 0` (**verified read-only `2026-12-28`: `6` locked, `0` without code**).
- [ ] Verify `android/app/build.gradle`, `public/version.json`, `src/utils/nativeApp.ts`, `src/components/layout/Navbar.tsx`, and `tests/apk-updater.test.mjs` are **NOT** staged in Commit A!

---

## 2. Exact File Split: Commit A (Ship) vs Commit B (Hold)

### Commit A — Website Only (Stage These Files)
- **Migrations & Rollbacks:**
  - `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`
  - `supabase/migrations/034_bootstrap_o1_ps_counters_and_slim_payload.sql`
  - `supabase/migrations/035_submit_pk_lookup_and_auth_uid_hardening.sql`
  - `supabase/rollbacks/033_rollback.sql`
  - `supabase/rollbacks/034_rollback.sql`
  - `supabase/rollbacks/035_rollback.sql`
- **Optional Auth Blueprint (Inactive Reference Only):**
  - `supabase/cognito-auth-blueprint/README.md`
  - `supabase/cognito-auth-blueprint/pre-token-generation-v2.mjs`
- **Frontend & Services:**
  - `src/utils/loginBurstManager.ts`
  - `src/services/supabaseApi.ts`
  - `src/services/platformService.ts`
  - `src/components/team/TeamPortalView.tsx`
  - `src/components/organizer/ProblemStatementTrackerPanel.tsx`
  - `src/components/organizer/OrganizerPortal.tsx`
  - `src/components/organizer/OrganizerAnalyticsHub.tsx`
  - `src/components/organizer/LeaderboardDashboard.tsx`
  - `src/App.tsx`
- **Tests, Load Scripts & Reports:**
  - `tests/login-burst-optimization.test.mjs`
  - `tests/security-and-contracts.test.mjs`
  - `tests/team-portal-isolation.test.mjs`
  - `load-tests/k6/login-500-burst.js`
  - Phase 6 `*.md` reports

*(Coupling verified: `TeamPortalView.tsx` only registers `window.addEventListener('synora-oauth-error', ...)` with zero new imports from `nativeApp.ts`, so Commit A builds and runs cleanly without Commit B!)*

### Commit B — Android `v1.0.2` (DO NOT Stage Until APK Uploaded)
- `android/app/build.gradle`
- `public/version.json`
- `src/utils/nativeApp.ts`
- `src/components/layout/Navbar.tsx`
- `tests/apk-updater.test.mjs`

*(Never commit `*.jks`, `keystore.properties`, `local.properties`, `*.apk`, or scratch JWT files.)*

---

## 3. Ordered Production Rollout Steps (Zero Downtime)

1. **Apply Migration `033`** to `kkxhnsqtigeqgcbljniu` (`supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`).
2. **Apply Migration `034`** to `kkxhnsqtigeqgcbljniu` (`supabase/migrations/034_bootstrap_o1_ps_counters_and_slim_payload.sql`).
3. **Apply Migration `035`** to `kkxhnsqtigeqgcbljniu` (`supabase/migrations/035_submit_pk_lookup_and_auth_uid_hardening.sql`) — replaces `Seq Scan ... FOR UPDATE` inside `submit_team_project_google()` with `teams_pkey` `Index Scan` (`46.6×` faster) and adds explicit `auth.uid()`.
4. **Verify DB post-migration (read-only SQL):**
   ```sql
   select code, max_teams, locked_count,
          (select count(*)::int from public.teams t
           where t.problem_statement_locked
             and upper(btrim(coalesce(t.problem_statement_code,''))) = upper(btrim(ps.code))) as actual_locked
   from public.problem_statements ps order by code;
   ```
   Confirm `locked_count = actual_locked` for every row and `public.get_team_portal_bootstrap()` exists.
4. **Commit & push Commit A** to `origin/main` → Netlify automatically builds & publishes (`~1–2 min`).
5. **Post-deploy smoke check (manual, read-only + 1 organizer login):**
   - Load `https://synorahackathon.netlify.app` → confirm `version.json` still reports **`1.0.1`**!
   - Sign into `#team` with 1 Team Leader Google account → confirm single `get_team_portal_bootstrap` HTTP `200`, correct team identity, and 60-minute idle notice config.
   - Sign into `#organizer` → Problem Statement Tracker → verify `Locked (6)` matches PS card totals and stale draft `SYN26-RLCH-LG2G` shows amber (not counted in `PS-04`).
6. **Optional live DB cleanup (only if separately approved):**
   - Clear stale unlocked PS draft text on `SYN26-RLCH-LG2G` (`gyuhj`).
   - Decide whether to back up & remove the `14` empty `kandukurijagan99@gmail.com` duplicate test rows (keep the `4` rows with scores/feedback unless explicitly ordered otherwise).
7. **Staging cleanup:** Restore `kiossshtvsrdmlbtqtez` Auth rate limit to `150 / 5 min` and pause/delete staging after sign-off (or leave paused at `₹0/mo`).

---

## 4. Complete Rollback Procedures

### A. Roll back Frontend (Commit A) — `~1 min`
```powershell
git revert <commit-A-sha>
git push origin main
```

### B. Roll back Migration `035` → `034`
1. Run `supabase/rollbacks/035_rollback.sql` (restores verbatim pre-035 `submit_team_project_google`).
2. Re-run `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql` ONLY if you also want `lock_team_problem_statement_google` reverted to `033`. *(Note: `034` still references `locked_count`, so keep `034` applied.)*

### C. Roll back Migration `034` → `033` (2-Step Exact Restore!)
> **Important:** `034_rollback.sql` drops `problem_statements.locked_count` — you **MUST** immediately re-apply `033` so `get_team_portal_bootstrap()` stops referencing `ps.locked_count`.
1. Run `supabase/rollbacks/034_rollback.sql`.
2. Immediately run `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`.
3. Verify `select public.get_problem_statement_usage();` returns HTTP `200`.

### D. Roll back Migration `033` → `032` (Complete Restore!)
- Run `supabase/rollbacks/033_rollback.sql` (drops `get_team_portal_bootstrap()` **and** restores exact pre-033 `lock_team_problem_statement_google(text,text,text)` captured verbatim from `kkxhnsqtigeqgcbljniu` — live-tested on staging!).
- Old frontend clients continue working seamlessly against `032` RPCs.
