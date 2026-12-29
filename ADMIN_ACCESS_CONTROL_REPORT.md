# ADMIN_ACCESS_CONTROL_REPORT — SYNORA-26 / CRISPR '26

**Audit Date:** 2026-12-29  
**Production Database:** `kkxhnsqtigeqgcbljniu` (read-only inspected)  
**Staging Database:** `kiossshtvsrdmlbtqtez` (active tests executed & cleaned up)

---

## 1. Authoritative Role Directory (`public.organizer_access`)

Production `public.organizer_access` currently holds **4 rows**:

| Email | DB Role | Notes |
|---|---|---|
| `kandukurijagan99@gmail.com` | `admin` | Primary Chief Organizer |
| `endukuniku35@gmail.com` | `admin` | Chief Organizer |
| `192411179.simats@saveetha.com` | `coordinator` | Event Coordinator |
| `kandukurijagan7@gmail.com` | `judge` | Faculty Judge |

> All RLS policies and Edge Functions query this live table. Changing `localStorage`, URL hashes (`#organizer`), or Firebase custom claims does **not** alter database access.

---

## 2. Role Resolution & Verification Chain

1. **Identity Provider:** Firebase Auth (`synora-26-c826f`) signs RS256 ID tokens (`iss: https://securetoken.google.com/synora-26-c826f`, `aud: synora-26-c826f`).
2. **Custom Claim (`firebase-claim-role`):** Assigns **exclusively** `{ role: "authenticated" }`. Target UID comes strictly from verified JWT `sub` (request body is never read). Disabled or unverified accounts return `403`.
3. **PostgreSQL Helper Functions:**
   - `public.safe_auth_uid()` (`SECURITY DEFINER`, `search_path = ""`): resolves UUID or deterministic UUIDv4-formatted hash of `iss || ':' || sub`.
   - `public.auth_email_is_verified()` (`SECURITY DEFINER`, `search_path = ""`): requires `safe_auth_uid() IS NOT NULL` AND `email_verified = true` (or `auth.users.email_confirmed_at IS NOT NULL`).
   - `public.auth_has_role(p_roles text[])` (`SECURITY DEFINER`, `search_path = "pg_catalog, public, pg_temp"`): requires `auth_email_is_verified() = true` AND a live matching row in `public.organizer_access` where `oa.role = any(p_roles)`.
4. **Organizer Email OTP Path (Apps Script + Edge Function):**
   - `Code.gs` `sendadminotp`: server-side 6-digit OTP, SHA-256 salted hash, 5-min expiry, 5-attempt cap, per-email (5/15m + 60s cooldown) and global (60/15m) rate limits, neutral anti-enumeration response.
   - `Code.gs` `verifyadminotp`: constant-time comparison, single-use consumption, issues `SES-...` token in `CacheService`.
   - `Code.gs` `verifyadminsession` (**NEW, POST-only**): validates `SES-...` token and `STAFF_ROLES` without exposing tokens in URL query strings.
   - `organizer-otp-exchange` (**NEW, deployed to staging v1**): pins `https://script.google.com/macros/s/.../exec` (zero SSRF), verifies `SES-...` server-to-server, re-checks live `public.organizer_access`, rejects disabled accounts, strips any stray privileged custom claims, repairs `emailVerified: true`, signs an RS256 Firebase Custom Token with **only** `{ role: "authenticated" }`, and writes `OTP_EXCHANGE_SUCCESS` / `OTP_EXCHANGE_DENIED` to `public.audit_logs` (zero raw tokens logged).

---

## 3. Edge Function Authorization Audit

| Edge Function | Prod Version | Staging Version | Auth Enforcement | Status |
|---|---|---|---|---|
| `firebase-claim-role` | v3 | **v5** | `verifyFirebaseRs256()` + disabled/verified checks; sets only `role: 'authenticated'`; ignores request body. | **PASS** |
| `organizer-otp-exchange` | Not deployed | **v1** | Format check + pinned Apps Script POST `verifyadminsession` + live `organizer_access` RBAC + audit logging. | **PASS (Fail-closed `400`/`502` verified; live OTP `UNVERIFIED` pending `Code.gs` redeploy)** |
| `admin-comms` | v24 | — | `verifyBearerJwt()` + live `organizer_access` (`admin`, `coordinator`) on privileged actions (`reply_ticket`, staff actions). | **PASS** |
| `send-certificate-email` | v33 | — | `verifyBearerJwt()` + live `organizer_access` (`admin`, `verifier`, `coordinator`). | **PASS** |
| `upload-registration-doc` | v27 | — | `verifyBearerJwt()` or bcrypt team upload secret + persistent `consume_rate_limit` + magic-byte checks + `upsert: false`. | **PASS** |
| `sync-worker` | v4 | — | Timing-safe `x-sync-worker-secret` (`>= 16` chars) OR `verifyBearerJwt()` + `organizer_access.role = 'admin'`. | **PASS** |

---

## 4. Immediate Revocation Verification (Staging)

Before deleting `secaudit-20261229-revadmin@synora-test.invalid` from `public.organizer_access`, its live Firebase JWT could read/write admin tables. Immediately after executing `DELETE FROM public.organizer_access WHERE email = 'secaudit-20261229-revadmin@synora-test.invalid'`, the **exact same unrefreshed Firebase ID token** was replayed:

| Check with Same Live Token After Revoke | Result | Status |
|---|---|---|
| `GET /rest/v1/organizer_access?email=eq....` | `200`, `0 rows` | **PASS** |
| `GET /rest/v1/teams?team_id=eq.SECAUDIT-A` | `200`, `0 rows` | **PASS** |
| `GET /rest/v1/audit_logs?select=id&limit=1` | `200`, `0 rows` | **PASS** |
| `PATCH /rest/v1/event_config?id=eq.default` | `200`, `0 rows` | **PASS** |
| `POST /rest/v1/rpc/get_auth_onboarding_readiness` | `200`, `ok: false` | **PASS** |

---

## 5. Multi-Factor Authentication & Reauthentication

- **Firebase Auth Spark (₹0/mo):** Native TOTP/SMS MFA is unavailable on the Spark tier (`UNVERIFIED`).
- **Recommended Operational Control (Zero Cost):** Enable Google Account 2-Step Verification (passkey / hardware key / Authenticator app) on `kandukurijagan99@gmail.com` and `endukuniku35@gmail.com`, and periodically review `public.organizer_access` plus `AUTHORIZED_ADMIN_EMAILS` in Apps Script Properties.
- **Note on `Code.gs` OTP Role Mapping:** Keep Apps Script `AUTHORIZED_ADMIN_EMAILS` strictly synchronized with `public.organizer_access`. Even if a stale email remains in Apps Script, `organizer-otp-exchange` rejects it with `403` because it checks live `public.organizer_access`.
