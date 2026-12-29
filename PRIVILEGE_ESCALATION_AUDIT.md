# PRIVILEGE_ESCALATION_AUDIT — SYNORA-26 / CRISPR '26

**Audit Date:** 2026-12-29  
**Scope:** Full privilege-escalation audit covering Firebase Authentication, Supabase Third-Party Auth, PostgreSQL RLS, `SECURITY DEFINER` RPCs, Edge Functions, Google Apps Script (`Code.gs`), frontend bundle, and Android APK (`release/crispr26-v1.1.0.apk`).  
**Active Test Target:** Isolated Staging (`kiossshtvsrdmlbtqtez`) ONLY. Production (`kkxhnsqtigeqgcbljniu`) was audited **read-only** and NOT modified.

---

## Executive Answer

> **Can a normal participant, anonymous visitor, teammate, judge, volunteer, reception user, verifier, or coordinator obtain Chief Admin privileges or perform an unauthorized administrative operation?**
>
> **NO — Verified empirically on staging (0 unauthorized allows, 0 escalations, 0 cross-team leaks across 241 passing live probes).**
> - Signing in with Google/Firebase only ever grants the ordinary PostgreSQL role claim `{ role: "authenticated" }`.
> - Chief Admin and all staff privileges are checked **live on every SQL statement and Edge Function call** against `public.organizer_access` via `public.auth_has_role(p_roles)` (which also enforces `public.auth_email_is_verified()`).
> - Modifying browser state, routes, `localStorage`, `sessionStorage`, JWT request bodies, or client parameters **cannot** elevate privileges.

---

## Summary of 16 Mandatory Verification Checks

