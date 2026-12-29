# FINAL_RELEASE_READINESS_MATRIX — SYNORA-26 / CRISPR '26

**Date:** 2026-12-29  
**Live Deployed Web Commit:** `acee755` (`https://synorahackathon.netlify.app`)  
**Unpushed Local Additions:** Migrations `044` & `045` (+ rollbacks), `scripts/backup-encrypted.mjs`, `docs/BACKUP_AND_DISASTER_RECOVERY.md`, `AccessManager.tsx` / `supabaseApi.ts` / `platformService.ts` / `organizer-otp-exchange` hardening, `tests/security-hardening-044-backup.test.mjs`, `tests/migration-045-soft-delete.test.mjs`.  
**Production Database (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED** — zero writes, zero pushes, zero APK publishes.

> Per strict verification rules, **no** locally written SQL, script, or mock/contract test is marked **LIVE VERIFIED**.

---

## Release Blockers Matrix (Items 1–10)

| # | Requirement | Classification | Exact Evidence / Blocker |
|---|---|---|---|
| 1 | Restore Supabase MCP or CLI connectivity securely | **UNVERIFIED (MANUAL ACTION)** | `C:\Users\ADMIN\.gemini\antigravity\mcp\supabase_mcp` exists on disk, but the MCP server is **not attached/authenticated** in this session, `supabase` CLI is not installed, and `SUPABASE_ACCESS_TOKEN` / `SUPABASE_DB_PASSWORD` are unset (`False`). Reconnect the Supabase plugin/MCP via Antigravity UI (OAuth 2.1) or set a scoped `SUPABASE_ACCESS_TOKEN` locally. |
| 2 | Implement Migration `045` (`deleted_at IS NULL` across all applicable RPCs, lists, attendance, PS, judging, submissions, certs) | **LOCALLY VERIFIED (SQL) / UNVERIFIED (Frontend filter post-044)** | Created [045_soft_delete_consistency_filtering.sql](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/migrations/045_soft_delete_consistency_filtering.sql) + [045_rollback.sql](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/rollbacks/045_rollback.sql) covering all **16** functions (`maintain_ps_locked_count`, `maintain_registration_counters`, `restore_team_registration`, `get_team_portal_bootstrap`, `get_my_leader_team`, `get_my_registered_team`, `get_my_leader_team_status`, `lock_team_problem_statement_google`, `submit_team_project_google`, `create_mentor_request_google`, `get_teams_compact_summary`, `get_public_leaderboard`, `get_public_pass`, `get_feedback_submitted_team_ids`, `confirm_my_auth_onboarding`, `get_auth_onboarding_readiness`), consistently using `safe_auth_uid()`, `auth_email_is_verified()`, and `is_security_lockdown_active()`. Verified by `tests/migration-045-soft-delete.test.mjs` (`120/120`). **Note:** `listTeamsFromSupabase` / direct staff `teams` queries must add `.is('deleted_at', null)` **only after** `044` deploys (otherwise live prod errors on missing column). |
| 3 | Verify soft-delete & restore maintain PS capacity & preserve history | **LOCALLY VERIFIED / UNVERIFIED (LIVE)** | Trigger fires on `deleted_at` transitions (`NULL ↔ NOT NULL`); `restore_team_registration()` checks `pg_advisory_xact_lock` + `FOR UPDATE` and unlocks PS if filled while deleted (`psUnlockedDueToCapacity: true`, logged in `audit_logs`); one-time reconciliation included. Live Postgres execution blocked by Item 1. |
| 4 | Apply Migrations `044` & `045` to isolated staging and test rollbacks | **UNVERIFIED** | Blocked by Item 1 (no Supabase MCP/CLI/DB password in this session). |
| 5 | Live tests: column RBAC, admin revoke, repeated deletion rate limits, concurrent deletions, emergency lockdown & alert persistence | **UNVERIFIED (Post-044/045)** | Pre-044 matrix is **LIVE VERIFIED** (`241` probes, `0` escalations, `5/5` immediate mid-session revokes). Post-044/045 live tests blocked by Item 1. *(Reminder: non-throwing RPC/Edge alerts commit to `security_alerts`; `RAISE EXCEPTION` trigger denials roll back per PostgreSQL ACID semantics and appear in `postgres_logs`/`edge_logs`.)* |
| 6 | Organizer email OTP flow E2E with updated Apps Script | **FAILED (Awaiting `Code.gs` Redeploy)** | Live staging `organizer-otp-exchange` returned **`502 OTP_SESSION_INVALID`** because live Google Apps Script does not yet run updated `google-apps-script/Code.gs` (`POST verifyadminsession`). Requires manual Apps Script redeploy + synced `AUTHORIZED_ADMIN_EMAILS`. |
| 7 | Real encrypted backup & isolated staging restoration drill (incl. uploaded docs) | **LOCALLY VERIFIED (Crypto) / UNVERIFIED (Live Drill)** | AES-256-GCM + `scryptSync` + SHA-256 manifest + tamper/wrong-pass/repo-path/prod-restore blocks **PASS** in unit tests. Live export + restore blocked by unset `BACKUP_SERVICE_ROLE_KEY`, `RESTORE_SERVICE_ROLE_KEY`, and `BACKUP_PASSPHRASE` (Item 1 + owner secrets). |
| 8 | Re-run 500-team concurrent workload against final staging config | **LIVE VERIFIED (Pre-044) / UNVERIFIED (Post-044/045)** | Pre-044 60.11-min benchmark (`task-8978`): `29,997` × HTTP `200` server-side (`0` errors), `501/501` token refreshes, `0` mismatches, `22 MB` DB, `14/60` conns; PS locking `P50 2,602 ms / P95 3,935 ms`. Post-044/045 rerun blocked by Item 1. |
| 9 | Confirm legitimate registration, attendance, payments, judging, PS selection & submissions remain functional | **LOCALLY VERIFIED / LIVE VERIFIED (Web UI) / UNVERIFIED (Post-044/045 Writes)** | All existing call sites verified compatible with `044`/`045` (`bulkSetTeamCheckinInSupabase` chunked `<= 50`, `setTeamCheckinPartialInSupabase`, `recordCertificateEmailed`); live `acee755` web UI renders with `0` console/CSP errors. Post-044/045 live write smoke tests blocked by Item 1. |
| 10 | Regression tests, typecheck, production build & secret scans | **LOCALLY VERIFIED (`PASS`)** | `tsc --noEmit`: **`0` errors**. `npm test`: **`120 / 120 PASS`** (`2.66 s`). `vite build`: **`18.68 s`** (`0` errors). `npm audit --omit=dev`: **`0` vulnerabilities**. Git history / `dist` / both APKs / scratch JSON logs: **`0` real secrets**. |

---

## Unavailable Credentials, Tools & Manual Requirements (Stopping Here)

1. **Supabase MCP / CLI:** Reconnect `supabase_mcp` in Antigravity UI (OAuth 2.1) or install `supabase` CLI + provide a scoped `SUPABASE_ACCESS_TOKEN` in your shell.
2. **Backup Secrets (Local Only — Never Paste in Chat):** Provide `BACKUP_SUPABASE_URL`, `BACKUP_SERVICE_ROLE_KEY`, `RESTORE_SUPABASE_URL` (`kiossshtvsrdmlbtqtez`), `RESTORE_SERVICE_ROLE_KEY`, and a `24+`-char `BACKUP_PASSPHRASE` locally to execute `scripts/backup-encrypted.mjs export` + `restore-staging`.
3. **Google Apps Script:** Manually paste/redeploy updated `google-apps-script/Code.gs` (`POST verifyadminsession`) and verify Script Property `AUTHORIZED_ADMIN_EMAILS` matches `public.organizer_access`.
4. **Physical Android Device:** Sideload `release/crispr26-v1.1.0.apk` to verify barless TWA launch and Google OAuth return before publishing `v1.1.0` / updating `public/version.json`.
5. **Production Content Blocker:** Production `kkxhnsqtigeqgcbljniu` currently has **`0` active problem statements** — add `≥ 500` total slots before opening PS selection.
6. **Admin MFA (Platform Limit):** Firebase Spark (₹0/mo) lacks native TOTP MFA; enable **Google Account 2-Step Verification** on all admin Google accounts.
