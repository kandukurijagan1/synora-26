# SESSION_SECRET Rotation & Session Invalidation Runbook

**Project:** `SYNORA-26 / CRISPR` (`c:\Users\ADMIN\Downloads\hackathon website`)
**Status:** Ready for owner approval — **NOT YET EXECUTED** on production.
**Reason:** Partial `SESSION_SECRET` was visible in an earlier screenshot. Rotate before event day.

## 1. Legitimate Secret Consumers (Source-Verified)
| Service | Secret Name | Location | Role |
|---|---|---|---|
| Google Apps Script (`Code.gs`) | `SESSION_SECRET` | **Project Settings → Script Properties** | Signs & verifies admin OTP hashes (`Code.gs:3970,4044`) and Apps Script session tokens |
| Supabase Edge Function (`organizer-otp-exchange`) | *(Does NOT store `SESSION_SECRET`)* | Calls Apps Script `verifyadminsession` via `APPS_SCRIPT_URL` | Validates OTP session before checking live `public.organizer_access` and minting a Firebase Custom Token (`role: 'authenticated'` only) |

> **Never** store `SESSION_SECRET` in `.env`, `VITE_*` variables, Edge Function secrets (unnecessary duplicate), GitHub, or the Android APK.

## 2. Coordinated Rotation Sequence (Zero-Secret Exposure)
1. **Generate a new 64-character random secret** locally (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Do **not** paste it in chat or commit it to Git.
2. **Update Google Apps Script:**
   - Open the Apps Script project → **Project Settings → Script Properties** → replace `SESSION_SECRET` with the new value → **Save script properties**.
   - **Deploy → Manage deployments → Edit → New version → Deploy** so the live Web App URL immediately picks up the new property.
3. **Invalidate Active Organizer Sessions:**
   - Rotating `SESSION_SECRET` **immediately invalidates previously issued Apps Script OTP hashes and OTP session tokens** — it does **not** revoke already-minted Google/Firebase organizer sessions.
   - To revoke an existing Google/Firebase organizer session immediately, disable/remove that user's row in **`public.organizer_access`** (and revoke Firebase refresh tokens via Admin SDK if compromised).
4. **No Edge Function Secret Update Needed:**
   - Only `google-apps-script/Code.gs` stores and reads `SESSION_SECRET` (zero Supabase Edge Functions consume it).

## 3. Post-Rotation Verification Tests
1. **Previously valid OTP token rejected:** Confirm a token that was *valid* before rotation returns `HTTP 401` / `{"status":"unauthorized"}` from `verifyadminsession`.
2. **New OTP works:** Request a fresh 6-digit OTP using an authorized organizer email → verify login succeeds → confirm `organizer-otp-exchange` accepts the new session and verifies live `public.organizer_access`.
3. **Unauthorized email rejected:** Confirm a non-organizer participant email does **not** receive a valid organizer session.
4. **Permission revocation test:** Temporarily disable a synthetic organizer row in `public.organizer_access` on staging → verify previously issued sessions lose privileged RPC access immediately.

## 4. Rollback Procedure
- If `verifyadminsession` unexpectedly fails for legitimate organizers due to a copy/paste mismatch, re-enter the newly generated value (not the old leaked secret), redeploy Apps Script, and re-test OTP login immediately.
