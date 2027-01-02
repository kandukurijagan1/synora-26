# SYNORA-26 — Security Fix Changelog

**Date:** 2027-01-02  
**Status:** Local working tree (NOT yet committed, pushed, or deployed — awaiting owner approval).

---

## Previously Pushed Hardening Baselines (Reference)
- **`26b1f13`**: 7-layer Security Guard across `supabase/functions/_shared/securityGuard.ts`, all 7 Edge Functions, `src/utils/securityGuard.ts`, `Hero.tsx` (removed sole `innerHTML`), `scripts/security-guard-check.mjs`.
- **`53fe23c`**: Main Browser Security Guard (`src/utils/browserSecurityGuard.ts`), Migration `046` (tamper guards + `get_security_posture()`), Migration `047` (`blocked_emails`, `organizer_login_attempts`, auto-block at 3/10m, private admin Telegram alert), `Code.gs` OTP limiter (`2/60s`, `>5/15m -> otp_locked 900s`), `netlify.toml` headers, CI workflow.
- **Uncommitted Certificate & PS Lock Batch (`048`)**: Already applied live on staging & prod (`048_certificate_security_and_external_rule.sql`), `telegram-security-guard` CORS patch deployed live, `send-certificate-email/index.ts`, `CertificateHub.tsx`, `TeamPortalView.tsx`, `platformService.ts`, `certificateGenerator.ts`.

---

## New Changes Implemented in This Session (Phase 1–12 Hardening)

