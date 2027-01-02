# SYNORA-26 — Complete Security Audit

**Assessment Date:** 2027-01-02  
**Scope:** `C:\Users\ADMIN\Downloads\hackathon website` · `https://synorahackathon.netlify.app/` · `github.com/kandukurijagan1/synora-26`  
**Environments:** Production Supabase `kkxhnsqtigeqgcbljniu` · Staging Supabase `kiossshtvsrdmlbtqtez` · Firebase `synora-26-c826f` · Android `com.simats.crispr26`  
**Verification Classifications Used Exclusively:** `VERIFIED — LIVE`, `VERIFIED — STAGING`, `VERIFIED — STATIC`, `FAILED`, `UNVERIFIED`, `BLOCKED`

> **No secret values, tokens, private keys, or participant PII are included in this report.**  
> **Safety Note:** No destructive tests were run against production; no real participant, payment, attendance, or score records were modified.

---

## Executive Summary

A full 12-phase security audit was executed across the React/Vite frontend, Capacitor Android APK artifacts, Supabase/PostgreSQL migrations (`001`–`049`), Edge Functions (7 functions), Google Apps Script (`Code.gs`), Netlify HTTP headers/CSP, Git history (`196` commits), and npm dependencies.

Multiple **High** and **Medium** vulnerabilities were confirmed and remediated locally (with `155/155` automated tests passing, `typecheck` clean, `security:check` passing, and `dist/` free of secrets/sourcemaps). However, **live deployment of the newest patches and authenticated multi-role staging penetration/load/restore testing remain pending/blocked in this runtime** (no Supabase MCP, `supabase` CLI, `psql`, or synthetic role JWTs are configured here).

---

## Findings Register

### F-01: Client-Generated Fake QR Fingerprints & PII Embedded in QR Payloads
- **Severity:** High
- **Affected Component:** `src/services/api.ts`, `src/components/pass/DigitalPassView.tsx`, `src/components/organizer/OrganizerPortal.tsx`, `release/crispr26-v1.1.0..v1.1.2.apk`
- **Root Cause:** `generateSecurityFingerprint()` used a deterministic client-side hash with hardcoded salt (`SYNORA26_SALT`). `generateSelfContainedQrPayload()` serialized email, phone, txnId, fee, and memberDetails into QR JSON. `reconstructTicketFromQr()` reconstructed and trusted unverified offline QR JSON payloads into cache/attendance state.
- **Potential Impact:** Counterfeit QR passes could be fabricated offline; PII leakage via shoulder-surfing or screenshots of QR codes; `SYNORA26_SALT` appears in all 4 older release APKs (`crispr26.apk`, `v1.1.0`, `v1.1.1`, `v1.1.2`).
- **Implemented Fix:** Created `supabase/migrations/049_signed_qr_and_atomic_attendance.sql` with server-only `public.qr_signing_keys` (CSPRNG 256-bit HMAC key, RLS enabled, revoked from `public/anon/authenticated`), zero-PII signed v3 token format (`SYN26Q3.<TEAM_ID>.<EPOCH>.<KEY_ID>.<SIG_HEX_32>`), constant-time verification (`qr_constant_time_eq`), per-team revocation (`qr_revoked_at`, `revoke_team_qr_pass`), and `issue_signed_qr_pass`/`verify_signed_qr_pass` RPCs. Disabled `reconstructTicketFromQr()` (returns `null`), stripped all PII from `generateSelfContainedQrPayload()`, removed `reconstructTicketFromQr` from `OrganizerPortal.tsx`, switched `DigitalPassView.tsx` to request server-signed passes and mask email/phone in downloadable PDFs.
- **Changed Files:** `supabase/migrations/049_signed_qr_and_atomic_attendance.sql`, `supabase/rollbacks/049_rollback.sql`, `src/services/supabaseApi.ts`, `src/services/api.ts`, `src/components/pass/DigitalPassView.tsx`, `src/components/organizer/OrganizerPortal.tsx`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS; `dist/` scan = `0` hits for `SYNORA26_SALT`; legacy APKs still flag `QR_SALT` (`1` hit per APK).
- **Deployment Status:** Local only — Migration `049`, web build, and rebuilt APK NOT yet deployed.
- **Remaining Limitations:** `VERIFIED — STATIC` (repo); `UNVERIFIED` (live DB application & live HMAC forgery test). Legacy bare `SYN26-XXXX-XXXX` passes remain accepted during transition when `p_require_signature = false`.

