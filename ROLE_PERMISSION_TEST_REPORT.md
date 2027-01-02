# SYNORA-26 — Role Permission Test Report

**Date:** 2027-01-02  
**Executable Harness:** [`scripts/verify-staging-rbac.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/verify-staging-rbac.mjs)  
**Target:** Staging Supabase `kiossshtvsrdmlbtqtez` (refuses production unless `--allow-prod-readonly`).

> **Honest Status:** Authenticated multi-role staging execution is **`BLOCKED`** in this environment because no Supabase MCP, `supabase` CLI, `psql`, or synthetic role JWTs are present. Below is the exact policy-level design matrix verified statically against Migrations `001`–`049` (plus anonymous live probes already executed against production).

---

## 11-Role Permission Matrix

| Operation | Anon | Unreg Auth | Team Leader | Team Member | Reception | Verifier | Coordinator | Judge | Admin | Revoked Org | Expired JWT |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Read own team (leader) | DENY (`VERIFIED — LIVE`) | DENY (`VERIFIED — STATIC`) | ALLOW own only (`VERIFIED — STATIC`) | TEAMMATE_ONLY (`VERIFIED — STATIC`) | N/A | N/A | N/A | N/A | ALLOW | DENY | DENY |
| Read all teams / PII export | DENY (`VERIFIED — LIVE`) | DENY (`BLOCKED` live) | DENY (`BLOCKED` live) | DENY (`BLOCKED` live) | ALLOW (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | ALLOW scoped (`VERIFIED — STATIC`) | ALLOW | DENY (`BLOCKED` live) | DENY (`BLOCKED` live) |
| Cross-team record read/update | DENY (`VERIFIED — LIVE`) | DENY (`BLOCKED` live) | DENY (`BLOCKED` live) | DENY (`BLOCKED` live) | Read only | Read only | Read only | Read only | ALLOW | DENY | DENY |
| Issue signed v3 QR pass (`049`) | DENY (`VERIFIED — STATIC`) | DENY (`VERIFIED — STATIC`) | Own team (`VERIFIED — STATIC`) | Own team (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | DENY (`VERIFIED — STATIC`) | ALLOW (`VERIFIED — STATIC`) | DENY (`VERIFIED — STATIC`) | DENY (`VERIFIED — STATIC`) |
| Check-in / uncheck attendance (`049` atomic) | DENY (`VERIFIED — STATIC`) | DENY | DENY | DENY | ALLOW (not lockdown) | DENY | ALLOW (not lockdown) | DENY | ALLOW | DENY | DENY |
| Modify payment status (`set_team_payment_status`) | DENY | DENY | DENY | DENY | DENY (`044` col guard) | ALLOW | ALLOW via RPC only | DENY (`044` col guard) | ALLOW | DENY | DENY |
| Modify judge scores | DENY | DENY | DENY | DENY | DENY | DENY | DENY | Own evals | ALLOW | DENY | DENY |
| Issue certificate (`048` `issue_team_certificate`) | DENY (`VERIFIED — STATIC`) | DENY | DENY | DENY | DENY | ALLOW (eligible/ext_paid) | DENY | DENY | ALLOW (incl. audited override) | DENY | DENY |
| Modify PS / capacity | DENY | DENY | Lock own once | DENY | DENY | DENY | DENY | DENY | ALLOW | DENY | DENY |
| Soft-delete / restore team (`044`/`045`) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | ALLOW (10/5m cap) | DENY | DENY |
| Permanent delete (`044` two-step) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | ALLOW (soft-deleted first, 5/5m cap) | DENY | DENY |
| Modify `organizer_access` / assign admin | DENY (`VERIFIED — LIVE`) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | ALLOW (last-admin protected) | DENY | DENY |
| Reopen closed registration / edit `event_config` | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY | ALLOW | DENY | DENY |
| Disable emergency lockdown | DENY (`VERIFIED — LIVE`) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | ALLOW | DENY | DENY |
| Modify / delete / truncate `audit_logs` or `security_alerts` | DENY (`VERIFIED — LIVE`) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY (immutable trigger) | DENY | DENY |
| Read `qr_signing_keys` (`049`) | DENY (`VERIFIED — STATIC`) | DENY | DENY | DENY | DENY | DENY | DENY | DENY | DENY (`service_role` only) | DENY | DENY |

> **Important:** All non-admin authenticated rows above are **`BLOCKED`** for live runtime proof until synthetic JWTs are supplied to `scripts/verify-staging-rbac.mjs`.

## How to Execute on Staging
```powershell
$env:STAGING_SUPABASE_URL = "https://kiossshtvsrdmlbtqtez.supabase.co"
$env:STAGING_SUPABASE_ANON_KEY = "<staging publishable/anon key>"
# Export synthetic JWT_UNREGISTERED, JWT_TEAM_LEADER, JWT_TEAM_MEMBER, JWT_RECEPTION,
# JWT_VERIFIER, JWT_COORDINATOR, JWT_JUDGE, JWT_ADMIN, JWT_REVOKED, JWT_EXPIRED
# Export SYNTH_TEAM_A_ID, SYNTH_TEAM_B_ID
node scripts/verify-staging-rbac.mjs --out staging-rbac-results.json
```

## Notes on Auth Enforcement Controls
- **Live JWT Validation:** Supabase verifies signature, issuer, audience, and expiry server-side. `firebase-claim-role` and `organizer-otp-exchange` validate upstream identity before minting/exchanging claims (`VERIFIED — LIVE` headers/unauth rejection).
- **Verified Email Requirement:** `auth_email_is_verified()` enforced in `auth_current_staff_role()`, `043` storage policies, and `045` team RPCs (`VERIFIED — STATIC`).
- **Immediate Revocation:** `auth_current_staff_role()` queries live `public.organizer_access` on every request (`VERIFIED — STATIC`); removing a row immediately drops role privileges even for an unexpired JWT (live end-to-end test `BLOCKED`).
- **Frontend Independence:** Frontend UI flags (`effectiveRole`, hidden tabs) are never trusted as authorization boundaries.
- **Step-Up / MFA Recommendation:** Enable Google Account 2-Step Verification on all organizer Google accounts; consider step-up reauthentication for destructive actions post-event.
