# SYNORA-26 / CRISPR '26 — Final Security Hardening & Disaster Recovery Report

**Date:** 2026-12-29  
**Baseline Deployed Web Commit:** `acee755` (new Migration `044`, backup script, `AccessManager.tsx`, and alert hardening are **local only — NOT pushed or deployed**).  
**Production Database:** `kkxhnsqtigeqgcbljniu` (**UNTOUCHED** — zero writes or destructive tests executed).  
**Claim Boundary:** This report does **not** claim 100% security. It separates verified controls (`PASS`), locally implemented controls awaiting live SQL apply (`UNVERIFIED — Pending Apply`), and platform/manual limitations (`MANUAL / LIMITATION`).

---

## 1. Confirmed Vulnerabilities & Fixes

| ID | Issue | Fix Implemented | Verification Status |
|---|---|---|---|
| SEC-F4 | `"Staff update teams"` RLS permitted `reception`, `verifier`, and `coordinator` to `UPDATE` any column on `public.teams` via direct PostgREST (including `leader_email`, `payment_status`, PS, submissions, fees). | `supabase/migrations/044_column_protection_soft_delete_lockdown.sql` adds **`SECURITY INVOKER`** `BEFORE UPDATE` trigger `enforce_teams_update_columns()`. Uses unforgeable `current_user` (`authenticated` for direct REST/UPSERT vs `postgres`/`service_role` for trusted RPCs). | **Code/Contract `PASS`** (`tests/security-hardening-044-backup.test.mjs`); **Live DB test `UNVERIFIED` (Pending Apply)** |
| SEC-F7 | Single-step permanent `DELETE` and unrestricted mass `UPDATE`/`DELETE` risk on `teams`, plus last-admin deletion risk on `organizer_access`. | Added `deleted_at`/`deleted_by`/`deletion_reason` soft delete, `soft_delete_team_registration()` + `restore_team_registration()`, hardened `delete_team_registration()` to require soft delete FIRST (`SOFT_DELETE_REQUIRED`), added `prevent_mass_team_update()` (`> 50` rows blocked; `bulkSetTeamCheckinInSupabase()` chunked to `<= 50`), `prevent_bulk_team_delete()` (`> 1` row blocked), and `protect_last_admin_access()`. | **Code/Contract `PASS`**; **Live DB test `UNVERIFIED` (Pending Apply)** |
| SEC-F8 | No emergency data-preserving freeze control or centralized immutable security alert feed. | Added `event_config.security_lockdown` + `set_security_lockdown(enabled, reason, phrase)` (`LOCKDOWN`/`UNLOCK`), immutable `public.security_alerts` (RLS enabled, 0 client policies, `no_tamper` + `no_truncate` triggers), auto-alert triggers on `organizer_access` (`critical`/`high`) and `event_config`, `list_security_alerts()` / `acknowledge_security_alert()`, `AccessManager.tsx` UI + typed `REVOKE` confirmation, and `organizer-otp-exchange` `high` alert inserts on `OTP_EXCHANGE_DENIED`. | **Code/Contract `PASS`**; **Live DB test `UNVERIFIED` (Pending Apply)** |
| SEC-F9 | No encrypted off-site automated backup & restore utility for Supabase Free Tier (which lacks PITR). | Added `scripts/backup-encrypted.mjs` (AES-256-GCM + `scryptSync` + SHA-256 manifest, blocks repo/`public`/`dist` output, unconditionally blocks restore to `kkxhnsqtigeqgcbljniu`, optional `--include-storage`) and `docs/BACKUP_AND_DISASTER_RECOVERY.md`. | **Crypto/Tamper/Block `PASS`**; **Live prod export + staging DB restore `UNVERIFIED`** (requires owner env keys) |
| SEC-F1/F2/F3 | Earlier OTP pre-block, `sessionStorage` spoof, 6 RLS + 2 Storage policies missing `auth_email_is_verified()`, 5 RPCs with `search_path = 'public'`. | Already fixed (`043`, `organizer-otp-exchange`, `security.ts`, `Code.gs`) and committed in `acee755`. | **Unit/Staging `PASS`**; **Prod apply & `Code.gs` redeploy pending** |

*(Note: `public.audit_logs` immutability trigger `prevent_audit_log_mutation()` from Migration `017` remains active and untouched.)*

---

## 2. Updated Role & Field-Level Permission Matrix (`public.teams` Direct REST)

