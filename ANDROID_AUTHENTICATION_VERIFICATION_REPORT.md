# CRISPR '26 — Android Authentication Verification Report

**Date:** 2026-12-29  
**Auth Stack:** Firebase Authentication (`synora-26-c826f`, Spark) + Supabase Third-Party Auth (`kkxhnsqtigeqgcbljniu` prod / `kiossshtvsrdmlbtqtez` staging) + `firebase-claim-role` Edge Function  
**Android Launcher:** `CrisprTwaActivity` (Verified Trusted Web Activity on `https://synorahackathon.netlify.app/?app=1`)

---

## Why Trusted Web Activity Fixes Embedded-Browser Restrictions

- **Google OAuth Policy:** Google blocks embedded Android WebView OAuth requests (`403 disallowed_useragent`).
- **TWA Solution:** `CrisprTwaActivity` executes inside the user's real **Google Chrome** engine (same origin, cookies, `localStorage`, `IndexedDB`, and Web Crypto API).
  - External Google Sign-In (`accounts.google.com` / `synora-26-c826f.firebaseapp.com`) keeps proper browser origin security indicators — untrusted/external origins are **never** concealed.
  - No `disallowed_useragent` block, no fragile WebView popup hacks, and full compatibility with existing `src/services/firebaseAuth.ts`!
- **Fallback Safety:** `MainActivity.java` retains the `com.simats.crispr26://auth/callback` intent filter + single-use PKCE replay guard (`if (code === lastHandledCode) return;`) in `src/utils/nativeApp.ts`. Also, `npx cap sync android` refreshed stale `android/app/src/main/assets/public/index.html` with the full Firebase CSP.

---

## Security & Authentication Verification Matrix

| Check | Status | Evidence |
|---|---|---|
| Firebase Google Sign-In configuration & CSP | **PASS (Web/Local)** | Synced across `index.html`, `public/_headers`, `netlify.toml`, and `android/app/src/main/assets/public/index.html` |
| Pre-event onboarding (`#onboard`) independent of Team Portal | **PASS (Staging)** | Migration `041` + `firebase-claim-role` v5 tested live with `team_portal_enabled = false` & `checked_in = false` (`ok: true, status: 'completed'`) |
| Server-side `role: 'authenticated'` claim assignment | **PASS (Staging)** | `firebase-claim-role` v5 verifies RS256 signature/iss/aud/exp/email_verified, preserves existing claims, rejects forged JWT (`401`), records telemetry best-effort |
| Token refresh (`securetoken.googleapis.com/v1/token`) | **PASS (Staging 60.11 min)** | **`501 / 501` (`100.00%`, `P50 = 306 ms`, `P95 = 589 ms`)** across 500 teams + 1 organizer |
| Supabase Third-Party Auth & `rawSub` identity mapping | **PASS (Staging)** | Migration `040` + `0` identity mismatches across `22,140` sustained checks |
| Correct individual Team Portal & cross-team denial | **PASS (Staging)** | Teammate → `TEAMMATE_NOT_ALLOWED`, unregistered → `NOT_FOUND`, cross-team lock/submit rejected, anon → `401` |
| Presentation-only `appContext.ts` isolation | **PASS (Code/Tests)** | `tests/twa-app-shell.test.mjs` verifies `appContext` strictly controls UI chrome, never auth/RLS/roles |
| Session persistence, logout, account switching, restart on **physical Android TWA** | **UNVERIFIED** | Requires physical Android device after `assetlinks.json` is deployed |
| External OAuth return & device back-button during Google Sign-In on **physical Android TWA** | **UNVERIFIED** | Requires physical Android device test (Chrome Custom Tab popup/redirect + hardware back button) |
| Digital Asset Links verification in Chrome | **PASS (Local Dist) / UNVERIFIED (Live)** | `dist/.well-known/assetlinks.json` matches release cert SHA-256 `D9:56:BF:5E:F4:81:1D:E1:19:C6:2F:C9:DE:E4:77:37:71:39:F6:6D:8D:9C:26:78:2F:BC:E9:44:3E:B7:83:61`; live check awaits approval to deploy to Netlify |

---

## Automated Regression Checks
- `npm run typecheck`: **PASS** (`0` errors)
- `npm test`: **PASS** (`110 / 110`)
- `npm run build`: **PASS** (`26.85 s`)
- `apksigner.bat verify --print-certs release/crispr26-v1.1.0.apk`: **PASS** (`d956bf5ef4811de119c62fc9dee477377139f66d8d9c26782fbce9443eb78361`)
- `aapt2.exe dump badging`: **PASS** (`com.simats.crispr26`, `versionCode='4'`, `versionName='1.1.0'`, launchable `com.simats.crispr26.CrisprTwaActivity`, `CAMERA` & `REQUEST_INSTALL_PACKAGES` present)
