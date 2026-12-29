# SECURITY VERIFICATION REPORT

**Date:** 2026-12-28  
**Commit:** `2aecfd8`

| Control | Verification Result | Status |
|---|---|---|
| Frontend bundle secret scan (`dist/assets/*.js`) | `0` `BEGIN PRIVATE KEY`, `0` `sb_secret_`, `0` `firebase-adminsdk` keys (`service_role` match confirmed inside `@supabase/supabase-js` SDK source text only) | **PASS** |
| `npm audit --omit=dev` | `0` vulnerabilities (`info: 0, low: 0, moderate: 0, high: 0, critical: 0`) | **PASS** |
| Forged Firebase JWT → `firebase-claim-role` & `get_team_portal_bootstrap` | Both rejected with **`HTTP 401`** | **PASS** |
| Privilege escalation attempt (`{ role: 'admin', uid: 'spoofed-uid' }` body to `firebase-claim-role`) | Ignored; UID derived solely from verified JWT `sub`; only `role: 'authenticated'` assigned; existing custom claim `teamTag: 'preserve-me'` preserved | **PASS** |
| Disabled Firebase user → `firebase-claim-role` | Rejected with **`HTTP 403 {"ok":false,"error":"Account is disabled"}`** | **PASS** |
| Explicit CORS allowlist on `firebase-claim-role` | `Origin: https://synorahackathon.netlify.app` echoed; `Origin: https://evil.example` NOT echoed | **PASS** |
| Least-privilege RPC grants (Migration `039`) | Direct `anon` calls to `safe_auth_uid()` and `auth_email_is_verified()` returned **`HTTP 401`**; `auth_has_role()` requires `public.auth_email_is_verified()` | **PASS** |
| `external_auth_identities` CHECK & trigger (Migration `039`) | Allows `'supabase' | 'cognito' | 'firebase'`; labels `https://securetoken.google.com/%` as `'firebase'` | **PASS** |
| `admin-comms` non-UUID `support_tickets.user_id` guard | Non-UUID Firebase UID mapped to `null` (avoids `22P02`); RLS enforces `reporter_email` match | **PASS** |
| Cross-team PS lock / project submit isolation | Both rejected with `"Only the registered Team Leader can ..."` | **PASS** |
| Unregistered, teammate & unchecked-in denials | All 3 returned `ok: false` (`NOT_FOUND`, `TEAMMATE_NOT_ALLOWED`, `CHECKIN_REQUIRED`) | **PASS** |
| CSP & COOP headers (`index.html`, `public/_headers`, `netlify.toml`) | All 3 synced & live on Netlify (`Cross-Origin-Opener-Policy: same-origin-allow-popups`, `object-src 'none'`, `frame-ancestors 'none'` in HTTP header) | **PASS** |
| All 5 Edge Functions verify Firebase RS256 JWKS | `firebase-claim-role` v3, `sync-worker` v4, `upload-registration-doc` v27, `send-certificate-email` v33, `admin-comms` v24 deployed on production | **PASS** |
| 500-user automated browser pentest / CSRF | Unit & RS256 contract tests pass (`103/103`); live multi-browser Playwright suite not re-executed | **UNVERIFIED (live browser)** |