| File | Change Summary | Vulnerability Addressed | Verification |
|---|---|---|---|
| `supabase/migrations/049_signed_qr_and_atomic_attendance.sql` | Added `teams.qr_revoked_at` + `protect_qr_revoked_at` trigger, RLS-locked `public.qr_signing_keys` (CSPRNG 256-bit key, revoked from clients), `qr_constant_time_eq`, `qr_compute_signature`, `issue_signed_qr_pass`, `revoke_team_qr_pass`, `verify_signed_qr_pass`, `record_attendance_atomic`, `unmark_attendance_atomic`, `bulk_set_attendance_atomic` (50-row cap, `FOR UPDATE`, JWT-derived actor, lockdown & soft-delete enforcement, audit logs). Fixed `pg_catalog.coalesce` -> `coalesce`. | F-01, F-02 | `VERIFIED — STATIC` |
| `supabase/rollbacks/049_rollback.sql` | Non-destructive rollback script for Migration `049`. | Phase 12 / Rollback safety | `VERIFIED — STATIC` |
| `src/services/supabaseApi.ts` | Added `issueSignedQrPassInSupabase`, `recordAttendanceAtomicInSupabase`, `unmarkAttendanceAtomicInSupabase`; updated `bulkSetTeamCheckinInSupabase` to call `bulk_set_attendance_atomic` (<=50 batch); added `isAuthOrPolicyError()` so `setCheckinInSupabase()` fails closed on 401/403/42501/lockdown/signature errors instead of queuing offline. | F-01, F-02 | `VERIFIED — STATIC` |
| `src/services/api.ts` | Removed `STORAGE_CIPHER_SALT`, `encryptPayload`, `decryptPayload`, `SYN_ENC_`; switched roster/pass caches to TTL-bound `sessionStorage` (`15m`/`30m`) with sensitive-field stripping & legacy `localStorage` purge; added `clearSensitiveCaches()` and `isSignedQrV3Payload()`; neutralized `generateSecurityFingerprint()`, stripped PII from `generateSelfContainedQrPayload()`, disabled `reconstructTicketFromQr()` (returns `null`); made `markAttendance`/`unmarkAttendance` strictly backend-authoritative; removed hardcoded `kandukurijagan99` duplicate exemptions; moved `syncWithGoogleSheet` and `getAdminStats` credentials from GET query string to POST body. | F-01, F-02, F-03, F-04, F-06 | `VERIFIED — STATIC` |
| `src/components/home/RegistrationSection.tsx` | Removed all 4 hardcoded `kandukurijagan99@gmail.com` duplicate-check exemptions (`isLeaderWhitelisted`, `isWhitelisted`). | F-06 | `VERIFIED — STATIC` |
| `src/components/organizer/OrganizerPortal.tsx` | Removed `reconstructTicketFromQr` import/usage; passes raw `SYN26Q3.*` token straight to server verification (even if already checked in, so forged QR triggers alert); checks `res.success` on `markAttendance` / `unmarkAttendance` before updating UI and plays `soundFX.playWarning()` on rejection. | F-01, F-02 | `VERIFIED — STATIC` |
| `src/components/pass/DigitalPassView.tsx` | Calls `issueSignedQrPassInSupabase()` to render server-signed PII-free QR pass (falls back to bare `teamId`, never PII JSON); masks `leaderEmail`/`leaderPhone` in downloadable PDF badge; updated QR prose label. | F-01 | `VERIFIED — STATIC` |
| `src/utils/security.ts` | Updated `terminateSession()` to clear new `sessionStorage` keys (`synora_tickets_cache_v2`, `synora_last_registered_team_v2`, `synora_attendance_teams_v6`) and legacy `localStorage` keys (`synora_team_passwords_v1`, etc.). | F-03 | `VERIFIED — STATIC` |
| `google-apps-script/Code.gs` | Added strict default-deny `PUBLIC_GET_ACTIONS` allowlist on `doGet` (all other actions return `USE_POST`); rejected any GET with `sessionToken`/`authToken`/`adminKey`/`passcode`/`key`/`token` (`CREDENTIALS_IN_URL_FORBIDDEN`); added `findTicketByExactTeamId_()` blocking email/phone/name/cell enumeration on public lookups; added `getticket` to `doPost` for staff; gated `UNLIMITED_TEST_EMAILS` behind `isVerifiedAdmin`; changed `XFrameOptionsMode.ALLOWALL` to `DEFAULT`; updated pass URLs to `synorahackathon.netlify.app`. | F-04, F-05, F-06 | `VERIFIED — STATIC` |
| `src/data/appsScriptSource.ts` | Re-synced verbatim from `google-apps-script/Code.gs` with consistent CRLF line endings (`230,767` chars, `0` LF-only). | F-04, Phase 5 | `VERIFIED — STATIC` |
| `public/_headers` | Added `X-Permitted-Cross-Domain-Policies: none` and `Cross-Origin-Resource-Policy: same-origin` (with `cross-origin` overrides on static assets/manifests) matching `netlify.toml`. | F-10 | `VERIFIED — STATIC` |
| `tests/phase1-to-5-hardening.test.mjs` | Added 9 new regression tests covering Migration `049`, zero-XOR storage, QR PII stripping, authoritative undo, exemption removal, Apps Script default-deny `doGet` + CRLF parity, `_headers` parity, and HMAC-SHA256 tamper rejection. | Phase 12 | `VERIFIED — STATIC` |
| `tests/security-and-contracts.test.mjs` | Updated line 684 regex to match hardened `if (!wasAlreadyCheckedIn \|\| isSignedV3) {`. | Regression sync | `VERIFIED — STATIC` |
| `scripts/verify-staging-rbac.mjs` | Executable non-destructive staging RBAC/IDOR/QR-forgery test harness covering anon + 9 non-admin roles + admin checks (refuses production unless `--allow-prod-readonly`). | Phase 6, 12 | `VERIFIED — STATIC` |

---

## Checks Executed After Changes
- `npm run typecheck`: Exit `0`
- `npm run security:check`: PASSED (`143` files, `77` frontend files, `7` Edge Functions, `netlify.toml`, `7` migrations `043+`)
- `npm test`: **`155/155` PASS, `0` FAIL**
- `npm audit --omit=dev`: **`0` vulnerabilities**
- `npm audit` (incl. dev): `1` high (`tar@7.5.24` via dev-only `@capacitor/cli@7.6.11`)
- `npm run build`: Built cleanly in `11.82s` (`46` files in `dist/`, `0` sourcemaps, `0` secret hits)