| Field Group | Chief Admin / `admin` | `coordinator` | `reception` | `verifier` | `judge` / `mentor` | `team_leader` | `anon` |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `team_id` | Immutable | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** |
| Identity/roster (`team_name`, `leader_*`, `college`, `members*`) | ALLOW | **DENY** | **DENY** | **DENY** | **DENY** | Own RPC (`update_my_registered_team` when unlocked) | **DENY** |
| Attendance (`checked_in`, `checkin_time`, `verified_by`) | ALLOW | ALLOW | **ALLOW** | **DENY** | **DENY** | **DENY** | **DENY** |
| Payment (`payment_status`, `payment_verified_*`) | ALLOW | RPC only (`set_team_payment_status`) | **DENY** | **ALLOW** (`verified_by` = caller email) | **DENY** | **DENY** | **DENY** |
| `payment_note` | ALLOW | ALLOW | **DENY** | ALLOW | **DENY** | **DENY** | **DENY** |
| Fees/proofs (`total_fee`, `txn_id`, `addon_*`, `*_url`, `payment_history`) | ALLOW | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** |
| Problem Statement (`problem_statement*`) | ALLOW | **DENY** | **DENY** | **DENY** | **DENY** | Own RPC (`lock_team_problem_statement_google`) | **DENY** |
| Project Submission (`submission_*`, `submitted_at`) | ALLOW | **DENY** | **DENY** | **DENY** | **DENY** | Own RPC (`submit_team_project_google`) | **DENY** |
| `certificate_status` | ALLOW | `pending`/`eligible` only | `pending`/`eligible` only | `pending`/`eligible`/`issued` | **DENY** | **DENY** | **DENY** |
| `certificate_emailed_at` | ALLOW | ALLOW | **DENY** | ALLOW | **DENY** | **DENY** | **DENY** |
| `team_password*`, `registration_edit_unlocked`, `deleted_*` | ALLOW (via RPC for soft delete) | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** | **DENY** |
| `judge_scores` / `multi_judge_scores` | Full | Read only | **DENY** | Read only | Own unlocked `multi_judge_scores` | **DENY** | **DENY** |
| `organizer_access` / `event_config` / `problem_statements` / `security_alerts` | Full (last admin protected) | Read own access only | Read own access only | Read own access only | Read own access only | **DENY** | **DENY** |

> Emergency lockdown (`event_config.security_lockdown = true`) freezes **all** non-`admin` mutations immediately while preserving 100% of participant data.

---

## 3. Actual Verification Results (Executed 2026-12-29)

| Check | Status | Exact Measured Output |
|---|---|---|
| `npm run typecheck` | **PASS** | `tsc --noEmit` exit `0` |
| `npm test` | **PASS** | **`119 / 119`** passed, `0` failed, `0` skipped (`2.29 s`) — includes `tests/security-hardening-044-backup.test.mjs` |
| `npm run build` | **PASS** | `vite build` succeeded in `11.69 s` (`AccessManager-Bc06Znxp.js` `11.65 kB`, `index` `470.84 kB`) |
| `npm audit --omit=dev --audit-level=moderate` | **PASS** | `found 0 vulnerabilities` |
| `dist/assets/*.js` secret scan | **PASS** | `0` real secrets (only property-name strings `ADMIN_PASSCODE`/`SESSION_SECRET` inside `appsScriptSource-m1LunTYH.js`) |
| Both APKs (`release/crispr26-v1.1.0.apk` & `release/crispr26.apk`) | **PASS** | Direct JSZip scan: `0` real secrets (same source-viewer chunk only) |
| AES-256-GCM backup encryption / wrong-passphrase / 1-byte tamper / repo-path block / prod-restore block | **PASS** | Verified in `tests/security-hardening-044-backup.test.mjs` |
| Prior live staging privilege-escalation matrix (pre-044 schema) | **PASS** | `241` passing live probes, `0` unauthorized allows, `5/5` immediate mid-session revocation denials |
| **Live staging tests for NEW Migration `044` triggers, `soft_delete`, `security_alerts`, mass-update/delete blocks, and `LOCKDOWN`** | **UNVERIFIED (Pending SQL Apply)** | `supabase_mcp` is unavailable and `supabase` CLI is not installed locally in this session — **must** be executed on staging `kiossshtvsrdmlbtqtez` before production apply. |
| **Live production encrypted backup + isolated staging restore drill** | **UNVERIFIED** | Requires owner-supplied `BACKUP_SERVICE_ROLE_KEY`, `RESTORE_SERVICE_ROLE_KEY`, and `BACKUP_PASSPHRASE` locally (never paste secrets in chat). |
| **Live Organizer Email OTP end-to-end test** | **UNVERIFIED** | Requires owner to redeploy `google-apps-script/Code.gs` (`POST verifyadminsession`) and deploy `organizer-otp-exchange` on Supabase. |
| **Admin TOTP MFA** | **MANUAL / PLATFORM LIMIT** | Firebase Spark (₹0/mo) lacks native TOTP MFA; enable **Google Account 2-Step Verification** on every Admin account (`kandukurijagan99@gmail.com`, `endukuniku35@gmail.com`). |