| # | Check | Status | Evidence |
|---|---|---|---|
| 1 | Firebase login does not auto-grant organizer/admin permissions | **PASS** | `firebase-claim-role` sets only `role: 'authenticated'`; unregistered, teammate, and team leader JWTs returned `DENY` on every admin table and RPC. |
| 2 | Audit role assignment (`firebase-claim-role`, `organizer_access`, `auth_has_role()`, `safe_auth_uid()`, `external_auth_identities`, admin RPCs) | **PASS** | Only `admin` can INSERT/UPDATE/DELETE `organizer_access`. `auth_has_role()` requires `auth_email_is_verified()` + live row in `organizer_access`. `external_auth_identities` has RLS enabled with 0 client policies (`403`). |
| 3 | Firebase `authenticated` claim means ordinary auth only | **PASS** | Verified live with spoofed body `{ uid: admin.uid, role: "admin", claims: { admin: true, role: "service_role" } }` against `firebase-claim-role` → both spoofed user and admin retained `{"role":"authenticated"}` only. |
| 4 | Server-side authorization on Organizer Desk operations | **PASS** | Every mutating Edge Function (`admin-comms`, `send-certificate-email`, `sync-worker`, `organizer-otp-exchange`) calls `verifyBearerJwt` + queries live `public.organizer_access`. All admin RPCs enforce `auth_has_role(...)` internally. |
| 5 | Test anon, participant, team leader, judge, reception, verifier, coordinator against Chief Admin ops | **PASS** | All non-admin roles denied on `organizer_access` write/read-all, `event_config` write, `problem_statements` write, `teams` delete, `audit_logs` read, `judge_scores` write, and `auth_onboarding_status` read. |
| 6 | Frontend state / route / `sessionStorage` / request param tampering cannot grant server access | **PASS** | Hardened `validateActiveSession()` (`src/utils/security.ts`) to fail closed on `apps_script`, `oauth_ui`, and `supabase` sessions lacking a live JWT — closing even the empty DevTools UI-shell spoof. |
| 7 | Audit Firebase custom claims, identity linking, verified email checks, account switching | **PASS** | `organizer-otp-exchange` strips stray privileged custom claims (`forbiddenClaimKeys`) and enforces `emailVerified: true`. Migration `043` adds `(select public.auth_email_is_verified())` to 6 remaining RLS + 2 Storage policies. `unverified_admin` (real `organizer_access` admin row with `emailVerified: false`) was denied on **every** admin read/write/RPC on staging. |
| 8 | Logout / account switching clears privileged session and caches | **PASS** | `terminateSession()` clears `synora_organizer_sec_token_v2`, evaluation drafts, attendance/ticket caches, and signs out auth client. Unit tests `tests/team-portal-isolation.test.mjs` pass. |
| 9 | Inspect `SECURITY DEFINER` functions, RPC grants, RLS, Edge Functions, Storage, Apps Script | **PASS** | All 21 prod `public` tables have `rowsecurity = true`. All mutating RPCs have `anon_exec = false, pub_exec = false`. Migration `043` pins `search_path = pg_catalog, public, pg_temp` on 5 remaining RPCs (`delete_team_registration`, `get_active_sessions`, `send_user_ping`, `set_registration_edit_access`, `set_team_payment_status`). All `google-apps-script/Code.gs` `doGet`/`doPost` admin actions (`getallteams`, `checkin`, `batchcheckin`, `uncheck`, `deleteteam`, `getattendance`, `getstats`, `processemails`, `resendconfirmation`, `sendemail`, `repairsheet`, `submitevaluation`, `getevaluations`, `recalculaterounds`, `getevaluators`, `addevaluator`, `deleteevaluator`, `verifyadminsession`) verified guarded by `requireAuthorizedRequest(...)` / `getAuthenticatedSession(...)`. |
| 10 | No hidden admin routes, default credentials, or hardcoded passcodes | **PASS** | `BACKDOOR_ROUTE_HITS []` across `src/`. Default password / test-account scan across `src/utils/security.ts`, `src/services/*.ts`, and `google-apps-script/Code.gs` returned `0` hits. Passcode login routes exclusively through Apps Script `adminlogin`. Firebase Auth confirmed `TOTAL_FB_USERS=1, LEFTOVER_TEST_USERS=0`. |
| 11 | Unauthorized users cannot mutate organizers, registrations, payments, PS, scores, certs, or settings | **PASS** | Verified empirically in `priv-escalation-audit.mjs` + `priv-delete-verify.mjs`. Self-registration with spoofed `checked_in: true, payment_status: "verified"` rejected `403`. |
| 12 | Immediate backend enforcement on admin revocation | **PASS** | Deleted `secaudit-20261229-revadmin@synora-test.invalid` from `organizer_access` mid-session; the **same active Firebase JWT** failed **5/5** checks immediately (`organizer_access`, `teams`, `audit_logs`, `event_config`, `get_auth_onboarding_readiness`). |
| 13 | Admin MFA / recent reauthentication for critical operations | **UNVERIFIED (Platform Limit)** | Firebase Auth Spark (₹0/mo) does not provide native TOTP MFA (requires Identity Platform/Blaze). **Mitigation:** enforce Google Account 2-Step Verification on both Chief Admin Google accounts (`kandukurijagan99@gmail.com`, `endukuniku35@gmail.com`). |
| 14 | Unauthorized admin requests rejected and logged | **PASS (Partial)** | `organizer-otp-exchange` logs `OTP_EXCHANGE_DENIED` (and `OTP_EXCHANGE_SUCCESS` without tokens) into immutable `public.audit_logs`. Direct PostgREST RLS rejections return `401/403` or `0 rows` and are captured in Supabase API logs (`edge_logs`). |
| 15 | Scan rebuilt website bundle & APK for privileged credentials | **PASS** | `dist/assets/*.js`: `0` private keys, `0` `service_role`, `0` service account filenames, `0` passwords. Direct JSZip archive scan of **both** `release/crispr26-v1.1.0.apk` and `release/crispr26.apk` (`v1.0.2`): `0` real secrets (only `assets/public/assets/appsScriptSource-AWCx--t0.js` property names `SESSION_SECRET` / `ADMIN_PASSCODE`). |
| 16 | Build & execute full role-vs-operation matrix on staging | **PASS** | See [ROLE_PERMISSION_MATRIX.md](file:///c:/Users/ADMIN/Downloads/hackathon%20website/ROLE_PERMISSION_MATRIX.md). |

---

## Confirmed Vulnerabilities & Fixes Applied

| ID | Severity | Finding | Status | Fix |
|---|---|---|---|---|
| SEC-F1 | **High (Functional + Security)** | Organizer Email OTP pre-blocked non-primary staff against empty signed-out `localStorage` and lacked a verified Firebase/Supabase JWT exchange path. | **FIXED (Staged)** | Removed client pre-block (`security.ts`, `OrganizerPortal.tsx`); added `POST`-only `verifyadminsession` in `google-apps-script/Code.gs`; added `supabase/functions/organizer-otp-exchange/index.ts` (deployed to staging v1; SSRF-pinned, live `organizer_access` check, strips privileged claims, sets only `role: 'authenticated'`). |
| SEC-F2 | **Medium** | `validateActiveSession()` accepted spoofed `authProvider: 'apps_script'` in `sessionStorage`, allowing an empty UI shell without a DB JWT (RLS still blocked all data). | **FIXED (Local Build)** | `src/utils/security.ts` now fails closed on `supabase`, `oauth_ui`, and `apps_script` sessions without a live server-verified JWT. |
| SEC-F3 | **Medium** | 6 non-staff ownership RLS policies + 2 `storage.objects` policies checked `auth.jwt() ->> 'email'` without `(select public.auth_email_is_verified())`; 5 privileged RPCs used `search_path = 'public'`. | **FIXED (Staged)** | `supabase/migrations/043_security_hardening_email_verified.sql` (+ full rollback `supabase/rollbacks/043_rollback.sql`). Applied & verified on staging; pending approval for prod. |
| SEC-F4 | **Medium (Open Hardening Item)** | `Staff update teams` RLS policy allows `admin`, `coordinator`, `reception`, and `verifier` to `UPDATE` any column on `teams` directly via PostgREST. | **OPEN (Not Chief Admin Escalation)** | Cannot elevate to Chief Admin (`organizer_access`, `event_config`, `teams DELETE`, and `problem_statements` remain strictly `admin`-only). Recommend a follow-up column-guard trigger restricting `reception`/`verifier` to check-in/payment/certificate columns only. |
| SEC-F5 | **Low (Informational)** | `src/utils/security.ts:318` maps `email === PRIMARY_ADMIN_EMAIL` to UI label `'superadmin'` even if `accessRow.role` were lowered. | **INFORMATIONAL** | Backend RLS checks `oa.role = 'admin'` strictly — zero backend privilege impact. |
| SEC-F6 | **Low (Platform Limit)** | Supabase advisor warns `auth_leaked_password_protection` (applies to Supabase password auth; app uses Google OAuth) and `anon`/`authenticated` `SECURITY DEFINER` advisories (5 intentional public read RPCs + auth-guarded RPCs). | **ACCEPTED / DOCUMENTED** | Verified every flagged RPC either exposes only intentionally public non-PII data or enforces `auth_has_role()` / leader ownership internally. |

---

## Remaining `UNVERIFIED` Items (Honest Reporting)
1. Live end-to-end Organizer Email OTP exchange after owner redeploys `google-apps-script/Code.gs` (with `verifyadminsession` and synced `AUTHORIZED_ADMIN_EMAILS`).
2. Production (`kkxhnsqtigeqgcbljniu`) smoke verification after deploying Migrations `041`, `042`, `043`, `firebase-claim-role` v5, and `organizer-otp-exchange`.
3. Firebase Spark TOTP MFA (not included on ₹0 Spark tier).
