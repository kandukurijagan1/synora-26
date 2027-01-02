# SYNORA-26 — Final Security Rating Report

**Assessment Date:** 2027-01-02  
**Target:** `https://synorahackathon.netlify.app/` · `github.com/kandukurijagan1/synora-26`  
**Methodology:** Evidence-based scoring across all 12 phases. Unverified or undeployed controls receive partial/zero credit — **no inflated scores, no fabricated live results, no claim of 100% security.**

---

## Before vs. After Evidence-Based Security Rating

| Metric | Rating (out of 10) | Justification |
|---|---|---|
| **Baseline (Pre-Audit Estimate)** | **7.2 / 10** | Strong Supabase RLS/044–047 foundations, but client fake QR/PII payloads, optimistic undo, XOR `localStorage`, state-changing/token GETs in Apps Script, public enumeration, hardcoded duplicate exemptions, historical bot token in git, un-redeployed Edge Functions. |
| **Current LIVE Production (Unchanged Deploy)** | **7.6 / 10** | Gains live credit for Migrations `044`–`048`, live `8/8` Netlify headers, live `firebase-claim-role`/`organizer-otp-exchange`/`telegram-security-guard`, DB webhook `security_alerts_to_telegram`, and rotated `TELEGRAM_BOT_TOKEN`. **Capped below 9/10** because Phase 1–5 fixes are NOT yet deployed live, 4 Edge Functions run older deploys, `certificate-template.png` has the wrong date, archived APKs contain `SYNORA26_SALT`, and live authenticated RBAC/500-user/restore tests remain `BLOCKED`. |
| **Current Local Hardened Codebase (Repo Ready)** | **8.4 / 10** | All high/medium static vulnerabilities discovered in Phases 1–9 are fixed and verified locally (`typecheck` 0, `security:check` PASS, `155/155` tests PASS, `dist/` 0 secrets/sourcemaps, `npm audit --omit=dev` 0 vulns). Held below 9/10 purely because live deployment and authenticated runtime proof are missing. |
| **Projected Rating After Full Deploy + Live Staging Proof** | **9.1 – 9.3 / 10** | Achievable once Migration `049`, Apps Script v11, 4 Edge Functions, web build, APK `v1.1.3+`, certificate PNG replacement, secret rotations/revocations, and live staging RBAC/closure/QR/storage/500-VU/restore tests all pass with evidence. |

---

## Category Score Breakdown

| Security Domain | Live Prod Now | Local Repo Now | Key Status |
|---|---|---|---|
| QR & Attendance Integrity | 5.5 / 10 | 9.0 / 10 | `VERIFIED — STATIC` (049 + atomic RPCs ready; deploy pending) |
| Browser Storage & Session Hygiene | 6.5 / 10 | 8.8 / 10 | `VERIFIED — STATIC` (XOR removed, TTL `sessionStorage`) |
| Supabase / PostgreSQL RLS & Triggers | 8.8 / 10 | 9.0 / 10 | `VERIFIED — LIVE` (`044`–`048` + anon `401`) / `BLOCKED` (auth'd matrix) |
| Registration Closure & Business Logic | 7.5 / 10 | 8.8 / 10 | `VERIFIED — STATIC` (exemptions removed; live attack test `BLOCKED`) |
| Google Apps Script Security | 5.8 / 10 | 8.8 / 10 | `VERIFIED — STATIC` (default-deny `doGet`, exact-ID; v11 pending) |
| Authentication & 11-Role RBAC | 7.5 / 10 | 8.2 / 10 | `BLOCKED` (synthetic JWT staging suite not yet run) |
| OWASP / Headers / CSP | 9.0 / 10 | 9.2 / 10 | `VERIFIED — LIVE` (`8/8` Netlify headers, dotfile safe) |
| File Upload & Storage Isolation | 8.0 / 10 | 8.5 / 10 | `VERIFIED — STATIC` / `BLOCKED` (2-account live isolation test) |
| Dependencies & Secrets Hygiene | 7.5 / 10 | 8.2 / 10 | `VERIFIED — STATIC` (prod audit `0`, dev `tar` `1 high`, git `6` legacy hits, APKs `QR_SALT`) |
| Abuse Prevention & 500-User Scale | 7.0 / 10 | 7.8 / 10 | `BLOCKED` (live 100/250/500 staging load test pending) |
| Monitoring, Alerts & Disaster Recovery | 8.2 / 10 | 8.4 / 10 | `VERIFIED — LIVE` (Telegram webhook wired) / `BLOCKED` (restore drill) |

---

## Remaining Risks & Blockers
1. **Un-deployed Local Security Fixes** (`UNVERIFIED`): Migration `049`, `Code.gs` Version `11`, `send-certificate-email` + 3 Edge Functions, updated Netlify web build, and rebuilt Android APK `v1.1.3+`.
2. **External Secret Hygiene** (`UNVERIFIED`): Confirm old Git-history Telegram Bot Token is revoked in `@BotFather`; privately rotate `WEBHOOK_SECRET` and `SESSION_SECRET` (partial values appeared in earlier screenshots).
3. **Certificate Template Date Defect** (`FAILED`): `public/certificate-template.png` prints `28 August 2026` instead of `January 10, 2027`.
4. **Live Authenticated Testing Gap** (`BLOCKED`): This runtime lacks Supabase MCP, `supabase` CLI, `psql`, and synthetic role JWTs — so 11-role RBAC, cross-team IDOR, QR forgery, storage isolation, closed-reg bypass, 500-user load, and staging restore tests must be run by the project owner using the provided scripts (`scripts/verify-staging-rbac.mjs`, `scripts/load-test-500.mjs`, `scripts/backup-encrypted.mjs`).
5. **Dev-Only Dependency Advisory** (`tar@7.5.24`): Tracked under `@capacitor/cli@7.6.11` (`npm audit --omit=dev` = `0`); upgrade Capacitor to v9 post-event to avoid breaking native Android plugins right before the hackathon.

---

## Production-Readiness Verdict

> **CONDITIONAL GO — NOT YET 9+/10.**  
> **Codebase status:** Hardened and verified statically (`155/155` tests, `typecheck`, `security:check`, `build`, `dist/` clean, prod audit `0`).  
> **Live verdict:** **Complete [`PRODUCTION_DEPLOYMENT_CHECKLIST.md`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/PRODUCTION_DEPLOYMENT_CHECKLIST.md)** (staging first: Migration `049` -> Apps Script v11 -> 4 Edge Functions -> Netlify deploy -> APK `v1.1.3+` -> certificate PNG fix -> secret rotations -> run `verify-staging-rbac.mjs`, `load-test-500.mjs`, and `backup-encrypted.mjs` restore drill). Once those checks return real passing evidence, the target **9+/10** production security posture is achieved.
