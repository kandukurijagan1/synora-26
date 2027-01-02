# SYNORA-26 — Registration Security Report

**Date:** 2027-01-02  
**Overall Classification:** `VERIFIED — STATIC` (repo protections) · `BLOCKED` (live closed-registration attack test on staging)

---

## Controls Verified

| Control | Layer | Status | Evidence / Notes |
|---|---|---|---|
| Public registration gate status (`get_registration_gate_status`) | Supabase RPC | `VERIFIED — LIVE` | Anon HTTP `200`; Apps Script calls this fail-closed (`GATE_UNAVAILABLE`/`GATE_UNCONFIGURED` deny registration) |
| Database-level closure enforcement (`teams_insert_policy_count = 1`, row-locked gate) | PostgreSQL RLS + Trigger (`022`/`030`/`043`–`045`) | `VERIFIED — LIVE` (policy count) / `VERIFIED — STATIC` (trigger logic) | Direct API/Postman/Android/stale form inserts fail closed when closed |
| Removed hardcoded `kandukurijagan99@gmail.com` client duplicate exemptions | `src/services/api.ts`, `RegistrationSection.tsx` | `VERIFIED — STATIC` | Previously allowed `.includes('kandukurijagan99')` substring bypass in client pre-check |
| Restricted `UNLIMITED_TEST_EMAILS` Script Property strictly to verified admin | `google-apps-script/Code.gs:4560` | `VERIFIED — STATIC` | Non-admin callers can never trigger test duplicate exemptions even if property is set |
| Apps Script registration closure parity + `ScriptLock` + `REGISTRATIONS_FORCE_CLOSED` kill-switch | `google-apps-script/Code.gs` | `VERIFIED — STATIC` | Fails closed on missing/errored Supabase gate RPC; 5s cache; 80 req/min global & 3/5m per-email limits |
| Server-derived leader identity match (`verifiedJwtEmail` / `LEADER_EMAIL_MISMATCH`) | Supabase & Apps Script | `VERIFIED — STATIC` | Rejects mismatched leader email |
| Duplicate UTR, duplicate leader, fee floor, team size validation | Supabase DB (`019`/`030`/`045`) + Apps Script | `VERIFIED — STATIC` | Enforced server-side inside transaction locks |
| Idempotency key support | `src/services/supabaseApi.ts` + DB | `VERIFIED — STATIC` | Prevents duplicate submissions on retries |
| Emergency lockdown blocks non-admin `teams` INSERT/UPDATE/DELETE | Migration `044` (`trg_lockdown_teams_ins_del`) | `VERIFIED — STATIC` | Active on staging & prod |
| `doGet` registration route disabled (`USE_POST`) | `google-apps-script/Code.gs` | `VERIFIED — STATIC` | Pending Apps Script Version `11` deployment |
| Document upload security (private `receipts` bucket, magic bytes, 5 MB limit, `upsert: false`, persistent DB rate limit) | `upload-registration-doc/index.ts`, `storageService.ts` | `VERIFIED — STATIC` | Edge Function redeploy pending for latest guard headers |

## Remaining Gaps / Live Verification Needed
1. **Deploy Apps Script Version `11`** so `UNLIMITED_TEST_EMAILS` admin gate and default-deny `doGet` are live (`UNVERIFIED`).
2. **Deploy updated frontend** so removed hardcoded client exemptions go live (`UNVERIFIED`).
3. **Verify `REQUIRE_SUPABASE_JWT_ON_REGISTER = true`** in Apps Script Properties if Sheets direct writes must always carry a verified Supabase JWT (`UNVERIFIED`).
4. **Live Closed-Registration Bypass Suite (`BLOCKED`)**: With registration closed on staging, test direct REST `POST /rest/v1/teams`, Apps Script `POST action=register`, stale pre-opened form tab, and Android app using an ordinary synthetic participant account. Verify all 4 reject cleanly.
5. **Confirm `UNLIMITED_TEST_EMAILS` is empty/unset** in production Apps Script Properties (`UNVERIFIED`).
