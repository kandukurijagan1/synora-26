# RECENT LOGIN FAILURE ROOT CAUSE REPORT

**Date:** 2026-12-28  
**Deployed Commit:** `2aecfd8` (`origin/main` → Netlify `https://synorahackathon.netlify.app`)  
**Status:** **PASS** (resolved at code, CSP, DB migration, and Edge Function level; verified live on `#organizer` and `#team`)

## Exact Commit Chain & Root Causes

| Commit | Symptom | Exact Root Cause | Permanent Fix |
|---|---|---|---|
| `376c5a5` | Blank blue screen on `#team` / `#organizer` | `@supabase/supabase-js` throws when `supabase.auth.getSession()` is accessed while `accessToken` is configured. | Added `wrapThirdPartyAuthProxy()` in `src/services/supabaseClient.ts`. |
| `a54031e` | Organizer Google Sign-In hung on `"Connecting to Google..."` | `noopAuth` lacked `signInWithOAuth` routing to Firebase. | Routed `signInWithOAuth` to `signInWithFirebaseGoogle()`. |
| `7329b74` | `Firebase: Error (auth/internal-error)` | Initial popup failure fallback. | Added fallback handling and later replaced blind `internal-error` redirect loops with actionable error reporting. |
| `372d715` / `f69f022` | CSP errors blocking `apis.google.com` & `identitytoolkit.googleapis.com` | `netlify.toml` and `public/_headers` lacked Firebase Auth domains. | Added Firebase/Google OAuth domains to both files. |
| `04166fe` | Still hitting CSP errors, `session: null` across 23 call sites, non-UUID `support_tickets.user_id`, Edge 401s, `firebase` check constraint error | (1) `index.html` `<meta http-equiv="Content-Security-Policy">` still blocked Firebase (browsers enforce the strictest intersection of HTTP header + `<meta>` tag). (2) `noopAuth` returned `session: null` to 23 call sites. (3) `firebaseAuth.ts` didn't await `auth.authStateReady()` and poisoned failed UIDs permanently. (4) `external_auth_identities` rejected `'firebase'`, `auth_has_role()` skipped `auth_email_is_verified()`, and Migration 038 exposed helpers to `anon`. (5) 4 Edge Functions didn't verify Firebase RS256 JWTs. | Synced CSP across `index.html`, `public/_headers`, `netlify.toml`; bumped `sw.js` to `crispr26-pwa-v6`; built real Firebase-backed `Session` + `onIdTokenChanged` shim; applied Migration `039`; upgraded `verifyAuthJwt.ts` and redeployed all 5 Edge Functions (`firebase-claim-role` v3, `sync-worker` v4, `upload-registration-doc` v27, `send-certificate-email` v33, `admin-comms` v24). |
| `018ebac` | Potential `22P02` error on `support_tickets.user_id` | Non-UUID Firebase UID passed to `uuid` column in `admin-comms`. | Guarded with UUID regex (`null` when non-UUID; RLS matches `reporter_email`). |
| `2aecfd8` | `#team` stuck on login card (`Signed in as: ...`) despite valid Firebase login | `get_team_portal_bootstrap()` returned mapped UUID `identity.uid` (`safe_auth_uid()`), while Firebase `session.user.id` is the 28-char `sub`, causing `supabaseApi.ts` fail-closed `IDENTITY_MISMATCH`. Duplicate mount/`SIGNED_IN` event cleared error UI. | Applied Migration `040` returning `identity.rawSub` (`auth.jwt() ->> 'sub'`); updated `supabaseApi.ts` to check `retRawSub || retUid`; guarded duplicate restore in `TeamPortalView.tsx`; added `Cross-Origin-Opener-Policy: same-origin-allow-popups`. |

## Regression Tests Added
- `tests/firebase-compat.test.mjs` (5 tests covering Migration `039` & `040`, real RS256 Firebase JWKS verification & negative cases, `firebase-claim-role` hardening, all 3 CSP configs + COOP + `sw.js`, and popup cancellation handling).
- Updated `tests/login-burst-optimization.test.mjs` and `tests/security-and-contracts.test.mjs`.
- Result: `npm run typecheck` (`0` errors), `npm test` (**103 / 103 PASS**), `npm run build` (**7.97s**).
