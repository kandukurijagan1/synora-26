# COMPLETE AUTHENTICATION REGRESSION REPORT

**Date:** 2026-12-28  
**Commit:** `2aecfd8` (Firebase Auth + Supabase Third-Party Auth)

| Check | Result | Evidence |
|---|---|---|
| Real Google OAuth login (`#organizer`) | **PASS** | Live screenshot: logged in as `Active: Kandukuri Jagan` (`24` teams, `24` present, `24` eligible). |
| Real Google OAuth login (`#team`) | **PASS** | Live screenshot: loaded `SYN26-9YCX-NR6C` (`rfscdx`, `PS-02`, `Attendance Marked`). |
| Existing session reload persistence | **PASS** | `auth.authStateReady()` in `firebaseAuth.ts` + live Scenario C (`refresh`: `200`, `360 ms`; `reload bootstrap`: `200`, `146 ms`, `rawSubMatch: true`, `teamMatch: true`). |
| First-time onboarding (Scenario A, 25 users) | **PASS** | `25/25` no-claim users → `firebase-claim-role` → token refresh → `get_team_portal_bootstrap` `200` in `4.81 s` (`0` 429s). |
| Idempotent claim bypass | **PASS** | `25/25` returned `{ ok: true, alreadyAssigned: true }` (P50 `70 ms`, P95 `86 ms`). |
| Returning user avoids Supabase Auth `/token` | **PASS** | `supabaseClient.ts` passes Firebase ID token directly via `accessToken` callback; no GoTrue call. |
| Console `Cross-Origin-Opener-Policy` notice | **INFO / NON-BLOCKING** | Originating from Google's `accounts.google.com` COOP header during `@firebase/auth` `signInViaPopup` `window.closed` polling (`firebaseAuth-BZXxrmko.js:1246`). Our origin serves `same-origin-allow-popups`. Eliminating it requires switching to first-party `/__/auth/*` redirect proxy + adding the redirect URI in Google Cloud Console. |
| Mobile browser / Safari ITP / Android APK v1.0.2 | **UNVERIFIED** | Not interactively tested on physical mobile devices in this pass (Android v1.0.2 files held locally). |
| `npm run typecheck` | **PASS** | `0` errors. |
| `npm test` | **PASS** | `103 / 103` passed (`0` failed, `0` skipped). |
| `npm run build` | **PASS** | Built cleanly in `7.97 s`. |
| `npm audit --omit=dev` | **PASS** | `0` vulnerabilities. |
