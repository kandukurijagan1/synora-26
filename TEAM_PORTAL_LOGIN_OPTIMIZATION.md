# SYNORA-26 — Team Portal Login Optimization Summary

## Request Lifecycle Comparison (Post-OAuth → Loaded Team Portal)

| Step | Before Optimization | After Optimization (Migration `033` Deployed) |
|---|---|---|
| OAuth initiation | Unprotected button clicks; no retry/backoff | `loginInFlightRef` double-click guard + bounded 4-attempt retry (`loginBurstManager.ts`) |
| Callback / PKCE exchange | Possible duplicate handling on mount + `SIGNED_IN` | `lastHandledCode` dedupe (`nativeApp.ts`) + `inFlightRestoreKeyRef` dedupe (`TeamPortalView.tsx`) |
| Portal initialization reads | **7–11+ calls** (`get_my_leader_team`, `get_my_leader_team_status` + `mentor_requests`, `get_my_feedback_status`, `event_config` ×2, `problem_statements`, `get_problem_statement_usage`, + duplicate restore race) | **1 single RPC call**: `public.get_team_portal_bootstrap()` (plus cached `event_config` for logged-out gate check) |
| Problem Statement lock | **2 RPCs** (`lock_team_problem_statement_google` + `get_my_leader_team`) | **1 RPC** (sanitized `team` returned inline; idempotent `ALREADY_LOCKED`) |
| Non-critical login alerts | **+500** `user_logged_in` calls during burst | **0** during `team` view or `heavy`/`overloaded` traffic mode |
| Post-PS-lock payload | Always returned active PS list & counts | Omitted once `problem_statement_locked = true` |
| **Total DB/RPC calls per 500 logins** | **~3,500–5,500+ calls** | **~500 bootstrap RPC calls** *(~85–90% reduction once Migration `033` is applied)* |

## Backwards Compatibility & Rollback
- Frontend detects `code === 'RPC_MISSING'` and falls back cleanly to the existing RPCs (`get_my_leader_team`, `get_my_feedback_status`, `get_my_leader_team_status`) if Migration `033` has not been applied yet.
- Migration file: `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql`.
- Rollback SQL: `DROP FUNCTION IF EXISTS public.get_team_portal_bootstrap();`

## Verified Live Query Plan & Existing Indexes (`kkxhnsqtigeqgcbljniu`)
- Measured live on 25 rows (`teams` table): `Seq Scan` (`0.911 ms`, shared hit `12` buffers — normal planner choice for 25 rows).
- Confirmed existing indexes matching bootstrap queries (no redundant indexes added):
  - `idx_teams_leader_email_norm` (`lower(btrim(coalesce(leader_email, '')))`)
  - `idx_teams_member_emails_gin` (GIN on `extract_lower_emails(member_details)`)
  - `idx_teams_ps_locked_code` (partial index `WHERE problem_statement_locked = true`)
  - `event_feedback_team_id_key`, `judge_scores_pkey`, `idx_multi_judge_team_email_lower`
- Note: `idx_teams_leader_email` duplicates `idx_teams_leader_email_norm` (left untouched pending explicit approval to drop).

## Files Created / Updated
- `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql` (not yet applied to production)
- `src/utils/loginBurstManager.ts`
- `src/services/supabaseApi.ts`
- `src/services/platformService.ts`
- `src/components/team/TeamPortalView.tsx`
- `src/App.tsx`
- `tests/login-burst-optimization.test.mjs`
- `tests/team-portal-isolation.test.mjs`
- `tests/security-and-contracts.test.mjs`
- `load-tests/k6/login-500-burst.js`

## Build & Test Evidence
- `npm run typecheck` (`tsc --noEmit`): **exit `0`**
- `npm test` (`node --test tests/*.test.mjs`): **`86/86` passed, `0` failed** (`1,679.95 ms`)
- `npm run build` (`vite build`): **exit `0`** (`2,348` modules, `10.04s`; `TeamPortalView` chunk `48.03 kB` raw / `13.79 kB` gzip)
