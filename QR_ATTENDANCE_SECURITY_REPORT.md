# SYNORA-26 — QR Code & Attendance Security Report

**Date:** 2027-01-02  
**Migration:** [`049_signed_qr_and_atomic_attendance.sql`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/migrations/049_signed_qr_and_atomic_attendance.sql) · Rollback: [`049_rollback.sql`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/rollbacks/049_rollback.sql)

---

## Before vs. After Architecture

| Property | Before (Legacy) | After (Hardened Repo — Pending Live Deploy) | Status |
|---|---|---|---|
| Signing algorithm | Client-side non-cryptographic hash (`SYNORA26_SALT`) | Server-only **HMAC-SHA256** (256-bit CSPRNG key in `public.qr_signing_keys`) | `VERIFIED — STATIC` |
| Private key exposure | Salt bundled in web JS & 4 APKs | **Never** leaves PostgreSQL (`REVOKE ALL FROM public, anon, authenticated`) | `VERIFIED — STATIC` |
| QR payload contents | Full JSON containing `email`, `phone`, `txn`, `fee`, `mDetails` | **Zero PII:** `SYN26Q3.<TEAM_ID>.<EPOCH>.<KEY_ID>.<SIG_HEX_32>` | `VERIFIED — STATIC` |
| Offline forged JSON ingestion | `reconstructTicketFromQr()` inserted arbitrary forged JSON into cache | Always returns `null`; rejected outright | `VERIFIED — STATIC` |
| Duplicate / concurrent scan protection | Client check + non-atomic UPDATE | Row-locked `FOR UPDATE` inside `record_attendance_atomic()` (preserves original `checkin_time` & `verified_by`) | `VERIFIED — STATIC` |
| Failed undo (`unmarkAttendance`) behavior | Optimistic `localStorage` write + `.catch(() => {})`, returned `success: true` | Awaits `unmark_attendance_atomic()`; returns `success: false` & plays warning tone if rejected | `VERIFIED — STATIC` |
| Offline failure handling (`setCheckinInSupabase`) | Queued 401/403/42501 errors into offline queue & returned `ok: true` when offline | `isAuthOrPolicyError()` fails closed; offline returns `ok: false, queued: true` ("NOT confirmed yet") | `VERIFIED — STATIC` |
| Revocation & soft-delete check | None | `teams.qr_revoked_at`, `revoke_team_qr_pass()`, rejects `deleted_at IS NOT NULL` | `VERIFIED — STATIC` |
| Tamper alerting | None | Logs `security_alerts` (`severity: 'high'`, `category: 'forged_qr_pass'`) on bad signature | `VERIFIED — STATIC` |
| Legacy pass migration | N/A | Bare `SYN26-XXXX-XXXX` accepted when `p_require_signature = false` (tagged `legacy_team_id`) | `VERIFIED — STATIC` |
| Downloadable PDF badge PII | Printed plaintext `leaderEmail` & `leaderPhone` | Masks both via `maskEmail()` / `maskPhone()` | `VERIFIED — STATIC` |

## Remaining Risks & Required Actions
1. **Apply Migration `049`** to staging `kiossshtvsrdmlbtqtez` first, verify `issue_signed_qr_pass`, `verify_signed_qr_pass`, forgery rejection, and `record_attendance_atomic` double-scan serialization, then apply to production `kkxhnsqtigeqgcbljniu` (`UNVERIFIED`).
2. **Deploy updated frontend** so `DigitalPassView.tsx` stops generating legacy QR formats and `OrganizerPortal.tsx` uses atomic RPCs (`UNVERIFIED`).
3. **Rebuild Android APK (`v1.1.3+`)** so shipped APKs no longer contain the legacy `SYNORA26_SALT` string (`FAILED` on archived `v1.1.0`–`v1.1.2`).
4. **Live Forgery, Revocation & Concurrent Scan Test (`BLOCKED`)**: Execute forged/modified `SYN26Q3.*` payload, revoked pass, soft-deleted team, and 2-desk simultaneous scan tests on staging after applying Migration `049`.
5. **Post-migration cutover**: Once all participants refresh their Digital Pass (or event-day printed passes are reissued), flip `p_require_signature = true` on scanners if legacy bare IDs should be disallowed.