### F-02: Optimistic Attendance Undo Reported Success When Database Rejected
- **Severity:** High
- **Affected Component:** `src/services/api.ts` (`unmarkAttendance`, `markAttendance`, `bulkMarkAttendance`), `src/services/supabaseApi.ts` (`setCheckinInSupabase`), `src/components/organizer/OrganizerPortal.tsx`
- **Root Cause:** `unmarkAttendance()` mutated local cache and returned `{ success: true }` while firing `setCheckinInSupabase(...).catch(() => {})`. `setCheckinInSupabase()` enqueued authorization/policy errors (`42501`, `403`, lockdown) into offline retry queue instead of failing closed.
- **Potential Impact:** Organizer UI could falsely display attendance removed/marked when backend rejected the request (stale/divergent attendance records, lost revocation failures).
- **Implemented Fix:** Added atomic `record_attendance_atomic`, `unmark_attendance_atomic`, and `bulk_set_attendance_atomic` RPCs (`FOR UPDATE` row locks, server-derived `verified_by` from JWT email, RBAC, lockdown check, soft-delete rejection, 50-row batch cap, audit logs). Updated `markAttendance`, `unmarkAttendance`, and `OrganizerPortal.tsx` to await authoritative backend confirmation and reject immediately on failure (`soundFX.playWarning()` + error message). Added `isAuthOrPolicyError()` in `setCheckinInSupabase()` so auth/lockdown errors never enter offline queue.
- **Changed Files:** `supabase/migrations/049_signed_qr_and_atomic_attendance.sql`, `src/services/supabaseApi.ts`, `src/services/api.ts`, `src/components/organizer/OrganizerPortal.tsx`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS; `npm test` `155/155` PASS.
- **Deployment Status:** Local only — Migration `049` and web build NOT yet deployed.
- **Remaining Limitations:** `VERIFIED — STATIC`; live concurrent double-scan race testing is `BLOCKED` (no staging role JWTs).

### F-03: Fixed-Key XOR Browser "Encryption" & Unexpiring PII in `localStorage`
- **Severity:** Medium-High
- **Affected Component:** `src/services/api.ts`, `src/utils/security.ts`
- **Root Cause:** `encryptPayload`/`decryptPayload` applied static XOR key (`STORAGE_CIPHER_SALT`) and prefixed `SYN_ENC_` in persistent `localStorage` (`synora_attendance_teams_v5`, `synora_tickets_cache`, `synora_last_registered_team`) with no TTL expiration.
- **Potential Impact:** False cryptographic assurance; full participant/team PII persisted across browser restarts on shared campus desk machines.
- **Implemented Fix:** Deleted `STORAGE_CIPHER_SALT`, `encryptPayload`, `decryptPayload`, and `SYN_ENC_`. Migrated caches to short-lived `sessionStorage` with strict TTL envelopes (`15m` organizer roster, `30m` pass lookup), stripped sensitive fields (`paymentScreenshotBase64`, `collegeIdCardBase64`, `teamPassword`, and `txnId`/`internalRegNo`/`paymentHistory` on public pass lookups), added automatic purge of legacy `localStorage` keys on read/write and `terminateSession()`, and added `SynoraApi.clearSensitiveCaches()`.
- **Changed Files:** `src/services/api.ts`, `src/utils/security.ts`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS; `dist/` scan = `0` hits for `STORAGE_CIPHER_SALT|SYN_ENC_`.
- **Deployment Status:** Local only — web build NOT yet deployed.
- **Remaining Limitations:** `VERIFIED — STATIC`; live cross-account shared-device browser test is `UNVERIFIED` pending deployment.

