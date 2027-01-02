# SYNORA-26 — Production Deployment Checklist

**Date:** 2027-01-02  
**Do NOT execute production steps until staging verification passes and owner approves.**

---

## Pre-Deployment Checklist (Critical Secrets & Assets)
- [ ] **Revoke old Telegram Bot Token** flagged in Git history (`0e49567d`, `7bdf344d`, `fff6c67b`, `1ff82c99`, `fe70b975`) via `@BotFather` (confirm current Supabase secret matches new revoked-free token).
- [ ] **Rotate `WEBHOOK_SECRET`** privately (partial value appeared in earlier `10:48` screenshot) and update header `x-synora-webhook-secret` on DB webhook `security_alerts_to_telegram`.
- [ ] **Rotate `SESSION_SECRET`** privately in Apps Script Properties per `docs/SESSION_SECRET_ROTATION.md` (partial value appeared in earlier screenshot). Confirm whether staging and production share the same Apps Script deployment.
- [ ] **Confirm `UNLIMITED_TEST_EMAILS` is empty/deleted** in production Apps Script Properties, and confirm `REQUIRE_SUPABASE_JWT_ON_REGISTER = true` if desired.
- [ ] **Replace `public/certificate-template.png`** (`627,952` bytes) with official artwork stating **`January 10, 2027`** (current image prints **`28 August 2026`**).

## Stage 1: Staging Verification (`kiossshtvsrdmlbtqtez`)
- [ ] Apply [`supabase/migrations/049_signed_qr_and_atomic_attendance.sql`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/migrations/049_signed_qr_and_atomic_attendance.sql) in staging SQL Editor.
- [ ] Re-run `scripts/verify-security-posture.sql` on staging and verify **every** row is `PASS`.
- [ ] Confirm `issue_signed_qr_pass`, forged `SYN26Q3.*` rejection (`security_alerts` logged), `revoke_team_qr_pass`, `record_attendance_atomic` double-scan serialization, and `unmark_attendance_atomic` denial for non-staff.
- [ ] Execute [`scripts/verify-staging-rbac.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/verify-staging-rbac.mjs) with all synthetic role JWTs — verify `failed: 0`.
- [ ] Execute closed-registration bypass tests (direct API, Apps Script, stale tab, Android) on staging.
- [ ] Execute storage isolation test using 2 separate synthetic participant accounts (`receipts` & `submissions`).
- [ ] Run [`scripts/load-test-500.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/load-test-500.mjs) (`100`, `250`, `500` VUs + `500`-login burst) and record actual latencies/error rates.
- [ ] Run encrypted backup export + isolated staging restore drill (`scripts/backup-encrypted.mjs`).

## Stage 2: Production Rollout (`kkxhnsqtigeqgcbljniu` & Netlify)
- [ ] Take a fresh encrypted backup BEFORE running production DDL (`scripts/backup-encrypted.mjs export`).
- [ ] Apply `supabase/migrations/049_signed_qr_and_atomic_attendance.sql` on production SQL Editor; run `scripts/verify-security-posture.sql`.
- [ ] Redeploy remaining **4 Edge Functions** (keeping `../_shared/securityGuard.ts` + `../_shared/verifyAuthJwt.ts` alongside `index.ts`):
  - `send-certificate-email` (adds Migration `048` soft-delete, lockdown, rate limit, `ext_paid` rules)
  - `upload-registration-doc`
  - `admin-comms`
  - `sync-worker`
- [ ] Paste updated [`google-apps-script/Code.gs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/google-apps-script/Code.gs) into Apps Script Editor and deploy **Version `11`** (same deployment ID — **verify GET `?action=checkin` returns `USE_POST` and GET `?action=ping&sessionToken=x` returns `CREDENTIALS_IN_URL_FORBIDDEN`**).
- [ ] Commit & push approved changes to `origin/main` -> confirm Netlify build succeeds and CI workflow passes.
- [ ] Verify live `https://synorahackathon.netlify.app/` serves 8/8 security headers, new Digital Pass generates `SYN26Q3.*` QR (no PII), Organizer Desk rejects forged QR and failed undo, and no `localStorage` `SYN_ENC_` keys are written.
- [ ] Rebuild & publish signed Android APK **`v1.1.3+`** (`com.simats.crispr26`, same keystore) so archived APKs' `SYNORA26_SALT` is superseded.

## Stage 3: Post-Deploy Smoke Checks (Non-Destructive)
- [ ] Run read-only anon probes against prod (`teams`, `organizer_access`, `security_alerts`, `audit_logs`, `qr_signing_keys`, `issue_signed_qr_pass`, `record_attendance_atomic` -> all `401`).
- [ ] Verify `Ping Telegram` delivers an alert via `security_alerts_to_telegram` webhook.
- [ ] Spot-check Team Portal Google login, Digital Pass load, and Organizer Desk `Scan DB`.
- [ ] Save final evidence to `LIVE_SECURITY_VERIFICATION_MATRIX.md` and `FINAL_SECURITY_RATING_REPORT.md`.