---

## 4. Performance Impact (500-Team Capacity)
- **Read / Bootstrap / Login / PS-Lock / Submission Hot Paths:** **Zero extra queries** on `get_team_portal_bootstrap`, `get_my_leader_team_status`, `get_problem_statement_usage`, or Firebase token issuance.
- **`enforce_teams_update_columns()`:** Single-row O(1) trigger firing only on `UPDATE` of `public.teams`; trusted `SECURITY DEFINER` RPCs short-circuit on line 1 (`if current_user in (...) return new;`), avoiding even the single PK `organizer_access` lookup during 500-way PS locking or submissions.
- **`audit_organizer_access_change()` / `audit_event_config_security_change()`:** Fire only on rare admin changes (0 impact on participant traffic).
- **`idx_teams_active_not_deleted`:** Partial index keeps active-team lookups fast.
- **Note:** Confirm `EXPLAIN ANALYZE` / 500-way PS lock regression remains `~2.6 s P50` on staging once Migration `044` is applied (no change expected).

---

## 5. Backup & Recovery Summary (₹0/mo)
- Full runbook: [docs/BACKUP_AND_DISASTER_RECOVERY.md](file:///c:/Users/ADMIN/Downloads/hackathon%20website/docs/BACKUP_AND_DISASTER_RECOVERY.md)
- Script: [scripts/backup-encrypted.mjs](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/backup-encrypted.mjs)
- **RPO:** `≤ 60 min` on event day via scheduled off-site `.enc` backups (`24 h` pre-event). Supabase Free Tier provides **0** PITR/automated daily snapshots.
- **RTO Target:** `10–25 min` for 500 teams (`~20–30 MB` DB + Storage).

---

## 6. Production Deployment & Rollback Sequence (ONLY After Explicit Approval & Staging Verification)

1. **First run on isolated staging (`kiossshtvsrdmlbtqtez`):** Apply [044_column_protection_soft_delete_lockdown.sql](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/migrations/044_column_protection_soft_delete_lockdown.sql), redeploy `organizer-otp-exchange`, verify column denials per role (`reception`, `verifier`, `coordinator`, `judge`, `leader_a`), test `soft_delete` → `restore`, test `LOCKDOWN`/`UNLOCK`, and run `scripts/backup-encrypted.mjs export` + `verify` + `restore-staging`.
2. **After staging passes + approval:** Take an encrypted production backup off-site **before** applying `041`, `042`, `043`, and `044` to `kkxhnsqtigeqgcbljniu`, then deploy `firebase-claim-role` v5 and `organizer-otp-exchange` v1 (`verify_jwt: false`).
3. **Apps Script:** Redeploy [Code.gs](file:///c:/Users/ADMIN/Downloads/hackathon%20website/google-apps-script/Code.gs) (`POST verifyadminsession`) and verify `AUTHORIZED_ADMIN_EMAILS` matches `public.organizer_access`.
4. **Frontend:** Push one batched commit (`supabaseApi.ts`, `platformService.ts`, `AccessManager.tsx`, `organizer-otp-exchange`, `044` + rollback, `scripts/backup-encrypted.mjs`, `docs/BACKUP_AND_DISASTER_RECOVERY.md`, tests) — keep `public/version.json`, `release/crispr26.apk`, `package.json`, and `package-lock.json` excluded until physical Android device testing succeeds.
5. **Rollback:** Execute `supabase/rollbacks/044_rollback.sql` (then `043` / `042` / `041` in reverse order if needed) and revert the Netlify commit in 1 click.

> **Important Pre-Event Blocker (Unchanged):** Production `kkxhnsqtigeqgcbljniu` still has **`0` active problem statements** — add `≥ 500` total slots before opening PS selection.