### F-04: State-Changing, Auth, OTP & Token-Bearing HTTP GET Endpoints in Apps Script
- **Severity:** High
- **Affected Component:** `google-apps-script/Code.gs`, `src/data/appsScriptSource.ts`, `src/services/api.ts`
- **Root Cause:** `doGet(e)` handled `checkin`, `uncheck`, `processemails`, `sendadminotp`, `verifyadminotp`, `repairsheet`, `submitevaluation`, `recalculaterounds`, `adminlogin`, `addevaluator`, `deleteevaluator`, `verifyevaluatorlogin`, plus token-authenticated `getallteams`/`getstats`/`getattendance`/`getevaluations`/`getevaluators`. Frontend `syncWithGoogleSheet` and `getAdminStats` sent `sessionToken` and `adminKey` in URL query strings.
- **Potential Impact:** Session tokens, OTPs, and admin keys logged in browser history, proxies, Referer headers, and access logs; CSRF-like exposure on state-changing GET routes.
- **Implemented Fix:** Replaced `doGet` routing with a **strict default-deny allowlist** (`PUBLIC_GET_ACTIONS`: `""`, `ping`, `health`, `getticket`, `getpass`, `ticket`, `pass`, `verify`). Any GET request with `sessionToken`, `authToken`, `adminKey`, `passcode`, `key`, or `token` returns `CREDENTIALS_IN_URL_FORBIDDEN`. All other GET actions return `USE_POST`. Added `getticket` to `doPost` for authenticated staff. Updated `syncWithGoogleSheet` and `getAdminStats` to use HTTP `POST` body. Changed `HtmlService.XFrameOptionsMode.ALLOWALL` to `DEFAULT` and updated pass links to `synorahackathon.netlify.app`. Re-synced `src/data/appsScriptSource.ts` with consistent CRLF endings.
- **Changed Files:** `google-apps-script/Code.gs`, `src/data/appsScriptSource.ts`, `src/services/api.ts`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs`, `tests/security-hardening-043-otp.test.mjs`, `tests/traffic-management.test.mjs` all PASS.
- **Deployment Status:** Local only — Apps Script Version `10` is currently live; paste/deploy updated `Code.gs` as Version `11`.
- **Remaining Limitations:** `VERIFIED — STATIC`; live Version `11` HTTP tests are `UNVERIFIED`.

### F-05: Public Pass Enumeration via Email, Phone Substring, Team Name & Full-Row Scan in Apps Script
- **Severity:** High
- **Affected Component:** `google-apps-script/Code.gs` (`findTicketByIdOrEmail`)
- **Root Cause:** Public `doGet` `getticket`/`pass` called `findTicketByIdOrEmail()`, matching exact email, 7-digit phone substring (`includes`), team name, or ANY cell value across the entire row (potentially including `txnId`, `internalRegNo`, or `Entry Ref`).
- **Potential Impact:** Attackers could enumerate registered teams using partial phone numbers, emails, team names, or guessed references even though responses were masked.
- **Implemented Fix:** Added `findTicketByExactTeamId_()` enforcing exact Pass ID regex (`^SYN(?:26)?-[A-Z0-9]{3,5}-[A-Z0-9]{3,5}$` or `^SYN-\d{4}$`) matched solely against `colMap.teamId`. Public `doGet` routes use `findTicketByExactTeamId_()` exclusively; multi-field `findTicketByIdOrEmail()` is restricted to verified staff `doPost` calls.
- **Changed Files:** `google-apps-script/Code.gs`, `src/data/appsScriptSource.ts`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS.
- **Deployment Status:** Local only (pending Apps Script Version `11` deploy).
- **Remaining Limitations:** `VERIFIED — STATIC`; live probe pending deploy.

### F-06: Hardcoded Testing Email Duplicate Exemptions & `UNLIMITED_TEST_EMAILS` Public Risk
- **Severity:** Medium
- **Affected Component:** `src/services/api.ts`, `src/components/home/RegistrationSection.tsx`, `google-apps-script/Code.gs`
- **Root Cause:** Frontend contained hardcoded email exemption checks (including `.includes('kandukurijagan99')` substring match in `api.ts`). `Code.gs` honored `UNLIMITED_TEST_EMAILS` Script Property without requiring verified admin context.
- **Potential Impact:** Substring bypass on client duplicate pre-checks; misconfigured Script Property could allow unauthenticated duplicate registration bypass on Sheets mirror.
- **Implemented Fix:** Removed all hardcoded email exemptions from `api.ts` and `RegistrationSection.tsx`. Gated `UNLIMITED_TEST_EMAILS` in `Code.gs` behind `Boolean(isVerifiedAdmin)`.
- **Changed Files:** `src/services/api.ts`, `src/components/home/RegistrationSection.tsx`, `google-apps-script/Code.gs`, `src/data/appsScriptSource.ts`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS; `dist/` scan = `0` hits.
- **Deployment Status:** Local only.
- **Remaining Limitations:** `VERIFIED — STATIC`.

### F-07: Historical Telegram Bot Token Exposure in Git History
- **Severity:** Critical (if old token were not revoked) / High (historical hygiene)
- **Affected Component:** Git history (`196` commits): `0e49567d`, `7bdf344d`, `fff6c67b`, `1ff82c99`, `fe70b975` (`google_apps_script.js`, `google-apps-script/Code.gs`, `src/data/appsScriptSource.ts`)
- **Root Cause:** Earlier commits committed a Telegram bot token directly inside Apps Script source before secrets were moved to Script Properties / Supabase Edge Secrets.
- **Potential Impact:** Anyone with repository history access could impersonate the bot or read updates if the old token remained active.
- **Implemented Fix:** Current `HEAD` and `dist/` contain `0` hardcoded bot tokens (`npm run security:check` PASS). Owner rotated `TELEGRAM_BOT_TOKEN` in Supabase Production Secrets on `2027-01-02 04:53:58 UTC`.
- **Changed Files:** None in this batch (historical commits remain in repo; no destructive history rewrite performed without explicit approval).
- **Test Evidence:** Node git-log scan across `196` commits flagged `6` historical diff additions (`0` in current source, `0` in `dist/`).
- **Deployment Status:** Secret rotated in Supabase Secrets (`VERIFIED — LIVE` via owner screenshot timestamp); **Apps Script / `@BotFather` revocation of old token is `UNVERIFIED`.**
- **Remaining Limitations:** Verify old token is revoked in `@BotFather`, rotate `WEBHOOK_SECRET` and `SESSION_SECRET` privately (partial values appeared in earlier screenshots), and consider BFG/git-filter-repo cleanup separately if approved.

### F-08: Un-redeployed Edge Functions & Older Certificate Template Date
- **Severity:** Medium
- **Affected Component:** `send-certificate-email`, `upload-registration-doc`, `admin-comms`, `sync-worker`; `public/certificate-template.png`
- **Root Cause:** 3 Edge Functions (`firebase-claim-role`, `organizer-otp-exchange`, `telegram-security-guard`) were redeployed with `securityGuard.ts` + hardened headers; the other 4 run older deploys. `public/certificate-template.png` (`627,952` bytes) still displays **`28 August 2026`** instead of **`January 10, 2027`**.
- **Potential Impact:** Certificates print wrong event date; older 4 Edge Functions miss `Cache-Control: no-store` / `X-Frame-Options: DENY` headers and Migration `048` checks inside `send-certificate-email`.
- **Implemented Fix:** `send-certificate-email/index.ts` and `048_certificate_security_and_external_rule.sql` are updated locally (and `048` is already applied live on staging & prod). Artwork replacement requires official updated PNG from organizer.
- **Changed Files:** `supabase/functions/send-certificate-email/index.ts`, `supabase/migrations/048_certificate_security_and_external_rule.sql`
- **Test Evidence:** `tests/certificate-external-security.test.mjs` PASS; `npm run security:check` verifies all `7/7` Edge Functions locally.
- **Deployment Status:** `send-certificate-email` and 3 sibling functions await owner deploy; `certificate-template.png` unchanged.
- **Remaining Limitations:** `UNVERIFIED` live for the 4 older Edge Functions; `FAILED` artwork date check until PNG replaced.

### F-09: Vulnerable Dev-Only Dependency `tar@7.5.24`
- **Severity:** Low (runtime) / High (dev CLI advisory, `tar <= 8.2.0`)
- **Affected Component:** `node_modules/tar` via devDependency `@capacitor/cli@7.6.11`
- **Root Cause:** Latest Capacitor CLI v7 (`7.6.11`) pins `tar: ^7.5.3`. Fixed `tar@8.2.5` is only used by `@capacitor/cli@9.x` (breaking major upgrade across Capacitor/Firebase plugins).
- **Potential Impact:** Only affects local/CI developer builds processing malicious tar archives; **not** bundled into `dist/` or Android APK. `npm audit --omit=dev` reports **`0` vulnerabilities**.
- **Implemented Fix:** Left unforced to avoid breaking `@capacitor/android@7` / `@capacitor-firebase/authentication@7` (`npm audit fix --dry-run` confirmed `ERESOLVE` conflict with `firebase@13.5.1` peerOptional `^11.2.0`). Tracked for planned Capacitor v9 upgrade post-event.
- **Changed Files:** None.
- **Test Evidence:** `npm audit --omit=dev` = `0 vulnerabilities`; `npm audit` = `1 high` (`tar <=8.2.0` dev-only).
- **Deployment Status:** Accepted temporary dev-only risk until post-event Capacitor upgrade.
- **Remaining Limitations:** `VERIFIED — STATIC`.

### F-10: `public/_headers` Drift from `netlify.toml`
- **Severity:** Low
- **Affected Component:** `public/_headers`
- **Root Cause:** Missing `X-Permitted-Cross-Domain-Policies: none` and `Cross-Origin-Resource-Policy: same-origin` (which were already live via `netlify.toml`).
- **Potential Impact:** If hosted outside Netlify using `_headers`, those two headers would be omitted.
- **Implemented Fix:** Synchronized `public/_headers` with `netlify.toml` (including `cross-origin` overrides for `/version.json`, `/.well-known/assetlinks.json`, `/*.png`, `/*.jpg`, `/*.ico`).
- **Changed Files:** `public/_headers`
- **Test Evidence:** `tests/phase1-to-5-hardening.test.mjs` PASS; live Netlify probe verified all 8/8 headers HTTP `200` (`VERIFIED — LIVE`).
- **Deployment Status:** Live on Netlify (`netlify.toml`), local update to `public/_headers`.
- **Remaining Limitations:** None.

---

## Summary of Verification Status by Phase

| Phase | Area | Status | Notes |
|---|---|---|---|
| 1 | QR & Attendance Security | `VERIFIED — STATIC` | Migration `049` + client fixes complete; live deploy & concurrent test pending |
| 2 | Browser Storage & Sessions | `VERIFIED — STATIC` | XOR removed, TTL `sessionStorage`, cleanup on logout; live shared-PC test pending |
| 3 | Supabase & PostgreSQL | `VERIFIED — LIVE` (044–048 posture/anon) / `BLOCKED` (full authenticated catalog audit) | Live anon probes `401`; `044`–`048` applied; `049` pending |
| 4 | Registration Closure & Logic | `VERIFIED — STATIC` / `BLOCKED` (live closed-reg attack test) | Hardcoded exemptions removed; server gate + `enforce_registration_open` reviewed |
| 5 | Google Apps Script | `VERIFIED — STATIC` | Default-deny `doGet`, zero URL creds, exact-ID lookup, CRLF synced; v11 deploy pending |
| 6 | Auth & 11-Role RBAC | `BLOCKED` (live JWT matrix) / `VERIFIED — STATIC` | Harness `scripts/verify-staging-rbac.mjs` ready |
| 7 | OWASP / Headers / CSP | `VERIFIED — LIVE` (8/8 Netlify headers) / `VERIFIED — STATIC` (XSS/CSRF/CSV) | `/.env` and `/.git/config` return SPA HTML fallback only |
| 8 | File Upload & Storage | `VERIFIED — STATIC` / `BLOCKED` (live multi-account storage isolation) | Private buckets, magic bytes, signed URLs, `upsert: false`, persistent rate limit |
| 9 | Dependencies & Secrets | `VERIFIED — STATIC` | Prod audit `0`, dev `tar` `1 high`, `dist/` `0` hits, git `6` historical TG hits, APKs legacy `QR_SALT` |
| 10 | Abuse & 500-User Load | `BLOCKED` (live staging burst) | Harnesses `scripts/load-test-500.mjs` & `load-tests/run-staging-mixed.mjs` ready |
| 11 | Monitoring & Backup/Restore | `VERIFIED — LIVE` (Telegram DB webhook wired) / `BLOCKED` (staging restore drill) | `scripts/backup-encrypted.mjs` ready |
| 12 | Final Mandatory Checks | `VERIFIED — STATIC` / `BLOCKED` (live staging suite) | `155/155` tests, `typecheck`, `security:check`, `build` PASS |
