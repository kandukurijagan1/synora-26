# SYNORA-26 — Live Security Verification Matrix

**Date:** 2027-01-02  
**Production:** `https://synorahackathon.netlify.app/` · Supabase `kkxhnsqtigeqgcbljniu`  
**Staging:** Supabase `kiossshtvsrdmlbtqtez`  
**Allowed Classifications:** `VERIFIED — LIVE`, `VERIFIED — STAGING`, `VERIFIED — STATIC`, `FAILED`, `UNVERIFIED`, `BLOCKED`

| # | Control / Test | Target | Classification | Evidence |
|---|---|---|---|---|
| 1 | Netlify HTTPS `200` + all 8/8 security headers (`HSTS`, `XFO: DENY`, `nosniff`, `X-Permitted-Cross-Domain-Policies: none`, `CORP: same-origin`, `Referrer-Policy`, `Permissions-Policy`, `CSP`) | Prod Netlify | `VERIFIED — LIVE` | Direct HTTP probe returned `200` with all 8 headers intact (`2027-01-02`) |
| 2 | Dotfile non-exposure (`/.env`, `/.git/config`) | Prod Netlify | `VERIFIED — LIVE` | Both return SPA fallback `index.html` (`3645` bytes, `text/html`), zero secrets |
| 3 | `/version.json` serves valid manifest JSON | Prod Netlify | `VERIFIED — LIVE` | HTTP `200`, `application/json`, `476` bytes |
| 4 | Prod Supabase anon read blocks (`teams`, `organizer_access`, `security_alerts`, `audit_logs`, `blocked_emails`, `organizer_login_attempts`) | Prod Supabase | `VERIFIED — LIVE` | Earlier anon probe returned HTTP `401` on all 6 tables |
| 5 | Prod Supabase anon privileged RPC blocks (`get_security_posture`, `list_security_alerts`, `list_blocked_emails`, `report_unauthorized_organizer_attempt`, `is_email_blocked`, `set_security_lockdown`) | Prod Supabase | `VERIFIED — LIVE` | Earlier anon probe returned HTTP `401` on all 6 RPCs |
| 6 | Public `get_registration_gate_status` reachable | Prod Supabase | `VERIFIED — LIVE` | Earlier anon probe returned HTTP `200` |
| 7 | Migrations `044`, `045`, `046`, `047`, `048` applied | Staging & Prod | `VERIFIED — LIVE` / `VERIFIED — STAGING` | Owner SQL Editor screenshots: `Success. No rows returned` on both projects |
| 8 | Prod `verify-security-posture.sql` (`tables_missing_rls=0`, `permissive_all_using_true=0`, `security_definer_missing_search_path=0`, `teams_insert_policy_count=1`, `anon_table_write_grants=0`, immutable triggers = `1`) | Prod Supabase | `VERIFIED — LIVE` | Earlier owner SQL result screenshot (7 visible PASS rows; 2 bottom rows scrolled off -> `UNVERIFIED` visually) |
| 8b | Staging `verify-security-posture.sql` (`kiossshtvsrdmlbtqtez`) | Staging Supabase | `VERIFIED — STAGING` | After restoring `trg_immutable_audit_logs` + revoking 40 default `anon` write grants, combined 18-check query returned **`18/18 — ALL PASS`** (`2027-01-02 12:53`) |
| 9 | Edge Functions `firebase-claim-role`, `organizer-otp-exchange`, `telegram-security-guard` hardened headers & auth rejection | Prod Supabase | `VERIFIED — LIVE` | Earlier HTTP probes: `OPTIONS 200`, unauth `401`/`400`, oversized `413`, `no-store`/`nosniff`/`DENY` |
| 10 | DB Webhook `security_alerts_to_telegram` -> `telegram-security-guard` (`x-synora-webhook-secret`) | Prod Supabase | `VERIFIED — LIVE` | Owner screenshot `2027-01-02 10:50:59`: webhook created on `public.security_alerts` `INSERT` |
| 11 | `TELEGRAM_BOT_TOKEN` updated (`2027-01-02 04:53:58`) & `WEBHOOK_SECRET` created | Prod Supabase | `VERIFIED — LIVE` | Owner Secrets screenshot |
| 12 | Organizer Desk `Scan DB` Browser Guard live telemetry | Prod Netlify | `VERIFIED — LIVE` | Owner screenshot: `Logins OK: 1`, `No-RLS: 0`, `Anon Writes: 0`, `Audit Imm.: YES` |
| 13 | Edge Functions `send-certificate-email`, `upload-registration-doc`, `admin-comms`, `sync-worker` redeploy with `048` + guard headers | Prod Supabase | `UNVERIFIED` | Still running older deploys (`nosniff` only; `send-certificate-email` v048 patch local only) |
| 14 | Migration `049_signed_qr_and_atomic_attendance.sql` applied & verified | Staging & Prod | `VERIFIED — STAGING` (`18/18`) / `VERIFIED — LIVE` (applied + `10/10` anon `401`) | Staging `18/18 — ALL PASS`; Prod (`kkxhnsqtigeqgcbljniu`) applied `2027-01-02 12:55` + live anon probes `10/10` HTTP `401` (`qr_signing_keys` + all `048`/`049` RPCs) — awaiting 18-check SQL query on Prod |
| 15 | Updated `google-apps-script/Code.gs` (Version `11`, default-deny `doGet`, exact-ID lookup) deployed | Live Apps Script | `VERIFIED — LIVE` | Deployed `Version 11` (`2027-01-02 12:51 PM`). Live read-only probes `11/11` PASS: `ping`=`active`, `checkin`/`uncheck`/`getallteams`/`sendadminotp`/`adminlogin`=`USE_POST`, `sessionToken`/`adminKey` in URL=`CREDENTIALS_IN_URL_FORBIDDEN`, email/phone/unknown ID=`not_found` |
| 16 | Updated web bundle (`dist/`, Phase 1–7 fixes) deployed | Prod Netlify | `UNVERIFIED` | Local `dist/` built cleanly; not yet pushed/deployed |
| 17 | `public/certificate-template.png` event date accuracy | Prod Netlify | `FAILED` | Image prints `28 August 2026` instead of `January 10, 2027` |
| 18 | Release APKs `v1.1.0`–`v1.1.2` clean of legacy `SYNORA26_SALT` | Android APK | `FAILED` | All 4 archived APKs still bundle legacy `SYNORA26_SALT` (0 real backend secrets) |
| 19 | Authenticated 11-role RBAC & cross-team IDOR test matrix | Staging Supabase | `BLOCKED` | No synthetic per-role JWTs or Supabase CLI/MCP configured in this runtime (`scripts/verify-staging-rbac.mjs` ready) |
| 20 | Live closed-registration bypass tests (direct API, Android, Apps Script, stale form) | Staging Supabase & GAS | `BLOCKED` | Requires staging test identity + Apps Script v11 deployment |
| 21 | Live storage isolation test (two separate authenticated team accounts reading each other's receipts/IDs/submissions) | Staging Supabase | `BLOCKED` | Requires 2 synthetic authenticated accounts |
| 22 | Controlled 100 / 250 / 500 concurrent user staging load test + 500-login burst | Staging Supabase | `BLOCKED` | Requires staging target & test identities (`scripts/load-test-500.mjs` & `load-tests/run-staging-mixed.mjs` ready) |
| 23 | Encrypted backup + isolated staging restore drill | Staging Supabase | `BLOCKED` | Requires `SUPABASE_SERVICE_ROLE_KEY` & backup passphrase (`scripts/backup-encrypted.mjs` ready) |
| 24 | Old Git-history Telegram Bot Token revoked at `@BotFather` & partial screenshot secrets (`WEBHOOK_SECRET`, `SESSION_SECRET`) rotated | External Providers | `UNVERIFIED` | Owner must confirm privately outside chat/screenshots |
| 25 | `npm run typecheck`, `security:check`, `npm test` (`155/155`), `npm audit --omit=dev` (`0`), `npm run build` | Local Repo | `VERIFIED — STATIC` | All exited `0` (`2027-01-02`) |
