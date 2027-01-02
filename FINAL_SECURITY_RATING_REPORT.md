# SYNORA-26 — Final Security Rating Report

**Assessment Date:** 2027-01-02  
**Target:** `https://synorahackathon.netlify.app/` · `github.com/kandukurijagan1/synora-26`  
**Methodology:** Evidence-based scoring across all 12 phases. Unverified or undeployed controls receive partial/zero credit — **no inflated scores, no fabricated live results, no claim of 100% security.**

---

## Before vs. After Evidence-Based Security Rating

| Metric | Rating (out of 10) | Justification |
|---|---|---|
| **Baseline (Pre-Audit Estimate)** | **7.2 / 10** | Strong Supabase RLS/044–047 foundations, but client fake QR/PII payloads, optimistic undo, XOR `localStorage`, state-changing/token GETs in Apps Script, public enumeration, hardcoded duplicate exemptions, historical bot token in git, un-redeployed Edge Functions. |
| **Current LIVE Production (Post-`807e1bf`, `049`, v11, 7/7 Edge Functions, APK `v1.1.3`)** | **8.8 / 10** | Live credit for Netlify `807e1bf`, Apps Script **Version 11** (`11/11` probes PASS), Migrations `044`–`049` (staging `18/18`, prod `17/17` + `10/10` anon `401` + live `047` auto-block), **all `7/7` Edge Functions**, and signed Android APK **`v1.1.3` (`versionCode=7`)** (`66` entries, `0` hits, cert matches `assetlinks.json`). **Held at `8.8 / 10`** until certificate PNG date fix, secret rotations/`@BotFather` revocation, and authenticated staging RBAC/load/restore drills complete (plus GitHub Release upload of `crispr26.apk`). |
| **Local Hardened Codebase** | **8.8 / 10** | `typecheck` 0, `security:check` PASS, `155/155` tests PASS, `dist/` & APK `v1.1.3` `0` hits/sourcemaps, `npm audit --omit=dev` 0 vulns. |
| **Projected Rating After Remaining 3 Items** | **9.2 – 9.4 / 10** | Achievable once `certificate-template.png` date fix, secret rotations (`@BotFather`, `WEBHOOK_SECRET`, `SESSION_SECRET`), and live staging RBAC/closure/QR/storage/500-VU/restore tests pass with evidence. |

---

## Category Score Breakdown

| Security Domain | Live Prod Now | Local Repo Now | Key Status |
|---|---|---|---|
| QR & Attendance Integrity | 8.5 / 10 | 9.0 / 10 | `VERIFIED — LIVE` (`049` + `807e1bf` deployed, anon `401`, staging HMAC `18/18`; live forgery test pending) |
| Browser Storage & Session Hygiene | 8.8 / 10 | 8.8 / 10 | `VERIFIED — LIVE` (`807e1bf` live: zero XOR, TTL `sessionStorage`) |
| Supabase / PostgreSQL RLS & Triggers | 9.0 / 10 | 9.0 / 10 | `VERIFIED — LIVE` (`044`–`049` + anon `401` + `047` auto-block live; auth'd matrix `BLOCKED`) |
| Registration Closure & Business Logic | 8.5 / 10 | 8.8 / 10 | `VERIFIED — LIVE` (`807e1bf` + Apps Script v11 live; closed-reg attack test `BLOCKED`) |
| Google Apps Script Security | 8.8 / 10 | 8.8 / 10 | `VERIFIED — LIVE` (Version `11`, `11/11` read-only GET probes PASS) |
| Authentication & 11-Role RBAC | 8.0 / 10 | 8.2 / 10 | `BLOCKED` (synthetic JWT staging suite not yet run) |
| OWASP / Headers / CSP | 9.3 / 10 | 9.3 / 10 | `VERIFIED — LIVE` (`8/8` Netlify + **`7/7` Edge Functions** all guard headers live) |
| File Upload & Storage Isolation | 8.4 / 10 | 8.5 / 10 | `VERIFIED — LIVE` (`upload-registration-doc` live) / `BLOCKED` (2-account isolation test) |
| Dependencies & Secrets Hygiene | 8.2 / 10 | 8.4 / 10 | `VERIFIED — STATIC` (prod audit `0`, APK `v1.1.3` `0` hits, dev `tar` `1 high`, git `6` legacy hits) |
| Abuse Prevention & 500-User Scale | 7.5 / 10 | 7.8 / 10 | `BLOCKED` (live 100/250/500 staging load test pending) |
| Monitoring, Alerts & Disaster Recovery | 8.6 / 10 | 8.6 / 10 | `VERIFIED — LIVE` (Telegram webhook + `047` auto-block live) / `BLOCKED` (restore drill) |

---

## Remaining Risks & Blockers (Only 3 Left to Reach 9.2–9.4 / 10)
1. **External Secret Hygiene** (`UNVERIFIED`): Confirm old Git-history Telegram Bot Token is revoked in `@BotFather`; privately rotate `WEBHOOK_SECRET` (update `security_alerts_to_telegram` header) and `SESSION_SECRET`.
2. **Certificate Template Date Defect** (`FAILED`): `public/certificate-template.png` prints `28 August 2026` instead of `January 10, 2027`.
3. **Live Authenticated Testing Gap** (`BLOCKED`): Run `scripts/verify-staging-rbac.mjs` (11-role RBAC + QR forgery + storage isolation + closed-reg bypass), `scripts/load-test-500.mjs` (100/250/500 VUs), and `scripts/backup-encrypted.mjs` restore drill on staging (`kiossshtvsrdmlbtqtez`).
4. *(Release distribution)* Upload `release/crispr26.apk` (`v1.1.3`, `versionCode=7`) to GitHub Releases (`latest`, asset name `crispr26.apk`) so the in-app updater SHA-256 matches `public/version.json`.
5. *(Low / Dev-only)* `tar@7.5.24` inside `@capacitor/cli@7.6.11` (`npm audit --omit=dev` = `0`); upgrade Capacitor to v9 post-event.

---

## Production-Readiness Verdict

> **CONDITIONAL GO — NOT YET 9+/10.**  
> **Codebase status:** Hardened and verified statically (`155/155` tests, `typecheck`, `security:check`, `build`, `dist/` clean, prod audit `0`).  
> **Live verdict:** **Complete [`PRODUCTION_DEPLOYMENT_CHECKLIST.md`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/PRODUCTION_DEPLOYMENT_CHECKLIST.md)** (staging first: Migration `049` -> Apps Script v11 -> 4 Edge Functions -> Netlify deploy -> APK `v1.1.3+` -> certificate PNG fix -> secret rotations -> run `verify-staging-rbac.mjs`, `load-test-500.mjs`, and `backup-encrypted.mjs` restore drill). Once those checks return real passing evidence, the target **9+/10** production security posture is achieved.
